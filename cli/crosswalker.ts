/**
 * Crosswalker command line, first slice (2026-10-27).
 *
 *   bun run cw -- import   --vault <dir> --source <file> [--recipe <id|path>]
 *                          [--set new|<set id>] [--ontology <id>] [--destination <folder>]
 *                          [--sheet <name>] [--header-row <n>]
 *                          [--deterministic]
 *   bun run cw -- validate --vault <dir> [--folder <folder>]
 *   bun run cw -- export   --vault <dir> --folder <folder> --format csv|sssom|strm|oscal [--bindings <vault-file>] --out <file>
 *   bun run cw -- frameworks --vault <dir> [--framework <id prefix>] [--json]
 *   bun run cw -- replay   --vault <dir> --set <set id> --source <file>
 *                          [--sheet <name>] [--header-row <n>] [--digest sha256-<hex>]
 *                          [--deterministic]
 *
 * Every command runs the plugin's own `src/` code against a plain folder through
 * `cli/fs-app.ts`, so the command line and the plugin write the same notes.
 *
 * Exit codes: 0 ok, 1 usage or runtime error, 2 validation failures.
 * The process entry is `cli/main.ts`; this module only exports `runCli`, so
 * tests call it in-process.
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { validateSafeRelativePath } from '../src/audit/contracts';
import { createExportRecorder, recordExportSource } from '../src/export/execution-recording';
import { writeCliOutput } from '../tools/lib/cli-output';
import { createHash } from 'node:crypto';
import * as yaml from 'js-yaml';
import Papa from 'papaparse';
import { TFile } from 'obsidian';
import { createFsApp, StandInTFile, vaultRelative, type FsApp } from './fs-app';
import { DEFAULT_SETTINGS } from '../src/settings/settings-data';
import {
	RECIPE_REGISTRY,
	applyHeaderAliases,
	libraryRegistryEntry,
	normalizeColumn,
	type RecipeRegistryEntry,
} from '../src/import/recipe-registry';
import { parseRecognizedSource, runRecognizedImport } from '../src/import/run-recognized-import';
import { suggestIdentityColumn } from '../src/import/identity-column-choice';
import { spreadsheetIdentity, spreadsheetRows } from '../src/source/spreadsheet';
import { identityColumnProblem } from '../src/generation/identity-column';
import { computeRecipeHash } from '../src/generation/hash';
import { isRemovedFromSource } from '../src/generation/removed-controls';
import { isGeneratedGroup } from '../src/utils/generated-group';
import { interpolationColumn, parseTemplateSegments } from '../src/render/template';
import { suggestTrackingColumns } from '../src/import/tracking-column-choice';
import { missingTrackingColumns, recordableTrackingColumns, takesTrackingColumns } from '../src/generation/tracking-columns';
import { approvalChangeLines, withdrawnControlsText } from '../src/generation/approval-changes';
import { skippedChangeLines } from '../src/generation/skipped-changes';
import { refreshRootProblem } from '../src/import/import-wizard';
import { discoverImportSet, discoverImportSets, newSetSchemeFor } from '../src/generation/import-set';
import { listXLSXSheets } from '../src/import/parsers/xlsx-parser';
import { analyzeColumns } from '../src/import/parsers/csv-parser';
import { MappingWorkbench } from '../src/import/workbench';
import { patchRecipeDocument } from '../src/import/recipe-document';
import { importSssom, SSSOM_CURIE_PREFIX } from '../src/import/sssom-importer';
import { crosswalkerInternalMappingRefusalFromText, parseSssomTsv } from '../src/import/sssom-parser';
import { isTypedMappingTableHeader, runImportStrm, strmToSssomDocument, type StrmReleaseFile } from '../src/import/strm-importer';
import { candidateCrosswalkCuries } from '../src/generation/generation-engine';
import { formatLeftControlsCliLines } from '../src/generation/left-controls';
import { exportFolderAsCsv } from '../src/export/csv-exporter';
import { csvExportNotice } from '../src/export/csv-inverse';
import { plural } from '../src/utils/plural';
import { exportFolderAsOscal } from '../src/export/oscal-mapping-collection';
import { explainSkippedNotes, NO_MAPPING_FILES_WRITTEN } from '../src/export/mapping-skip-reasons';
import { exportFolderAsSssomTsv, releaseRecordLine } from '../src/export/sssom-exporter';
import { exportFolderAsStrmTsv, releaseFilePathFor, strmReleaseFileContent } from '../src/export/strm-tsv-exporter';
import { partialExportLine, type ReleaseRecordState } from '../src/export/exported-set-record';
import { obsidianRecipeLibraryFiles } from '../src/import/recipe-library-modal';
import { validateTier1Frontmatter } from '../src/validation/validator';
import { recipeStampOf } from '../src/export/recipe-for-note';
import { readImportSetRecipe, readImportSetSourceColumns } from '../src/import/import-set-recipes';
import { headerHint } from '../src/import/parsers/table-peek';
import type { ParsedData } from '../src/types/config';
import type { CrosswalkerImportRecipe } from '../src/types/generated/recipe';
import { DebugLog } from '../src/utils/debug';
import { configureGraphFromCli, connectionsFromCli } from './graph';
import { discoverInstalledFrameworks } from '../src/discovery/installed-frameworks';
import { frameworkSummaryText, frameworksSummaryText } from '../src/views/workspace-view-helpers';
import { ConnectionsError } from '../src/graph/connections-query';
import {
	AuditEventEmitter,
	DEFAULT_AUDIT_EVENTS_PATH,
} from '../src/audit/execution';
import { FsAuditEventSink, FsExecutionStore } from '../tools/lib/audit-execution-store';
import {
	CliAuditError,
	runCliPackageCreate,
	runCliPackageExportManifest,
	runCliPackageFre90213,
	runCliPackageInspect,
	runCliPackageSign,
	runCliPackageVerify,
	runCliRunsCommitMessage,
	runCliRunsExport,
	runCliRunsList,
	runCliRunsShow,
} from '../tools/lib/cli-audit';

/** Pinned clock and first set id under --deterministic, as tools/generate-fixtures.ts pins them. */
export const DETERMINISTIC_PRODUCED_AT = '2026-05-04T00:00:00.000Z';
export const DETERMINISTIC_FIRST_SET_ID = 'iset-a0f1e2';

/** A usage or runtime error with a cause and a next step. Exit 1. */
class CliError extends Error {}

const USAGE = [
	'Usage: bun run cw -- <command> [options]',
	'',
	'Commands:',
	'  import    --vault <dir> --source <file> [--recipe <id|path>] [--set new|new-set-qualified|<set id>]',
	'            [--ontology <id>] [--destination <folder>] [--sheet <name>]',
	'            [--header-row <n>] [--identity-column <column>|none]',
	'            [--fill-down "<column>,<column>"]',
	'            [--tracking-columns "<column>,<column>"|none] [--skip-existing] [--deterministic]',
	'            Refreshing an existing --set without --recipe reuses the recipe kept for that',
	'            set so notes stay in the same layout. It stops before writing anything if no',
	'            recipe was kept, more than one revision is recorded, or the file lacks columns',
	'            that recipe needs. Pass --recipe to choose a recipe explicitly;',
	'            one with another layout can rename or duplicate notes.',
	'            --sheet picks a workbook sheet or a JSON collection; --header-row is the',
	'            spreadsheet row number (1 = first row) that holds the column names.',
	'            --identity-column names the column a new import without a recipe recognizes',
	'            its controls by. Left out, a column such as Control ID is used when there is one.',
	'            none records no column: id, control_id or code is still read, else the note name.',
	'            --fill-down repeats values in blank cells for a new set. A change in a repeated column or a whole folder column stops repeats to its right.',
	'            --tracking-columns names the columns of that same new import that only track upkeep,',
	'            such as Owner. Changing them never cancels an approval. Left out, clear ones are used.',
	'  validate  --vault <dir> [--folder <folder>]',
	'  stack build --file <path> --vault <dir> [--sources-dir <dir>] [--receipt-out <file-or-dir>]',
	'            Build a new vault from a stack file. Use a separate empty output folder.',
	'            --receipt-out writes the terminal execution receipt to a separate file or directory.',
	'  export    --vault <dir> --folder <folder> --format csv|sssom|strm|oscal [--bindings <vault-file>] --out <file>',
	'  snapshot --vault <dir> --query <slug>',
	'            Save the results of a saved query as a new dated Markdown note.',
	'  frameworks --vault <dir> [--framework <id prefix>] [--unmapped] [--json]',
	'            Add --unmapped to report entries without a crosswalk to another installed framework.',
	'            Summarize the frameworks in the vault: notes, parents, links, crosswalks and',
	'            properties. The same text as the copy buttons in the Crosswalker tab. Read only.',
	'  replay    --vault <dir> --set <set id> --source <file> [--sheet <name>]',
	'            [--header-row <n>] [--digest sha256-<hex>] [--deterministic]',
	'            Runs a set again with the exact recipe revision it ran. Crosswalker keeps',
	'            no copy of the source, so --source is the file the set came from or a newer',
	'            release of it. --digest picks a revision when the set holds more than one.',
	'  graph configure --vault <dir> [--mode colors|overview] [--config-dir <folder>] [--apply]',
	'            Preview saved global graph defaults as JSON. Colors only unless overview is chosen.',
	'            Close Obsidian before --apply; open views can overwrite saved defaults.',
	'  graph connections --vault <dir> --source-set <id> --target-set <id>',
	'            [--focus-curie <id>] [--focus-set <id>] [--search <text>] [--limit <1..100>] [--offset <n>]',
	'            Read recorded connections as JSON. No note or graph settings writes.',
	'  runs list [--vault <dir>] [--operation <op>] [--status <st>] [--limit <n>] [--json]',
	'  runs show <execution-id> [--vault <dir>] [--json]',
	'  runs export <execution-id> --out <file> [--vault <dir>]',
	'  runs commit-message <execution-id> [--vault <dir>] [--allow-non-succeeded]',
	'            Inspect, export, or format deterministic Git commit summaries from Execution Records.',
	'  package create --vault <dir> --out <zip> --id <pkg-id> --version <ver> --title <title>',
	'            [--kind release|audit-snapshot] [--include <path>...] [--execution <id>...]',
	'            [--sign-key <key-file>] [--key-id <id>]',
	'  package inspect <zip> [--json]',
	'  package verify <zip> [--vault <dir>] [--public-key <file>] [--trust-fingerprint <sha256-...>...] [--json]',
	'  package export-manifest <zip> --out <file>',
	'  package sign <zip> --out <signed-zip> --sign-key <key-file> [--key-id <id>]',
	'  package fre-902-13 <zip> --out <file> [--format md|txt|json] [--public-key <file>]',
	'            [--trust-fingerprint <sha256-...>...]',
	'            Create, inspect, verify, sign, and derive FRE 902(13) drafts from Package Manifest ZIPs.',
	'  recipes   list the built-in recipe ids',
	'',
	'Exit codes: 0 ok, 1 usage or runtime error, 2 validation failures.',
].join('\n');

interface Io {
	out: (line: string) => void;
	err: (line: string) => void;
}

type Flags = Record<string, string | true>;
type MultiFlags = Record<string, string[]>;

