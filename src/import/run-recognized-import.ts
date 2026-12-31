import { newSpreadsheetRule, spreadsheetRows } from '../source/spreadsheet';
import { App, TFile } from 'obsidian';
import type CrosswalkerPlugin from '../main';
import { candidateRunIdentities, candidateSourceRows, releaseIdentityPlanningSource, generateNotes, slugifyForCurie } from '../generation/generation-engine';
import { conflictLine } from '../generation/managed-body';
import type { Recipe } from '../render';
import {
	discoverImportSets,
	newSetSchemeFor,
	settleVaultIndex,
} from '../generation/import-set';
import { evidenceJunctionFolder, outputRootPath } from '../settings/folder-settings';
import type { GenerationError, ImportRecipe, ParsedData } from '../types/config';
import type { LeftControlEntry, OtherLeftNotes } from '../generation/left-controls';
import type { ApprovalChanges } from '../generation/approval-changes';
import type { SkippedChanges } from '../generation/skipped-changes';
import { recognizedDestination } from './import-wizard';
import { MappingWorkbench } from './workbench';
import { analyzeColumns, parseCSVFile, shouldUseStreaming } from './parsers/csv-parser';
import { parseJSONFile } from './parsers/json-parser';
import { parseXLSXFile } from './parsers/xlsx-parser';
import { applyHeaderAliases, type RecipeRegistryEntry } from './recipe-registry';
import { normalizeRecipe } from './recipe-document';
import { computeRecipeDocumentDigest } from '../generation/hash';
import {
	isValidSha256Digest,
	validateSafeRelativePath,
	type ExecutionId,
	type ExecutionReceiptLocation,
	type ExecutionRecord,
	type ImportSetId,
	type RecipeSourceKind,
} from '../audit/contracts';
import {
	ExecutionRecorder,
	type ExecutionRecordingOptions,
} from '../audit/execution';
import manifest from '../../manifest.json';

export interface RecognizedImportExecutionRecording extends ExecutionRecordingOptions {
	/** Operation kind recorded in the terminal receipt; defaults to 'replay' when `refreshSetId` is set, else 'import'. */
	operation?: 'import' | 'replay';
	/** Optional pre-read source bytes (avoids re-reading `app.vault.readBinary` when already buffered, e.g. external files). */
	sourceBytes?: Uint8Array;
	/** Optional recipe source classification ('built-in' | 'vault' | 'file' | 'inline'). */
	recipeSource?: RecipeSourceKind;
}

export interface RecognizedImportRequest {
	file: TFile;
	entry: RecipeRegistryEntry;
	table: string;
	headerRow: number;
	destination?: string;
	overwriteMode?: 'skip' | 'replace' | 'error';
	/** Explicit user-selected set id; never inferred from source, label or destination. */
	refreshSetId?: string;
	/** A run-scoped row predicate; the canonical bundled recipe is never mutated. */
	sourceWhere?: string;
	/** The ID column a new set of a person's own flat list records. Never set beside a recipe they chose. */
	identityColumn?: string;
	/** The columns that only track upkeep, for the same kind of new set. */
	trackingColumns?: readonly string[];
	fillDown?: readonly string[];
	filledBlanks?: Map<string, number>;
	onProgress?: (current: number, total: number, message: string) => void;
	/** Review-time parsed source, reused rather than parsing the publisher file twice. */
	parsedData?: ParsedData;
	/** Optional terminal execution ID stamped ONLY on notes actually written. */
	executionId?: ExecutionId;
	/** Optional execution recording config producing one terminal Execution Record for this run. */
	executionRecording?: RecognizedImportExecutionRecording;
}

