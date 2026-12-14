import type { App, TFolder } from 'obsidian';
import { Modal, Setting, TFile } from 'obsidian';
import {
	exportFolderAsStrmTsv,
	TypedTableSourceConflict,
	releaseFilePathFor,
	strmReleaseFileContent,
	type StrmExportResult,
} from './strm-tsv-exporter';
import { NO_MAPPING_FILES_WRITTEN } from './mapping-skip-reasons';
import { partialExportLine, type ReleaseRecordState } from './exported-set-record';
import {
	exportSiblingPath,
	writeExportFile,
	type WriteExportFileOptions,
} from './write-export-file';
import {
	isValidSha256Digest,
	validateSafeRelativePath,
	type ExecutionReceiptLocation,
	type ExecutionRecord,
	type ImportSetId,
} from '../audit/contracts';
import {
	ExecutionRecorder,
	type ExecutionRecordingOptions,
} from '../audit/execution';
import manifest from '../../manifest.json';

export type FolderTypedTableExportStatus = 'written' | 'empty' | 'cancelled' | 'failed';

/** Stable command result so UI wiring and deterministic tests share one truth. */
export interface FolderTypedTableExportOutcome {
	status: FolderTypedTableExportStatus;
	destinationPath: string;
	rowCount: number;
	skippedCount: number;
	message: string;
	/** Where the release metadata came from (S1, S6). Set once the export was read. */
	release_record?: ReleaseRecordState;
	/** The release file written beside the table, when the set has a release record. */
	release_file?: string;
	/** The notice's second line about the release record; empty when nothing was written. */
	releaseMessage?: string;
	/** Terminal Execution Record persisted when `executionRecording` was enabled. */
	executionRecord?: ExecutionRecord;
	/** Persisted receipt location when `executionRecording` was enabled. */
	executionLocation?: ExecutionReceiptLocation;
}

export interface RunFolderTypedTableExportOptions {
	app: App;
	folder: TFolder;
	/** Test seam for the command-specific confirmation modal. */
	confirmReplace?: (destinationPath: string) => Promise<boolean>;
	/** Test seam; production always uses the existing exporter unchanged. */
	exportFolder?: (app: App, rootPath: string) => Promise<StrmExportResult>;
	/** Test seam; production always uses the shared vault writer. */
	writeFile?: (
		app: App,
		path: string,
		content: string,
		options?: WriteExportFileOptions,
	) => Promise<void>;
	/** Optional execution recording config producing one terminal `export` Execution Record. */
	executionRecording?: ExecutionRecordingOptions;
}

class TypedTableReplaceConfirmModal extends Modal {
	private settled = false;

	constructor(
		app: App,
		private readonly destinationPath: string,
		private readonly resolve: (confirmed: boolean) => void,
	) {
		super(app);
	}

	private finish(confirmed: boolean): void {
		if (this.settled) return;
		this.settled = true;
		this.resolve(confirmed);
		this.close();
	}

	onOpen(): void {
		this.modalEl.addClass('crosswalker-typed-table-replace-confirmation');
		this.contentEl.empty();
		new Setting(this.contentEl).setName('Replace typed mapping table?').setHeading();
		this.contentEl.createEl('p', {
			text: `${this.destinationPath} already exists. Replace it with this export?`,
		});
		this.contentEl.createEl('p', {
			text: 'Cancel or close this window to keep the existing file.',
		});
		new Setting(this.contentEl)
			.addButton((button) => button.setButtonText('Cancel').onClick(() => this.finish(false)))
			.addButton((button) => button.setButtonText('Replace file').setWarning()
				.onClick(() => this.finish(true)));
	}

	onClose(): void {
		if (!this.settled) {
			this.settled = true;
			this.resolve(false);
		}
		this.contentEl.empty();
	}
}

function confirmTypedTableReplacement(app: App, destinationPath: string): Promise<boolean> {
	return new Promise((resolve) => {
		new TypedTableReplaceConfirmModal(app, destinationPath, resolve).open();
	});
}

function skippedSuffix(skippedCount: number): string {
	if (skippedCount === 0) return '';
	return ` (${skippedCount} note${skippedCount === 1 ? '' : 's'} skipped)`;
}