const RUNS_ACTIONS = ['list', 'show', 'export', 'commit-message'] as const;
const PACKAGE_ACTIONS = ['create', 'inspect', 'verify', 'export-manifest', 'sign', 'fre-902-13'] as const;

function parseFlags(argv: string[]): {
	command: string | undefined;
	flags: Flags;
	multiFlags: MultiFlags;
	positional: string[];
	action?: string;
} {
	const args = argv[0] === '--' ? argv.slice(1) : argv;
	const [command, ...rest] = args;
	let action: string | undefined;
	let allowsPositional = false;
	if (command === 'graph') {
		if (!['configure', 'connections'].includes(rest[0])) throw new CliError('Choose "cw graph configure" or "cw graph connections". Run help for their required options.');
		action = rest.shift();
	} else if (command === 'stack' && !['--help', ''].includes(rest[0] ?? '')) {
		if (rest[0] !== 'build') throw new CliError('Choose "cw stack build". Run "bun run cw -- help" for the required options.');
		action = rest.shift();
	} else if (command === 'runs' && !['--help', ''].includes(rest[0] ?? '')) {
		if (!(RUNS_ACTIONS as readonly string[]).includes(rest[0])) {
			throw new CliError(`Choose one of: ${RUNS_ACTIONS.map((a) => `cw runs ${a}`).join(', ')}.`);
		}
		action = rest.shift();
		allowsPositional = action === 'show' || action === 'export' || action === 'commit-message';
	} else if (command === 'package' && !['--help', ''].includes(rest[0] ?? '')) {
		if (!(PACKAGE_ACTIONS as readonly string[]).includes(rest[0])) {
			throw new CliError(`Choose one of: ${PACKAGE_ACTIONS.map((a) => `cw package ${a}`).join(', ')}.`);
		}
		action = rest.shift();
		allowsPositional = action !== 'create';
	}
	const flags: Flags = {};
	const multiFlags: MultiFlags = {};
	const positional: string[] = [];
	const pushFlag = (name: string, value: string | true): void => {
		flags[name] = value;
		if (typeof value === 'string') {
			(multiFlags[name] ??= []).push(value);
		}
	};
	for (let i = 0; i < rest.length; i++) {
		const token = rest[i];
		if (token === '--') continue;
		if (!token.startsWith('--')) {
			if (allowsPositional) {
				positional.push(token);
				continue;
			}
			throw new CliError(`Unexpected argument "${token}". Options start with --; run "bun run cw -- help" for the list.`);
		}
		const eq = token.indexOf('=');
		if (eq > 0) {
			pushFlag(token.slice(2, eq), token.slice(eq + 1));
			continue;
		}
		const name = token.slice(2);
		const next = rest[i + 1];
		if (next === undefined || next.startsWith('--')) pushFlag(name, true);
		else {
			pushFlag(name, next);
			i++;
		}
	}
	return { command, flags, multiFlags, positional, action };
}

function repeatedStringFlag(flags: Flags, multiFlags: MultiFlags, name: string): string[] {
	if (flags[name] === true) throw new CliError(`--${name} needs a value.`);
	return multiFlags[name] ?? [];
}

function booleanFlag(flags: Flags, name: string): boolean {
	if (flags[name] !== undefined && flags[name] !== true) {
		throw new CliError(`--${name} takes no value. Write it on its own.`);
	}
	return flags[name] === true;
}

function cliVaultRecording(vaultDir: string) {
	const store = FsExecutionStore.forVault(vaultDir);
	const auditEvents = new AuditEventEmitter({
		sink: new FsAuditEventSink(nodePath.join(nodePath.resolve(vaultDir), ...DEFAULT_AUDIT_EVENTS_PATH.split('/'))),
	});
	return {
		store,
		auditEvents,
		producer: {
			kind: 'cli' as const,
			name: 'crosswalker-cli',
		},
	};
}

function stringFlag(flags: Flags, name: string, required: true, hint: string): string;
function stringFlag(flags: Flags, name: string, required?: false, hint?: string): string | undefined;
function stringFlag(flags: Flags, name: string, required = false, hint = ''): string | undefined {
	const value = flags[name];
	if (value === true) throw new CliError(`--${name} needs a value. ${hint}`.trim());
	if (value === undefined && required) throw new CliError(`Missing --${name}. ${hint}`.trim());
	return value;
}

function allowOnly(flags: Flags, allowed: string[], command: string): void {
	for (const name of Object.keys(flags)) {
		if (!allowed.includes(name)) {
			throw new CliError(`Unknown option --${name} for "${command}". Allowed: ${allowed.map((a) => `--${a}`).join(', ')}.`);
		}
	}
}

function openVault(flags: Flags): FsApp {
	const dir = stringFlag(flags, 'vault', true, 'Pass the vault folder, for example --vault ./my-vault.');
	return createFsApp(dir);
}

function folderFlag(flags: Flags, name: string, required: boolean): string | undefined {
	const raw = required
		? stringFlag(flags, name, true, `Pass a folder inside the vault, for example --${name} Frameworks.`)
		: stringFlag(flags, name);
	if (raw === undefined) return undefined;
	try {
		return vaultRelative(raw);
	} catch (error) {
		throw new CliError(error instanceof Error ? error.message : String(error));
	}
}

// ---------------------------------------------------------------- determinism

/**
 * Pin every clock read and random draw the import path makes, so two runs on
 * the same inputs write byte-identical trees. Returns the restore function;
 * `runCli` always restores, because jest calls it in-process.
 *
 * - `new Date()` and `Date.now()` return DETERMINISTIC_PRODUCED_AT (the
 *   provenance `produced_at` and the mapping-set record's dates).
 * - `crypto.getRandomValues` replays a fixed stream whose first 6 bytes make
 *   the import set id `iset-a0f1e2`; later draws come from a sha256 counter,
 *   so a second set minted in the same vault gets a distinct, stable id
 *   (minting retries on collision with ids already present).
 * - `Math.random` comes from a separate seeded stream.
 */
export function installDeterminism(): () => void {
	const fixedMs = Date.parse(DETERMINISTIC_PRODUCED_AT);
	const RealDate = Date;
	class PinnedDate extends RealDate {
		constructor(...args: unknown[]) {
			if (args.length === 0) super(fixedMs);
			else super(...(args as [string]));
		}
		static now(): number {
			return fixedMs;
		}
	}
	// Date indices: [0,26,5,27,4,28] -> a,0,f,1,e,2 in the minting alphabet.
	const lead = [0, 26, 5, 27, 4, 28];
	let counter = 0;
	let buffer: number[] = [...lead];
	const nextByte = (): number => {
		if (buffer.length === 0) {
			buffer = [...createHash('sha256').update(`crosswalker-cli-${counter++}`).digest()];
		}
		return buffer.shift()!;
	};

	const cryptoApi = globalThis.crypto as Crypto;
	const ownGetRandom = Object.getOwnPropertyDescriptor(cryptoApi, 'getRandomValues');
	const realRandom = Math.random;
	Object.defineProperty(cryptoApi, 'getRandomValues', {
		configurable: true,
		writable: true,
		value: <T extends ArrayBufferView | null>(array: T): T => {
			if (array) {
				const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
				for (let i = 0; i < bytes.length; i++) bytes[i] = nextByte();
			}
			return array;
		},
	});
	// Math.random draws from its own stream (trace ids, draft ids), so how often
	// the engine logs can never shift which import set id gets minted.
	let randomCounter = 0;
	Math.random = () => {
		const digest = createHash('sha256').update(`crosswalker-cli-random-${randomCounter++}`).digest();
		return digest.readUIntBE(0, 6) / 2 ** 48;
	};
	globalThis.Date = PinnedDate as DateConstructor;

	return () => {
		globalThis.Date = RealDate;
		Math.random = realRandom;
		if (ownGetRandom) Object.defineProperty(cryptoApi, 'getRandomValues', ownGetRandom);
		else delete (cryptoApi as unknown as Record<string, unknown>).getRandomValues;
	};
}

// --------------------------------------------------------------------- import

/**
 * The plugin's debug log with its console echo switched off: the engine logs
 * every step, which is noise on a terminal. Nothing is written to disk either
 * (logging stays disabled, as the plugin's default is).
 */
function quietDebug(app: FsApp): DebugLog {
	const log = new DebugLog(app as never, false);
	(log as unknown as { recordAndMaybeWrite: (event: unknown) => void }).recordAndMaybeWrite = () => {};
	return log;
}

function pluginStub(app: FsApp, debug: DebugLog) {
	return {
		app,
		settings: DEFAULT_SETTINGS,
		debug,
		runProjection: null,
		precomputeClosure: null,
	};
}

function slugOf(text: string): string {
	return text.toLowerCase().replace(/\.[a-z0-9]+$/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'source';
}

function readSource(flags: Flags): { abs: string; name: string; bytes: Buffer } {
	const source = stringFlag(flags, 'source', true, 'Pass the file to import, for example --source controls.csv.');
	const abs = nodePath.resolve(source);
	if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
		throw new CliError(`Source file not found: ${source}. Check the path, then run the import again.`);
	}
	return { abs, name: nodePath.basename(abs), bytes: fs.readFileSync(abs) };
}

/** A stand-in TFile for a source that lives outside the vault: only its name is read. */
function sourceHandle(name: string): TFile {
	const file = new StandInTFile(name) as TFile & { name: string; extension: string };
	file.name = name;
	file.extension = (name.split('.').pop() ?? '').toLowerCase();
	return file;
}

/** Resolve --recipe: a built-in id, a recipe JSON path, or absent (detect the structure). */
function resolveRecipe(flags: Flags): RecipeRegistryEntry | null {
	const value = stringFlag(flags, 'recipe');
	if (value === undefined || value === 'default') return null;
	const builtIn = RECIPE_REGISTRY.find((entry) => entry.id === value);
	if (builtIn) return builtIn;
	const abs = nodePath.resolve(value);
	if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(fs.readFileSync(abs, 'utf8'));
		} catch (error) {
			const cause = error instanceof Error ? error.message : String(error);
			throw new CliError(`Recipe file ${value} is not valid JSON: ${cause}. Fix the file, then run the import again.`);
		}
		const recipe = parsed as CrosswalkerImportRecipe;
		if (!recipe || typeof recipe !== 'object' || typeof recipe.recipe !== 'string' || !recipe.target) {
			throw new CliError(`Recipe file ${value} has no "recipe" id or "target" section. Use a recipe saved from Crosswalker, or a built-in id from "bun run cw -- recipes".`);
		}
		return libraryRegistryEntry(recipe);
	}
	throw new CliError(`No built-in recipe or recipe file named "${value}". Run "bun run cw -- recipes" for the built-in ids, or pass a path to a recipe JSON file.`);
}