export interface RecognizedImportOutcome {
	ok: boolean;
	destination: string;
	importSetId: string | null;
	/** Notes this run created; a note that existed before the run is never one. */
	created: number;
	/** Existing notes whose content this run changed. */
	updated: number;
	upToDate: number;
	skipped: number;
	/** Crosswalk edge notes this run wrote (created or updated). */
	crosswalkEdges?: number;
	crosswalkLinksUpToDate?: number;
	errors: string[];
	warnings: string[];
	/** One line per note this run did not fully update, with the reason and next step. */
	conflicts?: string[];
	/** Controls owned by this set that left the source, paired with possible matches. */
	leftControls?: LeftControlEntry[];
	/** Controls this import leaves out, and group notes it no longer makes. */
	otherLeft?: OtherLeftNotes;
	/** What a refresh did to recorded approvals. Absent when there is nothing to say. */
	approvalChanges?: ApprovalChanges;
	/** Entries the recipe says the publisher withdrew. */
	withdrawn?: number;
	/** Skipped controls that differ in the incoming file or have no recorded fingerprint. */
	skippedChanges?: SkippedChanges;
	/** False when the run could not confirm it read the whole source to check for missing controls. */
	orphansChecked?: boolean;
	parsedRowCount: number;
	/** Terminal Execution Record persisted when `executionRecording` was enabled. */
	executionRecord?: ExecutionRecord;
	/** Persisted receipt location when `executionRecording` was enabled. */
	executionLocation?: ExecutionReceiptLocation;
}

const STILL_INDEXING_ERROR = 'Vault is still indexing. Wait a moment and run the import again.';

/** Wizard-equivalent legacy bridge: body mappings plus the recipe's leaf template. */
export function buildRecognizedImportConfig(
	workbench: Pick<MappingWorkbench, 'getLegacyBodyMappings' | 'leafFileTemplate'>,
): Partial<ImportRecipe> {
	const body = workbench.getLegacyBodyMappings();
	const leaf = workbench.leafFileTemplate();
	return {
		name: 'shape-workbench',
		mapping: {
			hierarchy: [],
			frontmatter: [],
			links: [],
			body,
			...(leaf ? { filename: { template: leaf, sanitize: true } } : {}),
		},
	};
}

async function readSourceBytesFromVault(app: App, file: TFile): Promise<Uint8Array> {
	const raw = await app.vault.readBinary(file);
	return raw instanceof Uint8Array ? raw : new Uint8Array(raw);
}

function bytesToFile(bytes: Uint8Array, name: string): File {
	const copy = new ArrayBuffer(bytes.byteLength);
	new Uint8Array(copy).set(bytes);
	return new File([copy], name);
}

export async function parseRecognizedSource(file: File, request: RecognizedImportRequest): Promise<ParsedData> {
	switch (request.file.extension.toLowerCase()) {
		case 'csv':
		case 'tsv':
			return parseCSVFile(file, { streaming: shouldUseStreaming(file), headerRow: (request.headerRow ?? 0) + 1 });
		case 'xlsx':
		case 'xls':
			return parseXLSXFile(file, { sheet: request.table, headerRow: request.headerRow });
		case 'json':
			return parseJSONFile(file, { iterator: request.table || undefined });
		default:
			throw new Error(`Unsupported source type .${request.file.extension}`);
	}
}

function generationErrors(errors: readonly { row: number; message: string }[]): string[] {
	return errors.map((error) =>
		`Row ${error.row}: ${error.message.replace(/\.$/, '')}. Fix the source data or configuration, then run the import again.`,
	);
}

/** Only CRI rows that stop at a declared upper level may skip a suffix of folders.
 * Keep a skipped middle folder, an unexpected level, and every other render note visible. */
