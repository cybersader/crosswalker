/**
 * Reusable execution-recording helper for vault exports (CSV, SSSOM, STRM, OSCAL).
 *
 * Wraps any export producer + `writeExportFile` so every bound export run
 * produces exactly one schema-valid terminal `ExecutionRecord` with exact
 * post-write byte digests and structured diagnostics.
 */

import type { App } from 'obsidian';
import {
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

export interface RecordVaultExportParams {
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

export async function writeExportFileWithExecutionRecord(
	params: RecordVaultExportParams,
): Promise<FinalizedExecutionResult> {
	const safeDestination = params.sourceFolder && validateSafeRelativePath(params.sourceFolder).valid
		? params.sourceFolder
		: undefined;
	const recorder = new ExecutionRecorder({
		operation: 'export',
		store: params.recording.store,
		writePolicy: {
			overwrite_mode: params.overwriteExisting === false ? 'error' : 'replace',
			target_kind: params.targetKind ?? 'active-vault',
			receipt_destination: params.recording.receiptDestination ?? 'vault-executions',
			source_copy: 'none',
		},
		...(params.recording.executionId ? { executionId: params.recording.executionId } : {}),
		...(params.recording.parentExecutionId ? { parentExecutionId: params.recording.parentExecutionId } : {}),
		...(params.recording.idGenerator ? { idGenerator: params.recording.idGenerator } : {}),
		...(params.recording.clock ? { clock: params.recording.clock } : {}),
		producer: params.recording.producer ?? {
			kind: 'plugin-engine',
			name: 'crosswalker-plugin',
			version: manifest.version,
		},
		...(safeDestination ? { destination: safeDestination } : {}),
		...(params.importSetId ? { importSetId: params.importSetId } : {}),
		...(params.recording.traceId ? { traceId: params.recording.traceId } : {}),
		...(params.recording.auditEvents ? { auditEvents: params.recording.auditEvents } : {}),
	});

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
		return await recorder.finalize('succeeded');
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		recorder.addError({
			code: 'export.write_failed',
			message,
			path: params.destinationPath,
			stage: 'write',
		});
		await recorder.finalize('failed', { notReachedReason: 'Export write failed.' });
		throw error;
	}
}