/** The recipe the import wizard proposes for a fresh source (structure detection, default preset). */
export function defaultRecipeEntry(parsedData: ParsedData, ontology: string, destination: string, debug: DebugLog): RecipeRegistryEntry {
	const workbench = new MappingWorkbench({
		parsedData,
		columnInfos: analyzeColumns(parsedData),
		outputPath: destination,
		debug,
		defaultPresetId: 'browsable-framework',
		sourceOntology: ontology,
		seedColumnDefaults: true,
		onChange: () => {},
	});
	// Regions are built while the detected parent link still carries its
	// `skos:broader` predicate, because that is what derives `parent_curie`.
	// The portability check accepts that implied predicate (isImpliedLinkPredicate).
	const regions = workbench.buildFinalRegions();
	const mapping = workbench.getMapping();
	const patched = patchRecipeDocument(workbench.getRecipeDocument(), { mapping, regions });
	if (!patched.ok) {
		throw new Error(patched.diagnostics
			.filter((diagnostic) => diagnostic.severity === 'blocking')
			.map((diagnostic) => diagnostic.message)
			.join('; '));
	}
	return libraryRegistryEntry(patched.recipe as CrosswalkerImportRecipe);
}

function setFlag(flags: Flags): string | undefined {
	const value = stringFlag(flags, 'set');
	if (value === undefined || value === 'new') return undefined;
	if (!/^iset-[a-z0-9]+$/.test(value)) {
		throw new CliError(`--set takes "new" or an existing set id such as iset-a0f1e2, not "${value}". Run the import once without --set to mint one.`);
	}
	return value;
}

/**
 * --sheet and --header-row: which table in the source to read, and which row
 * holds its column names. --header-row is the row number a spreadsheet shows
 * (1 is the first row), so a banner row above the headers means --header-row 2.
 * Without the flags: the first sheet, headers on its first row.
 */
export function tableFlags(flags: Flags, extension: string): { table: string; headerRow: number } {
	const table = stringFlag(flags, 'sheet', false, 'Pass a sheet name, for example --sheet "CSF 2.0".') ?? '';
	const rawRow = stringFlag(flags, 'header-row', false, 'Pass a row number, for example --header-row 2.');
	let headerRow = 0;
	if (rawRow !== undefined) {
		if (!/^[1-9][0-9]*$/.test(rawRow)) {
			throw new CliError(`--header-row takes a row number starting at 1, not "${rawRow}". Count rows the way the spreadsheet shows them.`);
		}
		headerRow = Number(rawRow) - 1;
	}
	const ext = extension.toLowerCase();
	if (ext === 'csv' || ext === 'tsv') {
		if (table !== '') throw new CliError('--sheet is for workbooks (.xlsx) and JSON files. A CSV has one table; remove --sheet.');
	}
	if (ext === 'json' && rawRow !== undefined) {
		throw new CliError('A JSON source has no header row. Remove --header-row.');
	}
	return { table, headerRow };
}

/**
 * A failed workbook import read the first sheet from its first row. Say so,
 * name the sheets, and name the sheet the recipe was written for when it
 * declares one. An offer for the user to act on, never applied by itself.
 */
async function workbookHint(file: File, entry: RecipeRegistryEntry): Promise<string> {
	let sheets: string[] = [];
	try {
		sheets = await listXLSXSheets(file);
	} catch {
		// The parse already succeeded once; a listing failure only loses the names.
	}
	const named = sheets.length > 0 ? ` Sheets in this workbook: ${sheets.map((name) => `"${name}"`).join(', ')}.` : '';
	const detect = (entry.recipe.source as { detect?: { sheet?: string; header_row?: number } } | undefined)?.detect;
	const suggested = detect?.sheet
		? ` This recipe was written for --sheet "${detect.sheet}"${detect.header_row !== undefined ? ` --header-row ${detect.header_row + 1}` : ''}.`
		: '';
	return `The import read the first sheet with column names on row 1.${named}${suggested} If the columns are elsewhere, pass --sheet <name> and --header-row <row number>.`;
}

/** Refuse Crosswalker's own mapping-table and removed-reviews files from their header content, regardless of filename. */
function assertNotInternalMappingFile(bytes: Buffer): void {
	let offset = 0;
	if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
		offset = 3;
	}
	// Fast path: non-comment files (including binary XLSX and JSON) cannot carry a `#` header block.
	while (offset < bytes.length && (bytes[offset] === 0x0a || bytes[offset] === 0x0d)) offset += 1;
	if (offset >= bytes.length || bytes[offset] !== 0x23 /* '#' */) return;
	const refusal = crosswalkerInternalMappingRefusalFromText(bytes.toString('utf8'));
	if (refusal) throw new CliError(refusal);
}

function isTypedMappingTableSource(name: string, bytes: Buffer): boolean {
	if (/\.sssom\.tsv$/i.test(name)) return false;
	if (/\.typed-mappings\.tsv$/i.test(name)) return true;
	if (!/\.tsv$/i.test(name) || /\.(mapping-table|removed-reviews)\.tsv$/i.test(name)) return false;
	return isTypedMappingTableHeader(bytes.toString('utf8'));
}

async function commandImport(flags: Flags, io: Io): Promise<number> {
	allowOnly(flags, ['vault', 'source', 'recipe', 'set', 'ontology', 'destination', 'sheet', 'header-row', 'identity-column', 'tracking-columns', 'fill-down', 'skip-existing', 'deterministic'], 'import');
	if (flags['skip-existing'] !== undefined && flags['skip-existing'] !== true) {
		throw new CliError('--skip-existing takes no value. Write it on its own.');
	}
	const app = openVault(flags);
	const vaultDir = stringFlag(flags, 'vault', true, 'Pass the vault folder, for example --vault ./my-vault.');
	const source = readSource(flags);
	assertNotInternalMappingFile(source.bytes);
	const qualifiedMappingSet = stringFlag(flags, 'set') === 'new-set-qualified';
	const refreshSetId = qualifiedMappingSet ? undefined : setFlag(flags);
	const recording = cliVaultRecording(vaultDir);

	const isSssom = /\.sssom\.tsv$/i.test(source.name);
	const isTypedTable = !isSssom && isTypedMappingTableSource(source.name, source.bytes);
	if (isSssom || isTypedTable) {
		if (flags['fill-down'] !== undefined) throw new CliError('Mapping files do not repeat blank cells. Remove --fill-down and try again.');
		const label = isTypedTable ? 'A typed mapping table' : 'A mapping file (.sssom.tsv)';
		const destinationFlag = folderFlag(flags, 'destination', false);
		const ontologyFlag = stringFlag(flags, 'ontology');
		if (flags.recipe !== undefined) {
			throw new CliError(`${label} imports without a recipe. Remove --recipe, then run the import again.`);
		}
		if (flags['identity-column'] !== undefined) {
			throw new CliError(`${label} identifies each mapping by its two ends. Remove --identity-column, then run the import again.`);
		}
		if (flags['tracking-columns'] !== undefined) {
			throw new CliError(`${label} has no tracking columns. Remove --tracking-columns, then run the import again.`);
		}
		const sourceText = source.bytes.toString('utf8');
		let releaseFile: StrmReleaseFile | undefined;
		if (isTypedTable) {
			const releaseAbs = releaseFilePathFor(source.abs);
			if (fs.existsSync(releaseAbs)) {
				if (!fs.statSync(releaseAbs).isFile()) {
					throw new CliError(`Could not read release file ${nodePath.basename(releaseAbs)} because that path is not a file. Rename or remove it, then run the import again.`);
				}
				releaseFile = { name: nodePath.basename(releaseAbs), text: fs.readFileSync(releaseAbs, 'utf8') };
			}
		}
		const candidateRows = (() => {
			if (!isTypedTable) return parseSssomTsv(sourceText).rows;
			const conversion = strmToSssomDocument(sourceText, releaseFile);
			return conversion.ok ? parseSssomTsv(conversion.sssomTsv).rows : [];
		})();
		const importSet = refreshSetId
			? { id: refreshSetId }
			: qualifiedMappingSet
				? 'new-set-qualified'
				: await newSetSchemeFor(app as never, SSSOM_CURIE_PREFIX, candidateCrosswalkCuries(candidateRows));
		// A refresh keeps the form its set already has. Asking for notes here would refuse every table set.
		const mappingForm = refreshSetId
			? (await discoverImportSet(app as never, refreshSetId))?.mapping_form
			: undefined;
		const baseOptions = {
			...(mappingForm ? { mappingForm } : {}),
			...(destinationFlag ? { outputFolder: destinationFlag } : {}),
			...(ontologyFlag ? { sourceOntology: ontologyFlag } : {}),
			overwriteMode: (flags['skip-existing'] ? 'skip' : 'replace') as 'skip' | 'replace',
			// Explicit isolation for overlapping publisher releases. Preserve the
			// automatic collision rule; never infer a refresh or change an existing set.
			importSet,
			runTier2Projection: false,
			...(recording ? {
				executionRecording: {
					...recording,
					sourceLabel: source.name,
					sourceBytes: new Uint8Array(source.bytes.buffer, source.bytes.byteOffset, source.bytes.byteLength),
					sourceFormat: isTypedTable ? 'strm-tsv' : 'sssom-tsv',
				},
			} : {}),
		};
		const result = isTypedTable
			? await runImportStrm(
				app as never,
				sourceText,
				releaseFile?.text,
				null,
				null,
				{ ...baseOptions, ...(releaseFile ? { releaseFileName: releaseFile.name } : {}) },
				quietDebug(app),
			)
			: await importSssom(app as never, sourceText, null, null, baseOptions, quietDebug(app));
		const parseErrors = result.parse.errors.map((e) => (typeof e === 'string' ? e : JSON.stringify(e)));
		const genErrors = (result.generation?.errors ?? []).map((e) => (e.row >= 0 ? `Row ${e.row}: ${e.message}` : e.message));
		for (const warning of result.parse.warnings) io.err(`warning: ${warning}`);
		for (const line of result.summary) io.out(line);
		if (parseErrors.length > 0 || genErrors.length > 0 || result.skipped === 'parse-error') {
			for (const line of [...parseErrors, ...genErrors]) io.err(line);
			io.err(`Mapping import from ${source.name} did not finish. Fix the lines above, then run the import again.`);
			return 1;
		}
		if (result.skipped === 'no-rows') {
			io.err(`${source.name} has no mapping rows. Check that the file has a header line and at least one mapping.`);
			return 1;
		}
		io.out(`Imported ${source.name} into ${result.tablePath ?? result.folder ?? '(vault)'}: ${result.generation?.upToDate.includes(result.tablePath ?? '') ? 0 : result.rowsWritten ?? (result.generation ? result.generation.created.length + result.generation.updated.length : 0)} written.`
			+ (result.generation?.importSetId ? ` Set id: ${result.generation.importSetId}.` : ''));
		return 0;
	}

	if (qualifiedMappingSet) throw new CliError('--set new-set-qualified is for mapping files (.sssom.tsv) and typed mapping tables. Use --set new for a framework import.');
	if (refreshSetId && flags.recipe === undefined) {
		const kept = await keptRecipeForSet(app, refreshSetId, undefined, 'import');
		if (isMappingTransportRecipe(kept.recipe)) {
			throw new CliError(
				`Set ${refreshSetId} was imported from a mapping file, not a control list. ` +
				`Refresh it from a mapping file (.sssom.tsv or a typed mapping table), or import ${source.name} into a new set.`,
			);
		}
		return runImport(flags, io, app, source, libraryRegistryEntry(kept.recipe), refreshSetId, kept);
	}
	return runImport(flags, io, app, source, resolveRecipe(flags), refreshSetId);
}