export function visibleGenerationWarnings(
	warnings: readonly GenerationError[], entry: RecipeRegistryEntry, rows: ParsedData['rows'],
): string[] {
	if (entry.id !== 'cri-profile-v2-2-nested' || !Array.isArray(rows)) {
		return warnings.map((warning) => `Row ${warning.row}: ${warning.message}`);
	}
	const folders = entry.recipe.target.layout.filter((level) => level.mechanism === 'folder');
	const byRow = new Map<number, GenerationError[]>();
	for (const warning of warnings) byRow.set(warning.row, [...(byRow.get(warning.row) ?? []), warning]);
	const expectedTrailing = new Map<number, Set<string>>();
	for (const [rowNumber, notes] of byRow) {
		const level = rows[rowNumber - 1]?.Level;
		const start = level === 'F' ? 1 : level === 'C' ? 2 : folders.length;
		if (start >= folders.length) continue;
		const tail = folders.slice(start);
		if (tail.every((folder) =>
			notes.some((note) => note.code === 'prefix-index-missing' && note.template === folder.template) &&
			notes.some((note) => note.code === 'folder-level-skipped' && note.template === folder.template && note.level === folder.level)) &&
			!folders.slice(0, start).some((folder) => notes.some((note) =>
				note.code === 'folder-level-skipped' && note.level === folder.level))) {
			expectedTrailing.set(rowNumber, new Set(tail.map((folder) => folder.template)));
		}
	}
	return warnings.filter((warning) => {
		const trailing = expectedTrailing.get(warning.row);
		return !trailing || !warning.template || !trailing.has(warning.template) ||
			(warning.code !== 'prefix-index-missing' && warning.code !== 'folder-level-skipped');
	}).map((warning) => `Row ${warning.row}: ${warning.message}`);
}

async function importSetIdFromWrittenNotes(
	app: App,
	destination: string,
	writtenPaths: readonly string[],
): Promise<string | null> {
	if (writtenPaths.length === 0) return null;
	const created = new Set(writtenPaths);
	const sets = await discoverImportSets(app, destination);
	return sets.find((set) => set.paths.some((path) => created.has(path)))?.id ?? null;
}

function createRecognizedImportRecorder(
	plugin: CrosswalkerPlugin,
	req: RecognizedImportRequest,
	destination: string,
): ExecutionRecorder | undefined {
	const recording = req.executionRecording;
	if (!recording) return undefined;
	const operation = recording.operation ?? (req.refreshSetId ? 'replay' : 'import');
	const safeDestination = destination && validateSafeRelativePath(destination).valid ? destination : undefined;
	const recorder = new ExecutionRecorder({
		operation,
		store: recording.store,
		writePolicy: {
			overwrite_mode: req.overwriteMode ?? 'error',
			target_kind: 'active-vault',
			receipt_destination: recording.receiptDestination ?? 'vault-executions',
			source_copy: 'none',
		},
		...(recording.executionId ?? req.executionId ? { executionId: recording.executionId ?? req.executionId } : {}),
		...(recording.parentExecutionId ? { parentExecutionId: recording.parentExecutionId } : {}),
		...(recording.idGenerator ? { idGenerator: recording.idGenerator } : {}),
		...(recording.clock ? { clock: recording.clock } : {}),
		producer: recording.producer ?? {
			kind: 'plugin-engine',
			name: 'crosswalker-plugin',
			version: manifest.version,
		},
		...(req.refreshSetId && /^iset-[a-z0-9]{6}$/.test(req.refreshSetId) ? { importSetId: req.refreshSetId as ImportSetId } : {}),
		...(safeDestination ? { destination: safeDestination } : {}),
		...(recording.traceId ?? plugin.debug?.currentTraceId() ? { traceId: recording.traceId ?? plugin.debug?.currentTraceId() } : {}),
		...(recording.auditEvents ? { auditEvents: recording.auditEvents } : {}),
	});

	try {
		const normalized = normalizeRecipe(req.entry.recipe);
		const digest = computeRecipeDocumentDigest(normalized);
		if (isValidSha256Digest(digest)) {
			recorder.setRecipe({
				id: req.entry.id,
				recipe_document_digest: digest,
				source: recording.recipeSource ?? 'built-in',
			});
		}
	} catch {
		// Non-canonical recipe: generation-engine omits recipe_document_digest rather than emitting a compatibility hash.
	}
	return recorder;
}

