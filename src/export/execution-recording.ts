/**
 * Reusable execution-recording helper for vault exports (CSV, SSSOM, STRM, OSCAL).
 *
 * Wraps any export producer + `writeExportFile` so every bound export run
 * produces exactly one schema-valid terminal `ExecutionRecord` with exact
 * post-write byte digests and structured diagnostics.
 */

import type { App } from 'obsidian';
import type { MappingSetRecord } from '../mappings/mapping-set';
import { omissionRecords, type ExportOmissions } from './omitted-fields';
import type { SkippedNote } from './vault-reader';
import {
	isValidSha256Digest,
	validateSafeRelativePath,
	type ExecutionMappingSetRef,
	type ExecutionWritePolicy,
	type ImportSetId,
} from '../audit/contracts';
import {
	ExecutionRecorder,
	type AddInputBytesParams,
	type ExecutionRecordingOptions,
	type FinalizedExecutionResult,
} from '../audit/execution';
import { writeExportFile } from './write-export-file';
import manifest from '../../manifest.json';

export interface ExportSource {
	record?: MappingSetRecord;
	skipped: readonly SkippedNote[];
	warnings?: readonly string[];
	omissions?: ExportOmissions;
}

/** Mapping releases have semantic digests, not a single source file. Never
 * present those digests as raw input bytes or invent an import recipe. */
export function recordExportSource(recorder: ExecutionRecorder, source: ExportSource): void {
	const { record } = source;
	if (record) {
		const set = /^iset-[a-z0-9]{6}$/.test(record.importSetId) ? record.importSetId as ImportSetId : undefined;
		recorder.setMappingSet({
			mapping_set_id: record.mapping_set_id,
			id_origin: record.id_origin,
			...(record.mapping_set_version ? { mapping_set_version: record.mapping_set_version } : {}),
			...(set ? { import_set_id: set } : {}),
			assertion_count: record.assertion_count,
			...(isValidSha256Digest(record.membership_digest) ? { membership_digest: record.membership_digest } : {}),
			...(isValidSha256Digest(record.content_digest) ? { content_digest: record.content_digest } : {}),
		});
		if (set) recorder.setImportSetId(set);
	}
	for (const { path, reason } of source.skipped) {
		recorder.addWarning({ code: 'export.note_skipped', message: reason, path, stage: 'read' });
	}
	for (const message of source.warnings ?? []) {
		recorder.addWarning({ code: 'export.sssom.warning', message, stage: 'export' });
	}
	for (const omission of source.omissions ? omissionRecords(source.omissions) : []) recorder.addWarning({ ...omission, stage: 'export' });
	// The exporters do not run the output schemas used in conformance tests.
	recorder.setValidation({ status: 'skipped', checked_count: 0, passed_count: 0, failed_count: 0 });
}

export interface RecordVaultExportParams {
	source?: ExportSource;
	app: App;
	destinationPath: string;
	content: string;
	recording: ExecutionRecordingOptions;
	sourceFolder?: string;
	overwriteExisting?: boolean;
	outputKind?: string;
	inputs?: readonly AddInputBytesParams[];
	mappingSet?: ExecutionMappingSetRef;
	importSetId?: ImportSetId;
	warnings?: readonly { code: string; message: string; path?: string }[];
	targetKind?: ExecutionWritePolicy['target_kind'];
}

export function createExportRecorder(
	recording: ExecutionRecordingOptions,
	destination: string,
	targetKind: ExecutionWritePolicy['target_kind'] = 'active-vault',
	overwriteExisting = true,
): ExecutionRecorder {
	return new ExecutionRecorder({
		...recording,
		operation: 'export',
		writePolicy: {
			overwrite_mode: overwriteExisting ? 'replace' : 'error',
			target_kind: targetKind,
			receipt_destination: recording.receiptDestination ?? 'vault-executions',
			source_copy: 'none',
		},
		producer: recording.producer ?? { kind: 'plugin-engine', name: 'crosswalker-plugin', version: manifest.version },
		...(validateSafeRelativePath(destination).valid ? { destination } : {}),
	});
}

export async function writeExportFileWithExecutionRecord(
	params: RecordVaultExportParams,
): Promise<FinalizedExecutionResult> {
	const recorder = createExportRecorder(params.recording, params.destinationPath, params.targetKind, params.overwriteExisting);
	if (params.source) recordExportSource(recorder, params.source);
	if (params.importSetId) recorder.setImportSetId(params.importSetId);
	for (const input of params.inputs ?? []) {
		recorder.addInputBytes(input);
	}
	if (params.mappingSet) {
		recorder.setMappingSet(params.mappingSet);
	}
	for (const warning of params.warnings ?? []) {
		recorder.addWarning({
			code: warning.code,
			message: warning.message,
			...(warning.path ? { path: warning.path } : {}),
			stage: 'export',
		});
	}

	try {
		await writeExportFile(params.app, params.destinationPath, params.content, {
			overwriteExisting: params.overwriteExisting,
			executionRecorder: recorder,
			outputKind: params.outputKind,
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		recorder.addError({
			code: 'export.write_failed',
			message,
			path: params.destinationPath,
			stage: 'write',
		});
		await recorder.finalize(recorder.hasRetainedWrites ? 'partial' : 'failed', { notReachedReason: 'Export write failed.' });
		throw error;
	}
	return recorder.finalize('succeeded');
}