/**
 * Columns a kept recipe requires from a flat source that are missing from
 * `columns`. Optional interpolations, synthetic `_cw.*` lineage fields, join
 * aliases, crosswalk-edge defaults, and missing recorded tracking columns in
 * non-structural `also_emit` positions are excluded; nested recipes are left
 * to the source stage's own preflight.
 */
export function missingRecipeColumns(
	recipe: CrosswalkerImportRecipe,
	columns: readonly string[],
	optionalColumns?: ReadonlySet<string>,
): string[] {
	if (recipe.source.nest?.length) return [];
	const available = new Set(columns);
	const joinAliases = new Set(Object.keys((recipe.source as { joins?: Record<string, unknown> }).joins ?? {}));
	const leaf = recipe.target.layout[recipe.target.layout.length - 1] as { kind?: string } | undefined;
	const crosswalkDefaults = leaf?.kind === 'crosswalk-edge'
		? new Set(['mapping_set_id', 'predicate_modifier'])
		: null;
	const missing = new Set<string>();
	const checkTemplate = (template: string | undefined, allowOptional = false): void => {
		if (!template) return;
		for (const segment of parseTemplateSegments(template)) {
			if (segment.kind !== 'interp') continue;
			if (segment.interp.filters.some((filter) => filter.name === 'optional')) continue;
			const { column, literal } = interpolationColumn(segment.interp);
			if (!column || column === '_cw' || column.startsWith('_cw.')) continue;
			const root = segment.interp.path[0]?.name;
			if (root && joinAliases.has(root)) continue;
			if (crosswalkDefaults?.has(column)) continue;
			if (available.has(column)) continue;
			if (!literal && segment.interp.path.length > 1 && root && available.has(root)) continue;
			if (allowOptional && optionalColumns?.has(column)) continue;
			missing.add(column);
		}
	};
	for (const entry of recipe.target.layout) checkTemplate(entry.template);
	for (const template of recipe.target.also_emit?.tags ?? []) checkTemplate(template, true);
	for (const template of recipe.target.also_emit?.aliases ?? []) checkTemplate(template, true);
	for (const [key, template] of Object.entries(recipe.target.also_emit?.frontmatter?.managed ?? {})) {
		checkTemplate(template, key !== 'title');
	}
	for (const link of Object.values(recipe.target.also_emit?.frontmatter?.managed_links ?? {})) checkTemplate(link.template, true);
	for (const body of recipe.target.also_emit?.body ?? []) checkTemplate(body.template);
	for (const edge of recipe.target.graph_edges ?? []) {
		checkTemplate(edge.from);
		checkTemplate(edge.via);
		checkTemplate(edge.to);
	}
	const autoHeading = (recipe.target as { auto_heading?: unknown }).auto_heading;
	if (typeof autoHeading === 'string') checkTemplate(autoHeading);
	const outlineId = (recipe.source as { outline?: { id?: string } }).outline?.id;
	if (typeof outlineId === 'string') checkTemplate(outlineId);
	return [...missing];
}

/**
 * Columns a recipe reads anywhere (required or optional), including mapped
 * header aliases. Used to report newly added source columns that the kept
 * recipe does not read.
 */
export function recipeReadColumns(
	recipe: CrosswalkerImportRecipe,
	entry?: Pick<RecipeRegistryEntry, 'headerAliases'>,
	identityColumn?: string,
): Set<string> {
	const read = new Set<string>();
	const collect = (template: string | undefined): void => {
		if (!template) return;
		for (const segment of parseTemplateSegments(template)) {
			if (segment.kind !== 'interp') continue;
			const { column } = interpolationColumn(segment.interp);
			if (column && column !== '_cw' && !column.startsWith('_cw.')) read.add(column);
			const root = segment.interp.path[0]?.name;
			if (root && root !== '_cw') read.add(root);
		}
	};
	for (const level of recipe.target.layout) collect(level.template);
	for (const template of recipe.target.also_emit?.tags ?? []) collect(template);
	for (const template of recipe.target.also_emit?.aliases ?? []) collect(template);
	for (const template of Object.values(recipe.target.also_emit?.frontmatter?.managed ?? {})) collect(template);
	for (const link of Object.values(recipe.target.also_emit?.frontmatter?.managed_links ?? {})) collect(link.template);
	for (const body of recipe.target.also_emit?.body ?? []) collect(body.template);
	for (const edge of recipe.target.graph_edges ?? []) {
		collect(edge.from);
		collect(edge.via);
		collect(edge.to);
	}
	for (const crosswalk of recipe.target.crosswalks ?? []) {
		if (crosswalk.column) read.add(crosswalk.column);
	}
	const autoHeading = (recipe.target as { auto_heading?: unknown }).auto_heading;
	if (typeof autoHeading === 'string') collect(autoHeading);
	const outline = (recipe.source as { outline?: { id?: string; levels?: string[] } }).outline;
	if (outline) {
		collect(outline.id);
		for (const level of outline.levels ?? []) read.add(level);
	}
	for (const nest of recipe.source.nest ?? []) {
		collect(nest.id);
		if (typeof nest.parent_key === 'string') read.add(nest.parent_key);
		if (typeof nest.children === 'string') read.add(nest.children);
		for (const field of nest.carry ?? []) read.add(field);
	}
	if (identityColumn) read.add(identityColumn);
	if (entry?.headerAliases) {
		for (const [canonical, aliases] of Object.entries(entry.headerAliases)) {
			if (!read.has(canonical)) continue;
			for (const alias of aliases) read.add(alias);
		}
	}
	return read;
}

/**
 * The folder an existing set's notes live in, found from the notes it owns.
 * Undefined when no note carries the set yet. Refuses when its notes are
 * spread over several folders, as the plugin refuses: a guessed folder writes
 * a second copy of the set.
 */
async function discoveredSet(app: FsApp, setId: string) {
	return (await discoverImportSets(app as never)).find((candidate) => candidate.id === setId);
}

function setRootFrom(set: Awaited<ReturnType<typeof discoveredSet>>, setId: string): string | undefined {
	if (!set || set.noteCount === 0) return undefined;
	const problem = refreshRootProblem(set);
	if (problem) throw new CliError(`${problem} Or pass --destination <folder> to cw import to say where set ${setId} lives.`);
	return set.root ?? undefined;
}

/**
 * The column a new import recognizes its controls by: the one named with
 * --identity-column, else the one the import wizard would choose. A recipe or an
 * existing set already decides this, so neither takes it.
 */
async function newIdentityColumn(flags: Flags, data: ParsedData, decided: boolean): Promise<string | undefined> {
	const named = stringFlag(flags, 'identity-column', false, 'Pass a column header, for example --identity-column "Control ID".');
	if (decided) {
		if (named === undefined) return undefined;
		throw new CliError('--identity-column is for a new import without a recipe. A recipe or an existing set already decides how its controls are recognized; remove --identity-column.');
	}
	if (named === undefined) return (await suggestIdentityColumn(data)).column ?? undefined;
	if (data.columns.includes(named)) return named;
	if (named === 'none') return undefined;
	throw new CliError(`The file has no column headed "${named}". Its columns are: ${data.columns.join(', ')}. Pass one of them, or none to record no column.`);
}

/**
 * The tracking columns a new import records: the ones named with
 * --tracking-columns, else the ones the import wizard would suggest.
 */
async function newTrackingColumns(
	flags: Flags, data: ParsedData, decided: boolean, recipe: () => Parameters<typeof recordableTrackingColumns>[2], identityColumn: string | undefined,
): Promise<string[]> {
	const named = stringFlag(flags, 'tracking-columns', false, 'Pass column headers, for example --tracking-columns "Owner,Last Reviewed".');
	if (decided) {
		if (named === undefined) return [];
		throw new CliError('--tracking-columns is for a new import without a recipe. An existing set keeps the columns it was first imported with, and a recipe has none; remove --tracking-columns.');
	}
	if (named === undefined) return recordableTrackingColumns(await suggestTrackingColumns(data), data.columns, recipe(), identityColumn);
	if (named === 'none' && !data.columns.includes(named)) return [];
	if (!takesTrackingColumns(data.columns, recipe())) {
		throw new CliError('--tracking-columns is for a flat list of controls. This file holds mappings or nested records, which have no tracking columns; remove --tracking-columns.');
	}
	const columns = data.columns.includes(named) ? [named] : headerList(named);
	if (columns.length === 0) throw new CliError('--tracking-columns names no column. Pass column headers, for example --tracking-columns "Owner,Last Reviewed", or none.');
	const unknown = columns.filter((column) => !data.columns.includes(column));
	if (unknown.length > 0) {
		throw new CliError(`The file has no column headed ${unknown.map((column) => `"${column}"`).join(' or ')}. Its columns are: ${data.columns.join(', ')}. Pass some of them separated by commas, or none.`);
	}
	const allowed = recordableTrackingColumns(columns, data.columns, recipe(), identityColumn);
	const refused = columns.filter((column) => !allowed.includes(column));
	if (refused.length > 0) {
		throw new CliError(`${refused.map((column) => `"${column}"`).join(' and ')} ${refused.length === 1 ? 'names or describes' : 'name or describe'} the control itself, so a change there must cancel an approval. Leave ${refused.length === 1 ? 'it' : 'them'} out of --tracking-columns.`);
	}
	return allowed;
}