interface CommandFolderTarget {
	exporterRootPath: string;
	destinationPath: string;
	sourceLabel: string;
}

/**
 * Adapt Obsidian's root folder identity to the existing export contracts.
 * `TFolder.path` has differed across host/test representations, so root is the
 * API fact (`isRoot()`), never a path spelling. This adapter is command-local:
 * shared CSV/crosswalk destination behavior remains unchanged.
 */
function commandFolderTarget(folder: TFolder): CommandFolderTarget {
	if (folder.isRoot()) {
		return {
			exporterRootPath: '',
			destinationPath: 'vault.export.typed-mappings.tsv',
			sourceLabel: 'vault root',
		};
	}
	return {
		exporterRootPath: folder.path,
		destinationPath: exportSiblingPath(folder, 'typed-mappings.tsv'),
		sourceLabel: folder.path,
	};
}

/**
 * Execute one typed mapping table export without allowing the command callback
 * to infer success from a started write. Every expected branch resolves to an
 * explicit outcome, and only an awaited successful write returns `written`.
 */
export async function runFolderTypedTableExport(
	options: RunFolderTypedTableExportOptions,
): Promise<FolderTypedTableExportOutcome> {
	const { app, folder } = options;
	const target = commandFolderTarget(folder);
	const { destinationPath } = target;
	const exportFolder = options.exportFolder ?? exportFolderAsStrmTsv;
	const writeFile = options.writeFile ?? writeExportFile;
	const confirmReplace = options.confirmReplace
		?? ((path: string) => confirmTypedTableReplacement(app, path));

	const recording = options.executionRecording;
	const safeDestination = target.exporterRootPath && validateSafeRelativePath(target.exporterRootPath).valid
		? target.exporterRootPath
		: undefined;
	const recorder = recording
		? new ExecutionRecorder({
			operation: 'export',
			store: recording.store,
			writePolicy: {
				overwrite_mode: 'replace',
				target_kind: 'active-vault',
				receipt_destination: recording.receiptDestination ?? 'vault-executions',
				source_copy: 'none',
			},
			...(recording.executionId ? { executionId: recording.executionId } : {}),
			...(recording.parentExecutionId ? { parentExecutionId: recording.parentExecutionId } : {}),
			...(recording.idGenerator ? { idGenerator: recording.idGenerator } : {}),
			...(recording.clock ? { clock: recording.clock } : {}),
			producer: recording.producer ?? {
				kind: 'plugin-engine',
				name: 'crosswalker-plugin',
				version: manifest.version,
			},
			...(safeDestination ? { destination: safeDestination } : {}),
			...(recording.traceId ? { traceId: recording.traceId } : {}),
			...(recording.auditEvents ? { auditEvents: recording.auditEvents } : {}),
		})
		: undefined;

	const finalizeOutcome = async (
		outcome: FolderTypedTableExportOutcome,
		status: 'succeeded' | 'failed' | 'cancelled' | 'partial',
		notReachedReason?: string,
	): Promise<FolderTypedTableExportOutcome> => {
		if (!recorder) return outcome;
		const finalized = await recorder.finalize(status, notReachedReason ? { notReachedReason } : undefined);
		return {
			...outcome,
			executionRecord: finalized.record,
			executionLocation: finalized.location,
		};
	};

	let result: StrmExportResult;
	try {
		result = await exportFolder(app, target.exporterRootPath);
	} catch (error) {
		const conflict = error instanceof TypedTableSourceConflict;
		const cause = conflict ? error.message : `Could not read typed mappings under "${target.sourceLabel}". Check that the source notes are readable, then try again.`;
		const message = `${cause} ${NO_MAPPING_FILES_WRITTEN}`;
		recorder?.addError({ code: conflict ? 'export.source_conflict' : 'export.read_failed', message, stage: 'read' });
		return finalizeOutcome({
			status: 'failed',
			destinationPath,
			rowCount: 0,
			skippedCount: 0,
			message,
		}, 'failed', conflict ? message : 'Could not read source notes before write stage.');
	}

	if (recorder) {
		for (const skipped of result.skipped) {
			recorder.addWarning({
				code: 'export.note_skipped',
				message: skipped.reason,
				path: skipped.path,
				stage: 'read',
			});
		}
		if (result.record) {
			recorder.setMappingSet({
				mapping_set_id: result.record.mapping_set_id,
				...(result.record.id_origin ? { id_origin: result.record.id_origin } : {}),
				...(result.record.mapping_set_version ? { mapping_set_version: result.record.mapping_set_version } : {}),
				...(/^iset-[a-z0-9]{6}$/.test(result.record.importSetId) ? { import_set_id: result.record.importSetId as ImportSetId } : {}),
				assertion_count: result.record.assertion_count,
				...(isValidSha256Digest(result.record.membership_digest) ? { membership_digest: result.record.membership_digest } : {}),
				...(isValidSha256Digest(result.record.content_digest) ? { content_digest: result.record.content_digest } : {}),
			});
			if (/^iset-[a-z0-9]{6}$/.test(result.record.importSetId)) {
				recorder.setImportSetId(result.record.importSetId as ImportSetId);
			}
		}
	}

	const skippedCount = result.skipped.length;
	const reasons = result.skipReasons ?? [];
	if (result.rowCount === 0) {
		recorder?.markOutputsReached();
		return finalizeOutcome({
			status: 'empty',
			destinationPath,
			rowCount: 0,
			skippedCount,
			message: reasons.length ? [...reasons, NO_MAPPING_FILES_WRITTEN].join('\n')
				: `No typed mappings found under "${target.sourceLabel}". No export was written.${skippedSuffix(skippedCount)} ${NO_MAPPING_FILES_WRITTEN}`,
		}, 'succeeded');
	}

	const existing = app.vault.getAbstractFileByPath(destinationPath);
	if (existing && !(existing instanceof TFile)) {
		const message = `Could not export typed mappings because ${destinationPath} is not a file. Rename that item or choose a different folder, then try again. ${NO_MAPPING_FILES_WRITTEN}`;
		recorder?.addError({ code: 'export.destination_not_file', message, path: destinationPath, stage: 'preflight' });
		return finalizeOutcome({
			status: 'failed',
			destinationPath,
			rowCount: result.rowCount,
			skippedCount,
			message,
		}, 'failed', 'Export destination path is not a file.');
	}

	if (existing instanceof TFile) {
		let confirmed: boolean;
		try {
			confirmed = await confirmReplace(destinationPath);
		} catch {
			const message = `Could not confirm replacement of ${destinationPath}. Close other open windows and try again. ${NO_MAPPING_FILES_WRITTEN}`;
			recorder?.addError({ code: 'export.confirm_failed', message, path: destinationPath, stage: 'confirm' });
			return finalizeOutcome({
				status: 'failed',
				destinationPath,
				rowCount: result.rowCount,
				skippedCount,
				message,
			}, 'failed', 'Replacement confirmation failed before write stage.');
		}
		if (!confirmed) {
			return finalizeOutcome({
				status: 'cancelled',
				destinationPath,
				rowCount: result.rowCount,
				skippedCount,
				message: `Export cancelled. ${destinationPath} was not replaced.`,
			}, 'cancelled', 'User declined to replace existing export file.');
		}
	}

	let previousTableContent: string | undefined;
	if (recorder && existing instanceof TFile) {
		try {
			previousTableContent = await app.vault.read(existing);
		} catch {
			previousTableContent = undefined;
		}
	}

	try {
		await writeFile(app, destinationPath, result.tsv, {
			overwriteExisting: existing instanceof TFile,
		});
		recorder?.recordWrittenOutput({
			path: destinationPath,
			action: existing instanceof TFile ? 'updated' : 'created',
			bytes: result.tsv,
			...(previousTableContent !== undefined ? { previousBytes: previousTableContent } : {}),
			kind: 'mapping-table',
		});
	} catch {
		const message = existing instanceof TFile
			? `Could not replace ${destinationPath}. Check that the file is writable, then try again.`
			: `Could not create ${destinationPath}. Check that the destination is writable and does not already exist, then try again.`;
		recorder?.addError({ code: 'export.write_failed', message, path: destinationPath, stage: 'write' });
		return finalizeOutcome({
			status: 'failed',
			destinationPath,
			rowCount: result.rowCount,
			skippedCount,
			message,
		}, 'failed', 'Export file write failed.');
	}

	const exportedLine = [`Exported ${result.rowCount} typed mapping${result.rowCount === 1 ? '' : 's'} to ${destinationPath}.${skippedSuffix(skippedCount)}`, ...reasons].join('\n');
	const releaseRecord: ReleaseRecordState = result.record ? result.release_record ?? 'recorded' : 'derived';
	const releasePath = releaseFilePathFor(destinationPath);
	const staleRelease = app.vault.getAbstractFileByPath(releasePath);

	if (!result.record) {
		// S1: no record, no release file. A release file left beside the table by
		// an earlier export would describe rows this table no longer holds, and the
		// importer would read it, so it goes to the trash rather than stay wrong.
		let releaseMessage = 'No release record for this set, so no release file was written.';
		if (staleRelease instanceof TFile) {
			let staleContent: string | undefined;
			if (recorder) {
				try {
					staleContent = await app.vault.read(staleRelease);
				} catch {
					staleContent = undefined;
				}
			}
			try {
				await app.vault.trash(staleRelease, false);
				recorder?.recordDeletedOutput({
					path: releasePath,
					...(staleContent !== undefined ? { previousBytes: staleContent } : {}),
					kind: 'mapping-set',
				});
				releaseMessage += ` The old release file ${releasePath} was moved to the trash because it no longer matches this table.`;
			} catch {
				const warnMsg = `The old release file ${releasePath} no longer matches this table. Delete it before importing the table.`;
				recorder?.addWarning({ code: 'export.stale_release_not_removed', message: warnMsg, path: releasePath, stage: 'cleanup' });
				releaseMessage += ` ${warnMsg}`;
			}
		}
		return finalizeOutcome({
			status: 'written',
			destinationPath,
			rowCount: result.rowCount,
			skippedCount,
			message: exportedLine,
			release_record: releaseRecord,
			releaseMessage,
		}, 'succeeded');
	}

	if (staleRelease && !(staleRelease instanceof TFile)) {
		const message = `${exportedLine} Its release file was not written because ${releasePath} is not a file. Rename that item, then export again.`;
		recorder?.addError({ code: 'export.release_path_not_file', message, path: releasePath, stage: 'write' });
		return finalizeOutcome({
			status: 'failed',
			destinationPath,
			rowCount: result.rowCount,
			skippedCount,
			message,
			release_record: releaseRecord,
		}, 'partial');
	}
	const tableName = destinationPath.split('/').pop() ?? destinationPath;
	const releaseContent = strmReleaseFileContent(result.record, tableName);
	let previousReleaseContent: string | undefined;
	if (recorder && staleRelease instanceof TFile) {
		try {
			previousReleaseContent = await app.vault.read(staleRelease);
		} catch {
			previousReleaseContent = undefined;
		}
	}
	try {
		// The table replacement the user confirmed (or a new table) covers its own
		// release file: the two are one export.
		await writeFile(app, releasePath, releaseContent, {
			overwriteExisting: staleRelease instanceof TFile,
		});
		recorder?.recordWrittenOutput({
			path: releasePath,
			action: staleRelease instanceof TFile ? 'updated' : 'created',
			bytes: releaseContent,
			...(previousReleaseContent !== undefined ? { previousBytes: previousReleaseContent } : {}),
			kind: 'mapping-set',
		});
	} catch {
		const message = `${exportedLine} Could not write its release file ${releasePath}. Check that the destination is writable, then export again.`;
		recorder?.addError({ code: 'export.release_write_failed', message, path: releasePath, stage: 'write' });
		return finalizeOutcome({
			status: 'failed',
			destinationPath,
			rowCount: result.rowCount,
			skippedCount,
			message,
			release_record: releaseRecord,
		}, 'partial');
	}

	return finalizeOutcome({
		status: 'written',
		destinationPath,
		rowCount: result.rowCount,
		skippedCount,
		message: exportedLine,
		release_record: releaseRecord,
		release_file: releasePath,
		releaseMessage: releaseRecord === 'recorded-partial'
			? `${partialExportLine(result.rowCount, result.record.assertion_count)} Release file: ${releasePath}.`
			: `Release record written to ${releasePath}.`,
	}, 'succeeded');
}