export async function runRecognizedImport(
	app: App,
	plugin: CrosswalkerPlugin,
	req: RecognizedImportRequest,
): Promise<RecognizedImportOutcome> {
	const root = outputRootPath(plugin.settings);
	const destination = req.destination ?? recognizedDestination(req.entry, root, evidenceJunctionFolder(plugin.settings)) ?? root;
	const empty: RecognizedImportOutcome = {
		ok: false,
		destination,
		importSetId: null,
		created: 0,
		updated: 0,
		upToDate: 0,
		skipped: 0,
		errors: [],
		warnings: [],
		parsedRowCount: 0,
	};
	const recorder = createRecognizedImportRecorder(plugin, req, destination);
	const finalizeOutcome = async (
		outcome: RecognizedImportOutcome,
		status: 'succeeded' | 'failed' | 'partial',
		notReachedReason?: string,
	): Promise<RecognizedImportOutcome> => {
		if (!recorder) return outcome;
		const finalized = await recorder.finalize(status, notReachedReason ? { notReachedReason } : undefined);
		return {
			...outcome,
			executionRecord: finalized.record,
			executionLocation: finalized.location,
		};
	};

	let cachedSourceBytes = req.executionRecording?.sourceBytes;
	const ensureSourceInputRecorded = (bytes: Uint8Array): void => {
		if (!recorder) return;
		const ext = req.file.extension.toLowerCase();
		const isXlsx = ext === 'xlsx' || ext === 'xls';
		const isJson = ext === 'json';
		recorder.addInputBytes({
			role: 'source',
			label: req.file.name,
			path: req.file.path,
			bytes,
			selectors: {
				...(ext ? { format: ext } : {}),
				...(isXlsx && req.table ? { sheet: req.table } : {}),
				...(isXlsx && req.headerRow !== undefined ? { header_row: req.headerRow } : {}),
				...(isJson && req.table ? { iterator: req.table } : {}),
				...(req.sourceWhere?.trim() ? { filter: req.sourceWhere.trim() } : {}),
			},
		});
	};
	if (recorder && cachedSourceBytes) {
		ensureSourceInputRecorded(cachedSourceBytes);
	}

	if (await settleVaultIndex(app) > 0) {
		recorder?.addError({ code: 'vault.indexing', message: STILL_INDEXING_ERROR, stage: 'preflight' });
		return finalizeOutcome({ ...empty, errors: [STILL_INDEXING_ERROR] }, 'failed', STILL_INDEXING_ERROR);
	}

	let parsedData: ParsedData;
	try {
		if (req.parsedData) {
			parsedData = req.parsedData;
			if (recorder && !cachedSourceBytes) {
				try {
					cachedSourceBytes = await readSourceBytesFromVault(app, req.file);
					ensureSourceInputRecorded(cachedSourceBytes);
				} catch {
					// Parsed data was pre-supplied without vault-backed binary bytes.
				}
			}
		} else {
			cachedSourceBytes = cachedSourceBytes ?? await readSourceBytesFromVault(app, req.file);
			if (recorder && !req.executionRecording?.sourceBytes) {
				ensureSourceInputRecorded(cachedSourceBytes);
			}
			parsedData = applyHeaderAliases(await parseRecognizedSource(bytesToFile(cachedSourceBytes, req.file.name), req), req.entry);
		}
	} catch (error) {
		const cause = error instanceof Error ? error.message : String(error);
		const message = `Could not parse ${req.file.name}: ${cause}. Check the selected table and header row, then run the import again.`;
		recorder?.addError({ code: 'source.parse_failed', message, stage: 'parse' });
		return finalizeOutcome({
			...empty,
			errors: [message],
		}, 'failed', 'Source parsing failed before write stage.');
	}

	try {
		const workbench = new MappingWorkbench({
			parsedData,
			columnInfos: analyzeColumns(parsedData),
			outputPath: destination,
			debug: plugin.debug,
			defaultPresetId: 'browsable-framework',
			initialRecipe: req.entry.recipe,
			recipeOrigin: 'bundled',
			sourceOntology: req.entry.recipe.source.ontology,
			seedColumnDefaults: false,
			onChange: () => {},
		});
		// This path has no mapping editor: use the vetted recipe as the authority.
		// Re-serializing the workbench can fork a nested recipe to `-custom`
		// even when nobody edited it, losing the ID needed for safe refresh.
		const recipeOverride = req.entry.recipe as unknown as Recipe;
		const config = buildRecognizedImportConfig(workbench);
		const candidateRecipe = req.sourceWhere?.trim()
			? { ...recipeOverride, source: { ...recipeOverride.source, where: req.sourceWhere } } : recipeOverride;
		let preparedIdentityRows = req.refreshSetId ? null : await candidateSourceRows(spreadsheetRows(parsedData, newSpreadsheetRule(parsedData, req.fillDown, candidateRecipe, req.identityColumn)), candidateRecipe);
		const importSet = req.refreshSetId ? { id: req.refreshSetId } : await newSetSchemeFor(
			app, slugifyForCurie(req.entry.ontology), candidateRunIdentities(preparedIdentityRows!.rows, candidateRecipe, {
				basePath: destination, config, streamed: !Array.isArray(parsedData.rows), rowNumbers: preparedIdentityRows!.rowNumbers,
				identityColumn: req.identityColumn,
			}).claims,
		);
		preparedIdentityRows = null;
		releaseIdentityPlanningSource(parsedData);
		const result = await generateNotes(
			app,
			parsedData,
			config,
			{
				basePath: destination,
				importSet,
				...(req.identityColumn ? { identityColumn: req.identityColumn } : {}),
				fillDown: req.fillDown,
				filledBlanks: req.filledBlanks,
				...(req.trackingColumns?.length ? { trackingColumns: req.trackingColumns } : {}),
				overwriteMode: req.overwriteMode ?? 'error',
				createFolders: true,
				sourceFileName: req.file.name,
				recipeOverride,
				sourceWhere: req.sourceWhere,
				tier2: {
					runProjection: plugin.runProjection,
					precomputeClosure: plugin.precomputeClosure,
				},
				strictValidation: true,
				onProgress: req.onProgress,
				...(req.executionId ? { executionId: req.executionId } : {}),
				...(recorder ? { executionRecorder: recorder } : {}),
			},
			plugin.debug,
		);
		const errors = generationErrors(result.errors);
		let importSetId: string | null = req.refreshSetId ?? result.importSetId ?? null;
		if (!req.refreshSetId) try {
			importSetId = (await importSetIdFromWrittenNotes(app, destination, [...result.created, ...result.updated])) ?? importSetId;
		} catch {
			// Generation succeeded; cache-cold provenance lookup may remain unavailable.
		}
		const ok = result.success && errors.length === 0;
		const outcome: RecognizedImportOutcome = {
			ok,
			destination,
			importSetId,
			created: result.created.length,
			updated: result.updated.length,
			upToDate: result.upToDate.length,
			skipped: result.skipped.length,
			...(result.crosswalkEdges ? { crosswalkEdges: result.crosswalkEdges.created + result.crosswalkEdges.updated, crosswalkLinksUpToDate: result.crosswalkEdges.upToDate } : {}),
			errors,
			warnings: visibleGenerationWarnings(result.warnings ?? [], req.entry, parsedData.rows),
			...(result.conflicts?.length ? { conflicts: result.conflicts.map(conflictLine) } : {}),
			...(result.leftControls?.length ? { leftControls: result.leftControls } : {}),
			...(result.otherLeft ? { otherLeft: result.otherLeft } : {}),
			...(result.approvalChanges ? { approvalChanges: result.approvalChanges } : {}),
			...(result.withdrawn ? { withdrawn: result.withdrawn } : {}),
			...(result.skippedChanges ? { skippedChanges: result.skippedChanges } : {}),
			...(result.orphansChecked !== undefined ? { orphansChecked: result.orphansChecked } : {}),
			parsedRowCount: parsedData.rowCount,
		};
		const status = ok ? 'succeeded' : recorder?.hasRetainedWrites ? 'partial' : 'failed';
		return finalizeOutcome(outcome, status);
	} catch (error) {
		const cause = error instanceof Error ? error.message : String(error);
		const message = `Import failed for ${req.file.name}: ${cause}. Fix the source or configuration, then run the import again.`;
		recorder?.addError({ code: 'import.runtime_error', message, stage: 'generation' });
		const status = recorder?.hasRetainedWrites ? 'partial' : 'failed';
		return finalizeOutcome({
			...empty,
			parsedRowCount: parsedData.rowCount,
			errors: [message],
		}, status, recorder?.hasRetainedWrites ? undefined : 'Import aborted before reaching write stage.');
	}
}