/** One line of comma-separated headers. A header that holds a comma goes in double quotes, as in the file itself. */
function headerList(line: string): string[] {
	const [cells = []] = Papa.parse<string[]>(line.trim().replace(/,\s+"/g, ',"'), { delimiter: ',' }).data;
	return [...new Set(cells.map((cell) => cell.trim()).filter((cell) => cell !== ''))];
}

/**
 * The import pipeline both `cw import` and `cw replay` run. `explicit` is the
 * already-resolved recipe (null: detect the structure, as the wizard does);
 * `refreshSetId` refreshes that set in place. Prints the summary line.
 */
async function runImport(
	flags: Flags,
	io: Io,
	app: FsApp,
	source: { name: string; bytes: Buffer },
	explicit: RecipeRegistryEntry | null,
	refreshSetId: string | undefined,
	keptRefresh?: { recipe: CrosswalkerImportRecipe; digest: string; identityColumn?: string },
): Promise<number> {
	const destinationFlag = folderFlag(flags, 'destination', false);
	const ontologyFlag = stringFlag(flags, 'ontology');
	const debug = quietDebug(app);
	const handle = sourceHandle(source.name);
	const sourceFile = new File([source.bytes], source.name);
	const baseRequest = { file: handle, ...tableFlags(flags, handle.extension) };
	let parsedData: ParsedData;
	try {
		parsedData = await parseRecognizedSource(sourceFile, { ...baseRequest, entry: explicit ?? RECIPE_REGISTRY[0] });
	} catch (error) {
		const cause = error instanceof Error ? error.message : String(error);
		throw new CliError(`Could not read ${source.name}: ${cause}. Check the file is CSV, TSV, XLSX or JSON, then run the import again.`);
	}
	if (parsedData.headerSuggestion) {
		const hint = headerHint(baseRequest.headerRow, parsedData.headerSuggestion);
		const advice = `${hint} Pass --header-row ${parsedData.headerSuggestion.row} to use them.`;
		if (refreshSetId === undefined && flags['header-row'] === undefined && parsedData.headerSuggestion.singleCellTitle) throw new CliError(`${advice} To keep the first row, pass --header-row 1. Nothing was changed.`);
		io.err(`warning: ${advice}`);
	}
	const rawSourceColumns = [...parsedData.columns];

	const identityColumn = await newIdentityColumn(flags, parsedData, explicit !== null || refreshSetId !== undefined);
	const ontology = ontologyFlag ?? explicit?.ontology ?? slugOf(source.name);
	// A refresh writes back to where the set's own notes already live, as the
	// plugin's refresh does; a recipe's default folder may not be that place.
	const refreshSet = refreshSetId && (destinationFlag === undefined || keptRefresh) ? await discoveredSet(app, refreshSetId) : undefined;
	const refreshRoot = refreshSetId && destinationFlag === undefined ? setRootFrom(refreshSet, refreshSetId) : undefined;
	const destination = destinationFlag ?? refreshRoot ?? (explicit ? undefined : `${DEFAULT_SETTINGS.defaultOutputPath}/${slugOf(source.name)}`);
	const repeat = stringFlag(flags, 'fill-down', false, 'Name the columns to repeat, for example --fill-down Family.');
	const fillDown = repeat === undefined ? [] : parsedData.columns.includes(repeat) ? [repeat] : headerList(repeat);
	if (repeat !== undefined && (refreshSetId || handle.extension === 'json')) {
		throw new CliError('Only a new spreadsheet import can choose columns to repeat. Remove --fill-down and try again.');
	}
	if (repeat !== undefined && (!fillDown.length || fillDown.some(column => !parsedData.columns.includes(column) || spreadsheetIdentity(column, identityColumn)))) {
		throw new CliError('Choose a column from the spreadsheet other than the ID column for --fill-down.');
	}
	let entry: RecipeRegistryEntry;
	if (explicit) {
		entry = ontologyFlag ? { ...explicit, ontology } : explicit;
		parsedData = applyHeaderAliases(parsedData, entry);
	} else {
		try {
			// Choose the layout from the values the notes will have. Before the repeat, a
			// category filled once per group looks unique and would name the notes.
			entry = defaultRecipeEntry(fillDown.length ? spreadsheetRows(parsedData, { fill_down: fillDown }) : parsedData, ontology, destination!, debug);
		} catch (error) {
			const cause = error instanceof Error ? error.message : String(error);
			throw new CliError(`Could not work out a layout for ${source.name}: ${cause.replace(/\.$/, '')}. Pass a recipe with --recipe, then run the import again.`);
		}
	}

	if (repeat !== undefined && entry.recipe.target.layout.find(level => level.mechanism === 'file')?.kind === 'crosswalk-edge') {
		throw new CliError('Mapping files do not repeat blank cells. Remove --fill-down and try again.');
	}
	const trackingColumns = await newTrackingColumns(flags, parsedData, explicit !== null || refreshSetId !== undefined,
		() => entry.recipe as unknown as Parameters<typeof recordableTrackingColumns>[2], identityColumn);

	let ignoredNewColumns: string[] = [];
	if (keptRefresh && refreshSetId) {
		const workbookContext = async (): Promise<string> => {
			if (!/^xlsx?$/i.test(handle.extension)) return '';
			if (flags.sheet === undefined) return ` ${await workbookHint(sourceFile, entry)}`;
			if (flags['header-row'] === undefined) {
				return ` The import read sheet "${flags.sheet}" with column names on row 1. If the column names are on another row, pass --header-row <row number>.`;
			}
			return '';
		};
		const group = refreshSet?.fill_down_groups?.find(column => !parsedData.columns.includes(column));
		if (group) throw new CliError(`This import starts a new group when “${group}” changes. Restore that column before refreshing.${await workbookContext()}`);
		const idProblem = identityColumnProblem(keptRefresh.identityColumn, parsedData.columns);
		if (idProblem) throw new CliError(`${idProblem}${await workbookContext()}`);
		const optionalMissing = missingTrackingColumns(
			refreshSet?.tracking_columns,
			parsedData.columns,
			keptRefresh.recipe as unknown as Parameters<typeof missingTrackingColumns>[2],
			refreshSet?.identity_column ?? keptRefresh.identityColumn,
		);
		const missing = missingRecipeColumns(keptRefresh.recipe, parsedData.columns, optionalMissing);
		if (missing.length > 0) {
			const needed = missing.length === 1
				? `the column "${missing[0]}"`
				: `the columns ${missing.map((column) => `"${column}"`).join(', ')}`;
			const found = parsedData.columns.length > 0
				? `Columns in ${source.name}: ${parsedData.columns.join(', ')}.`
				: `No column headers were found in ${source.name}.`;
			const hint = await workbookContext();
			const action = `Restore the missing ${missing.length === 1 ? 'column' : 'columns'} in your file and refresh again, pass another recipe with --recipe <id|path>, or import the file into a new set.`;
			throw new CliError(
				`This file does not have ${needed} that set ${refreshSetId}'s kept recipe (${keptRefresh.recipe.recipe}) needs. ` +
				`${found} Nothing was changed.${hint} ${action}`,
			);
		}
		const previousSourceColumns = await readImportSetSourceColumns(app.vault.adapter, refreshSetId);
		if (previousSourceColumns) {
			const previous = new Set(previousSourceColumns);
			const read = recipeReadColumns(keptRefresh.recipe, entry, keptRefresh.identityColumn);
			const normalizedRead = entry.headerAliases
				? new Set([...read].map(normalizeColumn))
				: null;
			ignoredNewColumns = rawSourceColumns.filter((column) =>
				!previous.has(column)
				&& !read.has(column)
				&& !(normalizedRead?.has(normalizeColumn(column)) ?? false),
			);
		}
		io.out(`Using the kept recipe ${keptRefresh.recipe.recipe} (revision ${keptRefresh.digest.slice(0, 15)}) for set ${refreshSetId}.`);
		// Said only when the built-in recipe is this copy plus that one statement, so
		// the advice can never replace a recipe somebody changed.
		const builtIn = RECIPE_REGISTRY.find((candidate) => candidate.id === keptRefresh.recipe.recipe)?.recipe;
		if (builtIn?.source.withdrawn && !keptRefresh.recipe.source.withdrawn && computeRecipeHash(keptRefresh.recipe.target, keptRefresh.recipe.source)
			=== computeRecipeHash(builtIn.target, builtIn.source)) {
			io.out(`This set's copy of the recipe does not say which controls the publisher withdrew, so they all count in the coverage total. The built-in recipe does. To leave them out, refresh once with --recipe ${builtIn.recipe}.`);
		}
	}

	const vaultDir = stringFlag(flags, 'vault', true, 'Pass the vault folder, for example --vault ./my-vault.');
	const skipExisting = booleanFlag(flags, 'skip-existing');
	const recording = cliVaultRecording(vaultDir);
	const filledBlanks = new Map<string, number>();
	const outcome = await runRecognizedImport(app as never, pluginStub(app, debug) as never, {
		...baseRequest,
		entry,
		parsedData,
		// `--destination .` is the vault root (''), which is a real choice: a
		// recipe whose file template already names its folder lands there as written.
		...(destination !== undefined ? { destination } : {}),
		...(refreshSetId
			? { refreshSetId, overwriteMode: (skipExisting ? 'skip' : 'replace') as 'skip' | 'replace' }
			: skipExisting ? { overwriteMode: 'skip' as const } : {}),
		...(identityColumn ? { identityColumn } : {}),
		...(trackingColumns.length > 0 ? { trackingColumns } : {}),
		fillDown, filledBlanks,
		...(recording ? {
			executionRecording: {
				...recording,
				sourceBytes: new Uint8Array(source.bytes.buffer, source.bytes.byteOffset, source.bytes.byteLength),
				operation: refreshSetId ? 'replay' : 'import',
				recipeSource: explicit ? (RECIPE_REGISTRY.some((r) => r.id === explicit.id) ? 'built-in' : 'file') : 'inline',
			},
		} : {}),
	});
	for (const warning of [...outcome.warnings, ...(outcome.conflicts ?? [])]) io.err(`warning: ${warning}`);
	if (!outcome.ok) {
		for (const error of outcome.errors) io.err(error);
		if (outcome.errors.length === 0) io.err(`Import of ${source.name} did not finish. Run "bun run cw -- validate --vault <dir>" to see what is wrong.`);
		if (/^xlsx?$/i.test(handle.extension) && flags.sheet === undefined) {
			io.err(await workbookHint(sourceFile, entry));
		}
		const leftLines = formatLeftControlsCliLines(
			outcome.leftControls ?? [],
			refreshSetId || (outcome.leftControls?.length ?? 0) > 0 ? outcome.orphansChecked : undefined,
			outcome.otherLeft,
		);
		for (const line of leftLines) io.err(line);
		// Rows that did import may still have changed what an approval was for.
		if (outcome.approvalChanges) for (const line of approvalChangeLines(outcome.approvalChanges)) io.err(line);
		if (outcome.skippedChanges) {
			for (const line of skippedChangeLines(outcome.skippedChanges, { surface: 'cli', setId: refreshSetId ?? outcome.importSetId ?? undefined })) io.err(line);
		}
		return 1;
	}
	io.out(
		`Imported ${outcome.parsedRowCount} rows from ${source.name} into ${outcome.destination || 'the vault root'}: ` +
		`${outcome.created} created, ${outcome.updated} updated, ${outcome.upToDate} up to date, ${outcome.skipped} skipped.` +
		(outcome.importSetId ? ` Set id: ${outcome.importSetId}.` : ''),
	);
	for (const [column, count] of filledBlanks) {
		io.out(count ? `Filled ${count} blank ${count === 1 ? 'cell' : 'cells'} in “${column}”.`
			: `No blank cells were filled in “${column}”. A blank needs an earlier value in the same group.`);
	}
	if (ignoredNewColumns.length > 0) {
		const one = ignoredNewColumns.length === 1;
		io.out(
			`This set's recipe does not read ${one ? 'a new column' : 'new columns'} in your file, so ${one ? 'it was' : 'they were'} not imported: ${ignoredNewColumns.join(', ')}. ` +
			// Never suggest `default`: it detects a new layout, which renames or duplicates notes.
			`To include ${one ? 'it' : 'them'}, pass a recipe that reads ${one ? 'it' : 'them'} with --recipe <id|path>. A recipe with another layout can rename notes or add a second copy of them.`,
		);
	}
	const leftLines = formatLeftControlsCliLines(
		outcome.leftControls ?? [],
		refreshSetId ? outcome.orphansChecked : undefined,
		outcome.otherLeft,
	);
	if (trackingColumns.length > 0) {
		io.out(`Changes to these columns do not affect approvals: ${trackingColumns.join(', ')}. The choice is fixed for this import. A new import can choose others with --tracking-columns.`);
	}
	if (outcome.withdrawn) io.out(withdrawnControlsText(outcome.withdrawn, outcome.skippedChanges?.withdrawnKept));
	if (outcome.approvalChanges) for (const line of approvalChangeLines(outcome.approvalChanges)) io.out(line);
	if (outcome.skippedChanges) {
		for (const line of skippedChangeLines(outcome.skippedChanges, { surface: 'cli', setId: refreshSetId ?? outcome.importSetId ?? undefined })) io.out(line);
	}
	for (const line of leftLines) io.out(line);
	return 0;
}

// ------------------------------------------------------------------- validate

interface ValidationLine {
	path: string;
	message: string;
}

/** Notes Crosswalker manages: those carrying the `_crosswalker` block. Others are counted, not judged. */
export async function validateVault(app: FsApp, folder?: string): Promise<{ checked: number; skipped: number; failures: ValidationLine[] }> {
	const prefix = folder ? `${folder.replace(/\/+$/, '')}/` : '';
	const files = (app.vault.getMarkdownFiles() as TFile[])
		.filter((file) => !prefix || file.path.startsWith(prefix))
		.sort((a, b) => a.path.localeCompare(b.path));
	let checked = 0;
	let skipped = 0;
	const failures: ValidationLine[] = [];
	for (const file of files) {
		const text = await app.vault.read(file);
		const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
		let fm: unknown = null;
		if (match) {
			try {
				// As Obsidian reads it: an unquoted date stays the text it is.
				fm = yaml.load(match[1], { schema: yaml.CORE_SCHEMA });
			} catch (error) {
				failures.push({ path: file.path, message: `frontmatter: not valid YAML (${error instanceof Error ? error.message.split('\n')[0] : String(error)})` });
				checked++;
				continue;
			}
		}
		if (!fm || typeof fm !== 'object' || !('_crosswalker' in (fm as Record<string, unknown>))) {
			skipped++;
			continue;
		}
		checked++;
		const result = validateTier1Frontmatter(fm);
		if (!result.valid) {
			for (const error of result.errors) {
				const text = String(error);
				const colon = text.indexOf(': ');
				const field = colon > 0 ? text.slice(0, colon) || '(root)' : '(root)';
				const message = colon > 0 ? text.slice(colon + 2) : text;
				failures.push({ path: file.path, message: `${field.replace(/^\//, '').replace(/\//g, '.') || '(root)'}: ${message}` });
			}
		}
	}
	return { checked, skipped, failures };
}

async function commandValidate(flags: Flags, io: Io): Promise<number> {
	allowOnly(flags, ['vault', 'folder'], 'validate');
	const app = openVault(flags);
	const folder = folderFlag(flags, 'folder', false);
	if (folder && !app.vault.getFolderByPath(folder)) {
		throw new CliError(`Folder not found in the vault: ${folder}. Check the spelling, or leave out --folder to check the whole vault.`);
	}
	const { checked, skipped, failures } = await validateVault(app, folder);
	if (checked === 0) {
		io.out(`Checked 0 Crosswalker notes (${plural(skipped, 'other note')} not checked). Nothing was validated. Check the folder path and confirm that Crosswalker notes have been imported there.`);
		return 0;
	}
	for (const failure of failures) io.out(`${failure.path}: ${failure.message}`);
	const failedNotes = new Set(failures.map((f) => f.path)).size;
	const summary = `Checked ${checked} Crosswalker notes (${skipped} other notes not checked): ${failedNotes === 0 ? 'all valid' : `${failedNotes} with problems`}.`;
	if (failures.length > 0) {
		io.err(summary);
		io.err('Fix the fields named above, or run the import again to rewrite the managed fields.');
		return 2;
	}
	io.out(summary);
	return 0;
}

// --------------------------------------------------------------------- export

function skippedNotesSuffix(count: number): string {
	if (count === 0) return '';
	return ` (${count} note${count === 1 ? '' : 's'} skipped)`;
}

function mappingExportRefused(error: unknown): never {
	const cause = error instanceof Error ? error.message : 'Could not read the mappings. Check the source folder.';
	throw new CliError(`${cause} ${NO_MAPPING_FILES_WRITTEN}`);
}

/** Strip known destinations (including spaces) and quoted filesystem paths before persisting a cause. */
function exportFailureCause(error: unknown, output: string): string {
	const message = error instanceof Error ? error.message : String(error);
	const companion = releaseFilePathFor(output);
	return message.split(companion).join(nodePath.basename(companion))
		.split(output).join(nodePath.basename(output))
		.replace(/(['"])(?:[A-Za-z]:)?[\\/]([^'"\r\n]+?)\1/g, (_, quote: string, path: string) => `${quote}${nodePath.win32.basename(path)}${quote}`)
		.replace(/(^|\s)(?:[A-Za-z]:)?[\\/][^\s]+/g, match => match.replace(/.*[\\/]/, ' '))
		.replace(/\s+/g, ' ').trim().slice(0, 320);
}

async function commandExport(flags: Flags, io: Io): Promise<number> {
	allowOnly(flags, ['vault', 'folder', 'format', 'out', 'bindings'], 'export');
	const app = openVault(flags);
	const folder = folderFlag(flags, 'folder', true)!;
	const format = stringFlag(flags, 'format', true, 'Choose --format csv, sssom, strm or oscal.');
	const out = stringFlag(flags, 'out', true, 'Pass the file to write, for example --out export.csv.');
	if (format !== 'csv' && format !== 'sssom' && format !== 'strm' && format !== 'oscal') {
		throw new CliError(`Unknown export format "${format}". Choose --format csv, sssom, strm or oscal.`);
	}
	const outAbs = nodePath.resolve(out);
	const relative = nodePath.relative(app.root, outAbs);
	const external = relative === '..' || relative.startsWith(`..${nodePath.sep}`) || nodePath.isAbsolute(relative);
	// Outside the vault the carrier is the selected directory. Never persist a host path.
	const receiptPath = (file: string) => external ? nodePath.basename(file) : nodePath.relative(app.root, file).split(nodePath.sep).join('/');
	const recorder = createExportRecorder(cliVaultRecording(app.root), receiptPath(outAbs), external ? 'external-directory' : 'active-vault');
	function write(file: string, content: string, kind: string): void {
		const path = receiptPath(file);
		if (!validateSafeRelativePath(path).valid) throw new CliError('Choose a portable export file name without reserved characters or trailing dots or spaces.');
		const previousBytes = fs.statSync(file, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(file) : undefined;
		writeCliOutput(file, content, bytes => recorder.recordObservedOutput({
			path, bytes, kind, action: previousBytes ? 'updated' : 'created', previousBytes,
		}, content));
	}

	async function perform(): Promise<number> {
		if (!app.vault.getFolderByPath(folder)) {
			throw new CliError(`Folder not found in the vault: ${folder}. Check the spelling, then run the export again.`);
		}

		if (format === 'oscal') {
			const bindings = stringFlag(flags, 'bindings', true, 'Pass --bindings with the vault-relative JSON file for this release.');
			const result = await exportFolderAsOscal(app as never, folder, bindings);
			recordExportSource(recorder, result);
			write(outAbs, result.json, 'oscal-json');
			for (const line of result.leftOut) io.err(`warning: ${line}`);
			io.out(`Exported ${plural(result.rowCount, 'control mapping')} from ${folder} to ${out}.`);
			return 0;
		}
		if (flags.bindings !== undefined) throw new CliError('--bindings is only used with --format oscal. Remove it or choose oscal.');

		if (format === 'csv') {
			const result = await exportFolderAsCsv(app as never, folder, {
				library: obsidianRecipeLibraryFiles(app as never),
			});
			recordExportSource(recorder, result);
			if (result.rowCount === 0 && (result.mappingCount ?? 0) > 0) {
				throw new CliError(`${folder} holds ${result.mappingCount} mappings and no concepts. Export it with --format sssom or --format strm instead.`);
			}
			if (result.rowCount === 0) {
				for (const reason of explainSkippedNotes(result.skipped)) io.err(`warning: ${reason}`);
				io.err(`Nothing to export from ${folder} as csv${skippedNotesSuffix(result.skipped.length)}. Check the folder holds imported concepts.`);
				return 1;
			}
			write(outAbs, result.csv, 'csv');
			io.out(csvExportNotice({ ...result, skippedCount: result.skipped.length, skipReasons: explainSkippedNotes(result.skipped) }, out));
			return 0;
		}

		if (format === 'sssom') {
			const result = await exportFolderAsSssomTsv(app as never, folder).catch(mappingExportRefused);
			recordExportSource(recorder, result);
			const reasons = result.skipReasons ?? [];
			for (const line of result.leftOut ?? reasons) io.err(`warning: ${line}`);
			if (result.rowCount === 0) {
				io.err(`Nothing to export from ${folder} as sssom${skippedNotesSuffix(result.skipped.length)}.${reasons.length ? '' : ' Check the folder holds mappings.'} ${NO_MAPPING_FILES_WRITTEN}`);
				return 1;
			}
			write(outAbs, result.tsv, 'sssom-tsv');
			for (const warning of result.warnings) io.err(`warning: ${warning}`);
			io.out(`Exported ${result.rowCount} rows from ${folder} to ${out}${skippedNotesSuffix(result.skipped.length)}.`);
			io.out(releaseRecordLine(result.release_record, result.recordedCount === undefined ? undefined : { exported: result.rowCount, recorded: result.recordedCount }));
			return 0;
		}

		const result = await exportFolderAsStrmTsv(app as never, folder).catch(mappingExportRefused);
		recordExportSource(recorder, result);
		const reasons = result.skipReasons ?? [];
		for (const line of result.leftOut ?? reasons) io.err(`warning: ${line}`);
		if (result.rowCount === 0) {
			io.err(`Nothing to export from ${folder} as strm${skippedNotesSuffix(result.skipped.length)}.${reasons.length ? '' : ' Check the folder holds mappings.'} ${NO_MAPPING_FILES_WRITTEN}`);
			return 1;
		}
		const releaseAbs = releaseFilePathFor(outAbs);
		const releaseOut = releaseFilePathFor(out);
		if (result.record && fs.existsSync(releaseAbs) && !fs.statSync(releaseAbs).isFile()) {
			throw new CliError(`Could not write release file ${releaseOut} because that path is not a file. Rename that item, then export again. ${NO_MAPPING_FILES_WRITTEN}`);
		}
		write(outAbs, result.tsv, 'strm-tsv');
		const releaseState: ReleaseRecordState = result.record ? result.release_record ?? 'recorded' : 'derived';
		if (result.record) write(releaseAbs, strmReleaseFileContent(result.record, nodePath.basename(outAbs)), 'mapping-set');
		io.out(`Exported ${result.rowCount} rows from ${folder} to ${out}${skippedNotesSuffix(result.skipped.length)}.`);
		if (result.record) {
			if (releaseState === 'recorded-partial') {
				io.out(`${partialExportLine(result.rowCount, result.record.assertion_count)} Release file: ${releaseOut}.`);
			} else {
				io.out(`Release record: recorded. Release file written to ${releaseOut}.`);
			}
		} else {
			let releaseLine = 'Release record: derived from rows (no release record). No release file was written.';
			if (fs.existsSync(releaseAbs) && fs.statSync(releaseAbs).isFile()) {
				try {
					const previousBytes = fs.readFileSync(releaseAbs);
					fs.unlinkSync(releaseAbs);
					recorder.recordDeletedOutput({ path: receiptPath(releaseAbs), previousBytes, kind: 'mapping-set' });
					releaseLine += ` Removed stale release file ${releaseOut} because it no longer matches this table.`;
				} catch {
					recorder.addWarning({ code: 'export.stale_release_not_removed', message: 'The previous release file could not be removed.', stage: 'cleanup' });
					releaseLine += ` The old release file ${releaseOut} no longer matches this table. Delete it before importing the table.`;
				}
			}
			io.out(releaseLine);
		}
		return 0;
	}

	let code: number;
	try {
		code = await perform();
	} catch (error) {
		// Filesystem errors may contain absolute host paths. Keep them out of the receipt.
		recorder.addError({ code: `export.${format}.failed`, message: `Could not export ${folder} as ${format}. ${exportFailureCause(error, outAbs)}`, stage: 'export' });
		await recorder.finalize(recorder.hasRetainedWrites ? 'partial' : 'failed');
		throw error;
	}
	if (code) recorder.addError({ code: `export.${format}.failed`, message: `No rows could be exported as ${format}.`, stage: 'export' });
	await recorder.finalize(code ? 'failed' : 'succeeded');
	return code;
}

// --------------------------------------------------------------------- replay

/**
 * The recipe revision a set ran, found by identity: the notes whose provenance
 * names the set say which recipe document digest wrote them, and the import
 * kept that exact revision under `_crosswalker/import-sets/<set id>/`. Never
 * found by folder or file name, and never re-resolved from the library by id
 * (the library may hold a later revision than the one that ran).
 */
export async function keptRecipeForSet(
	app: FsApp,
	setId: string,
	digestFlag: string | undefined,
	caller: 'replay' | 'import' = 'replay',
): Promise<{ recipe: CrosswalkerImportRecipe; digest: string; identityColumn?: string }> {
	const activeCounts = new Map<string, number>();
	const allCounts = new Map<string, number>();
	let notes = 0;
	let identityColumn: string | undefined;
	for (const file of app.vault.getMarkdownFiles() as TFile[]) {
		const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
		if (!frontmatter) continue;
		const stamp = recipeStampOf(frontmatter);
		if (stamp.setId !== setId) continue;
		notes++;
		const importSetBlock = (frontmatter._crosswalker as { import_set?: { identity_column?: unknown } } | undefined)?.import_set;
		if (typeof importSetBlock?.identity_column === 'string' && importSetBlock.identity_column.trim() !== '') {
			identityColumn ??= importSetBlock.identity_column;
		}
		// Notes from before digests were stamped name no revision; they cannot pick one.
		if (!stamp.digest) continue;
		allCounts.set(stamp.digest, (allCounts.get(stamp.digest) ?? 0) + 1);
		// Leave out notes a refresh no longer writes (controls marked removed from
		// the source and Crosswalker's own group notes) unless nothing else is left.
		if (!isRemovedFromSource(frontmatter) && !isGeneratedGroup(frontmatter)) {
			activeCounts.set(stamp.digest, (activeCounts.get(stamp.digest) ?? 0) + 1);
		}
	}
	if (notes === 0) {
		throw new CliError(
			`No notes in this vault belong to set ${setId}. Check the set id: any imported note shows it under _crosswalker, import_set, id. ` +
			'Pass that id with --set.',
		);
	}
	const counts = activeCounts.size > 0 ? activeCounts : allCounts;
	const noKeptCopy = (digest?: string): CliError => new CliError(
		`Set ${setId} has no kept copy of the recipe revision ${digest ? `${digest} ` : ''}it ran. ` +
		'The set was imported before copies were kept, or the copy was removed. ' +
		`Run "bun run cw -- import --vault <dir> --source <file> --set ${setId} --recipe <id|path>" instead.`,
	);
	let digest: string;
	if (digestFlag !== undefined) {
		if (!allCounts.has(digestFlag)) {
			const known = [...counts.keys()].sort();
			throw new CliError(
				`No note in set ${setId} was written by recipe revision ${digestFlag}. ` +
				(known.length > 0 ? `Revisions in this set: ${known.join(', ')}. Pass one of them with --digest.` : 'Leave out --digest.'),
			);
		}
		digest = digestFlag;
	} else if (counts.size === 0) {
		throw noKeptCopy();
	} else if (counts.size > 1) {
		const sorted = [...counts.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
		const listed = sorted
			.map(([d, n]) => `${d} (${n} ${n === 1 ? 'note' : 'notes'})`)
			.join(', ');
		const topDigest = sorted[0][0];
		const nextStep = caller === 'import'
			? `Choose the revision you want to keep and run "bun run cw -- replay --vault <dir> --set ${setId} --source <file> --digest ${topDigest}" once to bring the current controls onto one revision, or pass a recipe with --recipe <id|path>.`
			: `Pass the revision to run again with --digest, for example --digest ${topDigest}.`;
		throw new CliError(
			`Set ${setId} has control notes written by more than one recipe revision: ${listed}. ${nextStep}`,
		);
	} else {
		digest = [...counts.keys()][0];
	}
	const recipe = await readImportSetRecipe(app.vault.adapter, setId, digest);
	if (!recipe) throw noKeptCopy(digest);
	return { recipe, digest, ...(identityColumn ? { identityColumn } : {}) };
}

/** A kept recipe the import path cannot run: the recipe a mapping file (.sssom.tsv) import builds for itself. */
function isMappingTransportRecipe(recipe: CrosswalkerImportRecipe): boolean {
	const leaf = recipe.target.layout[recipe.target.layout.length - 1] as { kind?: string } | undefined;
	return /^sssom-/.test(recipe.recipe) && leaf?.kind === 'crosswalk-edge';
}

/**
 * `cw replay`: the command line "Run again". Refresh a set from a source file
 * with the exact recipe revision that set ran, through the same pipeline as
 * `cw import --set <id> --recipe <that recipe>`.
 */
async function commandReplay(flags: Flags, io: Io): Promise<number> {
	allowOnly(flags, ['vault', 'set', 'source', 'sheet', 'header-row', 'digest', 'deterministic'], 'replay');
	const app = openVault(flags);
	const setId = stringFlag(flags, 'set', true, 'Pass the set to refresh, for example --set iset-a0f1e2. Any imported note shows its set id under _crosswalker, import_set, id.');
	if (!/^iset-[a-z0-9]{6}$/.test(setId)) {
		throw new CliError(`--set takes an existing set id such as iset-a0f1e2, not "${setId}". Any imported note shows its set id under _crosswalker, import_set, id.`);
	}
	if (flags.source === undefined) {
		throw new CliError(
			'Missing --source. Crosswalker keeps no copy of the source file, so pass the file this set was imported from, ' +
			'or a newer release of it, for example --source controls.csv.',
		);
	}
	const digestFlag = stringFlag(flags, 'digest', false, 'Pass a recipe revision, for example --digest sha256-<hex>.');
	if (digestFlag !== undefined && !/^sha256-[a-f0-9]{64}$/.test(digestFlag)) {
		throw new CliError(`--digest takes a recipe revision such as sha256- followed by 64 hex characters, not "${digestFlag}". Copy it from the recipe_document_digest line of a note in the set.`);
	}
	const source = readSource(flags);
	assertNotInternalMappingFile(source.bytes);
	const { recipe, digest } = await keptRecipeForSet(app, setId, digestFlag);
	if (isMappingTransportRecipe(recipe) || /\.sssom\.tsv$/i.test(source.name) || isTypedMappingTableSource(source.name, source.bytes)) {
		throw new CliError(
			`Set ${setId} was imported from a mapping file, which imports without a recipe, so there is no recipe to run again. ` +
			`Run "bun run cw -- import --vault <dir> --source <file> --set ${setId}" instead.`,
		);
	}
	io.out(`Running recipe ${recipe.recipe} (revision ${digest.slice(0, 15)}) again into set ${setId}.`);
	return runImport(flags, io, app, source, libraryRegistryEntry(recipe), setId);
}

async function commandGraph(flags: Flags, io: Io, action?: string): Promise<number> {
	if (action === 'connections') {
		allowOnly(flags, ['vault', 'source-set', 'target-set', 'focus-curie', 'focus-set', 'search', 'limit', 'offset'], 'graph connections');
		const numeric = (name: string, fallback: number): number => {
			const raw = stringFlag(flags, name);
			if (raw !== undefined && !/^\d+$/.test(raw)) throw new CliError(`--${name} needs a whole nonnegative integer. Use --limit 40 and --offset 0 for the first page.`);
			return raw === undefined ? fallback : Number(raw);
		};
		const result = await connectionsFromCli(stringFlag(flags, 'vault', true, 'Pass an existing vault folder.'), {
			sourceSet: stringFlag(flags, 'source-set', true, 'Choose its minted import-set id.'),
			targetSet: stringFlag(flags, 'target-set', true, 'Choose its minted import-set id.'),
			focusCurie: stringFlag(flags, 'focus-curie'), focusSet: stringFlag(flags, 'focus-set'), search: stringFlag(flags, 'search'),
			limit: numeric('limit', 40), offset: numeric('offset', 0),
		});
		io.out(JSON.stringify(result, null, 2)); return 0;
	}
	allowOnly(flags, ['vault', 'config-dir', 'mode', 'apply'], 'graph configure');
	const mode = stringFlag(flags, 'mode') ?? 'colors';
	if (mode !== 'colors' && mode !== 'overview') throw new CliError('Invalid graph mode. Choose --mode colors or --mode overview.');
	if (flags.apply !== undefined && flags.apply !== true) throw new CliError('--apply takes no value. Leave it out for a no-write preview.');
	const vault = stringFlag(flags, 'vault', true, 'Pass the existing vault folder.');
	const result = await configureGraphFromCli(vault, stringFlag(flags, 'config-dir'), mode, flags.apply === true);
	io.out(JSON.stringify(result, null, 2));
	return result.status === 'stale' || result.status === 'partial' ? 1 : 0;
}

/** Read-only framework summary: the copy-button text, or its data as JSON. */
async function commandFrameworks(flags: Flags, io: Io): Promise<number> {
	allowOnly(flags, ['vault', 'framework', 'json', 'unmapped'], 'frameworks');
	if (flags.unmapped !== undefined && flags.unmapped !== true) throw new CliError('--unmapped takes no value. Write it on its own.');
	if (flags.json !== undefined && flags.json !== true) throw new CliError('--json takes no value. Write it on its own.');
	const app = openVault(flags);
	if (flags.unmapped) {
		const { loadUnmappedFrameworkReport } = await import('../src/views/unmapped-framework-report');
		const all = await loadUnmappedFrameworkReport(app as never);
		const prefix = stringFlag(flags, 'framework');
		const groups = prefix === undefined ? all : all.filter(g => g.framework === prefix);
		if (prefix !== undefined && !groups.length) throw new CliError(`No framework with id prefix "${prefix}". Run without --framework to list all frameworks.`);
		if (flags.json) io.out(JSON.stringify(groups, null, 2));
		else if (!groups.length) io.out('No installed framework entries found.');
		else for (const g of groups) {
			io.out(`${g.framework}: ${g.unmapped.length} of ${g.total} entries unmapped`);
			for (const entry of g.unmapped) io.out(`  ${entry.id} (${entry.kind})${entry.missingCounterpart ? ' [missing counterpart]' : ''}: ${entry.path}`);
		}
		return 0;
	}
	const result = discoverInstalledFrameworks(app as never);
	if (result.state === 'indexing') throw new CliError(`${result.pending} notes could not be read. Check that the vault folder is readable, then run it again.`);
	const wanted = stringFlag(flags, 'framework');
	const frameworks = wanted === undefined ? result.frameworks : result.frameworks.filter((f) => f.id === wanted);
	if (wanted !== undefined && frameworks.length === 0) {
		const known = result.frameworks.map((f) => f.id).join(', ') || 'none';
		throw new CliError(`No framework with id prefix "${wanted}" in this vault. Known prefixes: ${known}.`);
	}
	if (flags.json) io.out(JSON.stringify(frameworks, null, 2));
	else io.out(wanted === undefined ? frameworksSummaryText(frameworks) : frameworkSummaryText(frameworks[0]));
	return 0;
}

async function commandStack(flags: Flags, io: Io, action?: string): Promise<number> {
	if (action !== 'build') throw new CliError('Choose "cw stack build". Run "bun run cw -- help" for the required options.');
	allowOnly(flags, ['file', 'vault', 'sources-dir', 'receipt-out'], 'stack build');
	const file = stringFlag(flags, 'file', true, 'Pass a stack file, for example --file stacks/public-grc-demo.stack.json.');
	const vault = stringFlag(flags, 'vault', true, 'Pass a separate empty output folder with --vault.');
	const sourcesDir = stringFlag(flags, 'sources-dir', false, 'Pass the checkout containing Frameworks/.');
	const receiptOut = stringFlag(flags, 'receipt-out', false, 'Pass a separate file path (.json) or directory for the execution receipt.');
	if (!file || !vault || sourcesDir === '' || receiptOut === '') throw new CliError('A stack build needs a stack file and output folder. Supply a path for each option you pass.');
	// Only the stack command loads the schema and mapping readers. Its imports
	// invoke the same CLI entry point but must not pay that startup cost.
	const { buildStack } = await import('../tools/lib/stack-build');
	const { StackFileError } = await import('../tools/lib/stack-file');
	let receiptOptions: { receiptFile?: string; receiptDir?: string } = {};
	if (receiptOut !== undefined) {
		const absReceipt = nodePath.resolve(receiptOut);
		const exists = fs.existsSync(absReceipt);
		const isDir = exists ? fs.statSync(absReceipt).isDirectory() : !receiptOut.toLowerCase().endsWith('.json');
		receiptOptions = isDir ? { receiptDir: receiptOut } : { receiptFile: receiptOut };
	}
	try {
		return buildStack({
			file,
			vault,
			sourcesDir,
			...receiptOptions,
			...(receiptOut !== undefined ? {
				onExecutionFinalized: (finalized) => {
					io.out(`Execution receipt: ${finalized.record.execution_id} (${finalized.record.status}) -> ${finalized.location.path}`);
				},
			} : {}),
		}, io);
	} catch (error) {
		if (error instanceof StackFileError) throw new CliError(error.message);
		throw error;
	}
}

async function commandRuns(flags: Flags, positional: string[], io: Io, action?: string): Promise<number> {
	if (!action) throw new CliError(`Choose one of: ${RUNS_ACTIONS.map((a) => `cw runs ${a}`).join(', ')}.`);
	const vaultDir = stringFlag(flags, 'vault') ?? '.';
	if (action === 'list') {
		allowOnly(flags, ['vault', 'operation', 'status', 'limit', 'json'], 'runs list');
		return runCliRunsList({
			vaultDir,
			operation: stringFlag(flags, 'operation'),
			status: stringFlag(flags, 'status'),
			limit: stringFlag(flags, 'limit'),
			json: booleanFlag(flags, 'json'),
		}, io);
	}
	const executionId = positional[0];
	if (!executionId || positional.length > 1) {
		throw new CliError(`"cw runs ${action}" requires a single <execution-id> argument.`);
	}
	if (action === 'show') {
		allowOnly(flags, ['vault', 'json'], 'runs show');
		return runCliRunsShow({ vaultDir, executionId, json: booleanFlag(flags, 'json') }, io);
	}
	if (action === 'export') {
		allowOnly(flags, ['vault', 'out'], 'runs export');
		const outFile = stringFlag(flags, 'out', true, 'Pass the output JSON path with --out.');
		return runCliRunsExport({ vaultDir, executionId, outFile }, io);
	}
	allowOnly(flags, ['vault', 'allow-non-succeeded'], 'runs commit-message');
	return runCliRunsCommitMessage({
		vaultDir,
		executionId,
		allowNonSucceeded: booleanFlag(flags, 'allow-non-succeeded'),
	}, io);
}

async function commandPackage(
	flags: Flags,
	multiFlags: MultiFlags,
	positional: string[],
	io: Io,
	action?: string,
): Promise<number> {
	if (!action) throw new CliError(`Choose one of: ${PACKAGE_ACTIONS.map((a) => `cw package ${a}`).join(', ')}.`);
	if (action === 'create') {
		allowOnly(
			flags,
			['vault', 'out', 'id', 'version', 'title', 'kind', 'description', 'publisher', 'license', 'attribution', 'include', 'execution', 'sign-key', 'key-id'],
			'package create',
		);
		const vaultDir = stringFlag(flags, 'vault', true, 'Pass the vault folder with --vault.');
		const outZip = stringFlag(flags, 'out', true, 'Pass the output .zip path with --out.');
		const packageId = stringFlag(flags, 'id', true, 'Pass the package id with --id.');
		const packageVersion = stringFlag(flags, 'version', true, 'Pass the package version with --version.');
		const title = stringFlag(flags, 'title', true, 'Pass the package title with --title.');
		return runCliPackageCreate({
			vaultDir,
			outZip,
			packageId,
			packageVersion,
			title,
			kind: stringFlag(flags, 'kind'),
			description: stringFlag(flags, 'description'),
			publisher: stringFlag(flags, 'publisher'),
			license: stringFlag(flags, 'license'),
			attribution: stringFlag(flags, 'attribution'),
			includes: repeatedStringFlag(flags, multiFlags, 'include'),
			executions: repeatedStringFlag(flags, multiFlags, 'execution'),
			signKeyFile: stringFlag(flags, 'sign-key'),
			keyId: stringFlag(flags, 'key-id'),
		}, io);
	}

	const zipPath = positional[0];
	if (!zipPath || positional.length > 1) {
		throw new CliError(`"cw package ${action}" requires a single <zip> file argument.`);
	}
	if (action === 'inspect') {
		allowOnly(flags, ['json'], 'package inspect');
		return runCliPackageInspect({ zipPath, json: booleanFlag(flags, 'json') }, io);
	}
	if (action === 'verify') {
		allowOnly(flags, ['vault', 'public-key', 'trust-fingerprint', 'json'], 'package verify');
		return runCliPackageVerify({
			vaultDir: stringFlag(flags, 'vault'),
			zipPath,
			publicKeyFile: stringFlag(flags, 'public-key'),
			trustFingerprints: repeatedStringFlag(flags, multiFlags, 'trust-fingerprint'),
			json: booleanFlag(flags, 'json'),
		}, io);
	}
	if (action === 'export-manifest') {
		allowOnly(flags, ['out'], 'package export-manifest');
		const outFile = stringFlag(flags, 'out', true, 'Pass the output manifest JSON path with --out.');
		return runCliPackageExportManifest({ zipPath, outFile }, io);
	}
	if (action === 'sign') {
		allowOnly(flags, ['out', 'sign-key', 'key-id'], 'package sign');
		const outZip = stringFlag(flags, 'out', true, 'Pass the output signed .zip path with --out.');
		const signKeyFile = stringFlag(flags, 'sign-key', true, 'Pass the Ed25519 key file with --sign-key.');
		return runCliPackageSign({
			zipPath,
			outZip,
			signKeyFile,
			keyId: stringFlag(flags, 'key-id'),
		}, io);
	}
	allowOnly(flags, ['out', 'format', 'public-key', 'trust-fingerprint'], 'package fre-902-13');
	const outFile = stringFlag(flags, 'out', true, 'Pass the output draft file path with --out.');
	return runCliPackageFre90213({
		zipPath,
		outFile,
		format: stringFlag(flags, 'format'),
		publicKeyFile: stringFlag(flags, 'public-key'),
		trustFingerprints: repeatedStringFlag(flags, multiFlags, 'trust-fingerprint'),
	}, io);
}

// ----------------------------------------------------------------------- main

/** Run one command. Returns the exit code; never calls process.exit. */
export async function runCli(argv: string[], io: Io = { out: (l) => console.log(l), err: (l) => console.error(l) }): Promise<number> {
	let restore: (() => void) | null = null;
	try {
		const { command, flags, multiFlags, positional, action } = parseFlags(argv);
		if (!command || command === 'help' || command === '--help' || flags.help) {
			io.out(USAGE);
			return command ? 0 : 1;
		}
		if (flags.deterministic !== undefined && flags.deterministic !== true) {
			throw new CliError('--deterministic takes no value. Write it on its own.');
		}
		if (flags.deterministic) restore = installDeterminism();
		switch (command) {
			case 'import':
				return await commandImport(flags, io);
			case 'validate':
				return await commandValidate(flags, io);
			case 'export':
				return await commandExport(flags, io);
			case 'replay':
				return await commandReplay(flags, io);
			case 'stack':
				return await commandStack(flags, io, action);
			case 'graph':
				return await commandGraph(flags, io, action);
			case 'snapshot': {
				allowOnly(flags, ['vault', 'query'], 'snapshot');
				const slug = stringFlag(flags, 'query', true, 'Use the folder name of a saved query.');
				const { saveSnapshot } = await import('./snapshot');
				const dir = stringFlag(flags, 'vault', true, 'Pass the folder containing the saved query.');
				if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new CliError('Could not find the vault. Check the folder passed to --vault.');
				const result = await saveSnapshot(createFsApp(dir), slug);
				if ('error' in result) throw new CliError(result.error);
				io.out(result.file.path);
				return 0;
			}
			case 'frameworks':
				return await commandFrameworks(flags, io);
			case 'runs':
				return await commandRuns(flags, positional, io, action);
			case 'package':
				return await commandPackage(flags, multiFlags, positional, io, action);
			case 'recipes':
				for (const entry of RECIPE_REGISTRY) io.out(`${entry.id}  ${entry.label}`);
				return 0;
			default:
				throw new CliError(`Unknown command "${command}". Run "bun run cw -- help" for the list.`);
		}
	} catch (error) {
		if (error instanceof CliError || error instanceof CliAuditError) io.err(error.message);
		else if (error instanceof ConnectionsError) {
			io.err(error.message);
			if (error.details) io.err(JSON.stringify({ errorDetails: error.details }));
		} else {
			const cause = error instanceof Error ? error.message : String(error);
			io.err(`Crosswalker stopped: ${cause}. Check the inputs named in the command, then run it again.`);
		}
		return 1;
	} finally {
		restore?.();
	}
}
