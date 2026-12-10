/**
 * Pure, browser-safe session state, format distinction, lossless preservation
 * guards, read-only step summaries, and logical-reference export for portable
 * v0 `.stack.json` build files.
 *
 * Intentionally free of Node-only and Obsidian imports so the same logic runs
 * in the plugin UI, OpenClast/browser builds, and unit tests.
 */
import type { MappingForm } from '../../generation/import-set-block';
import { ATTACK_MAPPING_RELEASE } from '../recipe-registry';
import {
	assertRelativeStackPath,
	collectStackInputs,
	extractQuerySetReferences,
	isRecipePath,
	parseStackFile,
	READER_INPUTS,
	RESTRICTED,
	START_HERE_PLACEHOLDERS,
	StackFileError,
	stackInputRoot,
	validateStackFile,
	type StackFile,
	type StackInputInventory,
	type StackStep,
	type StackStepKind,
} from './stack-file-contract';
import { activeMappings, frameworkSlots, newMappingForm, stackSourceWhere, type StackSelection } from './stack-model';
import { normalizeStackDefinition } from './stack-persistence';

export const STACK_FILE_EXTENSION = '.stack.json';

export const BUILT_IN_CSF_80053_SOURCE = 'recipes/import/crosswalks/nist-csf-2-to-nist-800-53.sssom.tsv';

export type StackJsonFormat = 'v0-build-file' | 'legacy-preset' | 'run-history' | 'unknown';

export interface StackBuildFileSession {
	/** Immutable deep clone of the validated document as opened or last saved. */
	readonly loaded: StackFile;
	/** Editable working copy; safe metadata edits only, never rebuilt from StackDefinition. */
	document: StackFile;
	/** Logical filename only (never a host filesystem path). */
	sourceName: string;
	/** Logical vault-relative path when opened from or saved to the vault. */
	vaultPath?: string;
	/** Where the currently open build file came from. */
	origin: 'vault' | 'external';
}

export interface StackBuildFileMetadataPatch {
	id?: string;
	label?: string;
	description?: string;
	public?: boolean;
}

export interface PreparedStackBuildFileSave {
	stack: StackFile;
	json: string;
	suggestedFileName: string;
}

export interface StackStepSummary {
	index: number;
	id: string;
	kind: StackStepKind;
	kindLabel: string;
	title: string;
	details: string[];
	editable: false;
	readOnlyReason: string;
}

export interface StackBuildFileSummary {
	id: string;
	label: string;
	description: string;
	public: boolean;
	requires: Array<{ path: string; root: 'sources' | 'repo' }>;
	guardMarker?: string;
	inputs: StackInputInventory;
	steps: StackStepSummary[];
}

export interface GuidedFrameworkSourceRef {
	path: string;
	destination?: string;
	sheet?: string;
	/** 0-based header row from recognition; converted to 1-based for v0 .stack.json. */
	headerRow?: number;
}

export interface GuidedMappingSourceRef {
	path: string;
	destination?: string;
}

export interface GuidedStackExportInput {
	selection: StackSelection;
	label: string;
	id?: string;
	description?: string;
	publicStack?: boolean;
	frameworkSources: Readonly<Record<string, GuidedFrameworkSourceRef>>;
	mappingSources: Readonly<Record<string, GuidedMappingSourceRef>>;
	mappingForms?: Readonly<Record<string, MappingForm>>;
	runMappingForm?: MappingForm | null;
	defaultMappingForm?: MappingForm;
}

export const STEP_KIND_LABELS: Readonly<Record<StackStepKind, string>> = {
	import: 'Import',
	'derived-mappings': 'Derived mappings',
	note: 'Note',
	'set-fields': 'Set fields',
	license: 'License',
	query: 'Query',
	'start-here': 'Start here',
	graph: 'Graph',
	report: 'Report',
};

const FORBIDDEN_RUN_HISTORY_KEYS = new Set([
	'slotSets',
	'mappingSets',
	'stackRuns',
	'importSetId',
	'sourceDigest',
	'recipeDigest',
	'finishedAt',
]);

const FORBIDDEN_PAYLOAD_KEYS = new Set([
	'bytes',
	'sourceBytes',
	'fileBytes',
	'rawBytes',
	'base64',
]);

const DATA_URI_PATTERN = /^data:[^,]*;base64,/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Deep-clone a JSON-compatible value without relying on structuredClone availability. */
export function cloneStackFile(stack: StackFile): StackFile {
	return JSON.parse(JSON.stringify(stack)) as StackFile;
}

export function isStackBuildFileName(pathOrName: string): boolean {
	return /\.stack\.json$/i.test(pathOrName.trim());
}

/**
 * Strip any host or folder prefix so display names never carry host filesystem paths.
 */
export function sanitizeLogicalFileName(name: string): string {
	const cleaned = name.trim().replace(/\\/g, '/');
	const slash = cleaned.lastIndexOf('/');
	const base = slash >= 0 ? cleaned.slice(slash + 1) : cleaned;
	return base || `stack${STACK_FILE_EXTENSION}`;
}

/**
 * Detect host OS paths, URI schemes, home prefixes, backslashes, or traversal
 * segments that must never appear in portable v0 `.stack.json` logical references.
 */
export function isHostFilesystemPath(value: string): boolean {
	const trimmed = value.trim();
	if (!trimmed) return false;
	if (trimmed.startsWith('/') || trimmed.startsWith('\\')) return true;
	if (/^[A-Za-z]:[\\/]/.test(trimmed)) return true;
	if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return true;
	if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) return true;
	if (trimmed.includes('\\')) return true;
	if (trimmed.split('/').some((part) => part === '..')) return true;
	return false;
}

/**
 * Recursively scan a candidate object for vault-specific run history fields or
 * embedded binary/data-URI payloads that must never be exported in a build file.
 */
export function findForbiddenExportField(value: unknown, pathLabel = 'stack'): string | null {
	if (typeof value === 'string') {
		if (DATA_URI_PATTERN.test(value.trim())) {
			return `embedded file bytes at ${pathLabel}`;
		}
		return null;
	}
	if (Array.isArray(value)) {
		for (let i = 0; i < value.length; i++) {
			const hit = findForbiddenExportField(value[i], `${pathLabel}[${i}]`);
			if (hit) return hit;
		}
		return null;
	}
	if (!isPlainObject(value)) return null;
	for (const [key, entry] of Object.entries(value)) {
		if (FORBIDDEN_RUN_HISTORY_KEYS.has(key)) {
			return `vault-specific run history field "${key}" at ${pathLabel}`;
		}
		if (FORBIDDEN_PAYLOAD_KEYS.has(key)) {
			return `embedded source bytes field "${key}" at ${pathLabel}`;
		}
		if (entry instanceof Uint8Array || entry instanceof ArrayBuffer) {
			return `binary source bytes at ${pathLabel}.${key}`;
		}
		const hit = findForbiddenExportField(entry, `${pathLabel}.${key}`);
		if (hit) return hit;
	}
	return null;
}

/** Distinguish portable v0 build files from legacy preset definitions and run history. */
export function detectStackJsonFormat(value: unknown): StackJsonFormat {
	if (!isPlainObject(value)) return 'unknown';
	if (value.stack === 'v0' || typeof value.stack === 'string') return 'v0-build-file';
	if ('slotSets' in value || 'mappingSets' in value || ('stackId' in value && 'finishedAt' in value)) {
		return 'run-history';
	}
	if (normalizeStackDefinition(value) !== null) return 'legacy-preset';
	if ('slots' in value && 'mappings' in value && 'detail' in value && !('steps' in value)) {
		return 'legacy-preset';
	}
	if ('steps' in value) return 'v0-build-file';
	return 'unknown';
}

/**
 * Open and validate a portable v0 `.stack.json` build file into a lossless session.
 * Refuses legacy `StackDefinition` preset JSON and `StackRunRecord` run history
 * without silently cross-converting them.
 */
export function openStackBuildFile(
	contents: string,
	options: { sourceName: string; vaultPath?: string; origin: 'vault' | 'external' },
): StackBuildFileSession {
	const sourceName = sanitizeLogicalFileName(options.sourceName);
	if (options.vaultPath !== undefined) {
		if (isHostFilesystemPath(options.vaultPath)) {
			throw new StackFileError(`Invalid vault path "${options.vaultPath}". Use a vault-relative path, not a host filesystem path.`);
		}
		assertRelativeStackPath(options.vaultPath);
	}

	let decoded: unknown;
	try {
		decoded = JSON.parse(contents);
	} catch {
		throw new StackFileError(`Stack file "${sourceName}" is not valid JSON. Fix its syntax, then try again.`);
	}

	const format = detectStackJsonFormat(decoded);
	if (format === 'legacy-preset') {
		throw new StackFileError('This file is a legacy stack preset definition, not a portable v0 .stack.json build file. Open it with "Import a stack" instead.');
	}
	if (format === 'run-history') {
		throw new StackFileError('This file contains vault-specific stack run history, not a portable v0 .stack.json build file. Open a portable .stack.json build file instead.');
	}

	const forbidden = findForbiddenExportField(decoded);
	if (forbidden) {
		throw new StackFileError(`Refusing to open build file: found ${forbidden}. Portable .stack.json files contain logical input references only.`);
	}

	const validated = validateStackFile(decoded);
	assertLogicalReferencesOnly(validated);

	return {
		loaded: cloneStackFile(validated),
		document: cloneStackFile(validated),
		sourceName,
		...(options.vaultPath ? { vaultPath: options.vaultPath } : {}),
		origin: options.origin,
	};
}

/**
 * Update only safe top-level metadata fields on an open build file session.
 * Never alters `requires`, `steps` (all 9 kinds, order, IDs, references, conditions),
 * or `guard`, and never mutates `session.loaded`.
 */
export function updateStackBuildFileMetadata(
	session: StackBuildFileSession,
	patch: StackBuildFileMetadataPatch,
): StackBuildFileSession {
	const nextDoc = cloneStackFile(session.document);
	if (patch.id !== undefined) nextDoc.id = patch.id;
	if (patch.label !== undefined) nextDoc.label = patch.label;
	if (patch.description !== undefined) nextDoc.description = patch.description;
	if (patch.public !== undefined) nextDoc.public = patch.public;
	return {
		...session,
		document: nextDoc,
	};
}

/** Return a refreshed session after a successful save, advancing the immutable baseline. */
export function commitSavedStackBuildFileSession(
	session: StackBuildFileSession,
	savedStack: StackFile,
	savedVaultPath?: string,
): StackBuildFileSession {
	const snapshot = cloneStackFile(savedStack);
	const nextVaultPath = savedVaultPath ?? session.vaultPath;
	return {
		loaded: snapshot,
		document: cloneStackFile(snapshot),
		sourceName: nextVaultPath ? sanitizeLogicalFileName(nextVaultPath) : defaultStackFileName(snapshot.id),
		...(nextVaultPath ? { vaultPath: nextVaultPath } : {}),
		origin: nextVaultPath ? 'vault' : session.origin,
	};
}

function assertPortableLogicalPath(pathValue: string, context: string): void {
	if (DATA_URI_PATTERN.test(pathValue.trim())) {
		throw new StackFileError(`Refusing to save: ${context} contains embedded file bytes instead of a logical input reference.`);
	}
	if (isHostFilesystemPath(pathValue)) {
		throw new StackFileError(`Refusing to save: "${pathValue}" (${context}) is a host filesystem path, not a portable logical input reference.`);
	}
	assertRelativeStackPath(pathValue);
}

/**
 * Verify that a build file exports ONLY portable logical references — never host
 * filesystem paths, embedded source bytes, or vault-specific run history.
 */
export function assertLogicalReferencesOnly(stack: StackFile): void {
	const forbidden = findForbiddenExportField(stack);
	if (forbidden) {
		throw new StackFileError(`Refusing to save: found ${forbidden}. Build files export logical input references only.`);
	}
	for (const req of stack.requires) {
		assertPortableLogicalPath(req, 'requires');
	}
	for (const step of stack.steps) {
		switch (step.kind) {
			case 'import':
				assertPortableLogicalPath(step.source, `step "${step.id}" source`);
				if (step.recipe && isRecipePath(step.recipe)) {
					assertPortableLogicalPath(step.recipe, `step "${step.id}" recipe`);
				}
				if (step.destination && step.destination !== '.') {
					assertPortableLogicalPath(step.destination, `step "${step.id}" destination`);
				}
				break;
			case 'derived-mappings':
				assertPortableLogicalPath(step.destination, `step "${step.id}" destination`);
				for (const [inputName, inputPath] of Object.entries(step.inputs)) {
					assertPortableLogicalPath(inputPath, `step "${step.id}" input "${inputName}"`);
				}
				break;
			case 'note':
			case 'query':
			case 'start-here':
			case 'graph':
				assertPortableLogicalPath(step.path, `step "${step.id}" path`);
				break;
			case 'set-fields':
				assertPortableLogicalPath(step.folder, `step "${step.id}" folder`);
				for (const file of step.files) {
					assertPortableLogicalPath(file, `step "${step.id}" file`);
				}
				break;
			case 'license':
				assertPortableLogicalPath(step.folder, `step "${step.id}" folder`);
				assertPortableLogicalPath(step.file, `step "${step.id}" file`);
				break;
			case 'report':
				break;
		}
	}
	if (stack.guard) {
		assertPortableLogicalPath(stack.guard.emptyOrMarker, 'guard.emptyOrMarker');
	}
}

/**
 * Guarantee that saving a loaded build file cannot silently omit, reorder, or
 * corrupt any read-only step, reference, condition, `requires` list, or `guard`.
 */
export function verifyLosslessPreservation(loaded: StackFile, candidate: StackFile): void {
	const candidateVersion: string = candidate.stack;
	if (candidateVersion !== loaded.stack) {
		throw new StackFileError(`Refusing to save: stack format version changed from "${loaded.stack}" to "${candidateVersion}".`);
	}
	if (JSON.stringify(candidate.requires) !== JSON.stringify(loaded.requires)) {
		throw new StackFileError('Refusing to save: logical input requirements ("requires") from the loaded build file would be omitted or altered.');
	}
	if (JSON.stringify(candidate.guard ?? null) !== JSON.stringify(loaded.guard ?? null)) {
		throw new StackFileError('Refusing to save: the replacement guard ("guard.emptyOrMarker") from the loaded build file would be omitted or altered.');
	}

	const candidateIds = new Set(candidate.steps.map((step) => step.id));
	for (const loadedStep of loaded.steps) {
		if (!candidateIds.has(loadedStep.id)) {
			throw new StackFileError(`Refusing to save: step "${loadedStep.id}" (${loadedStep.kind}) from the loaded build file would be omitted.`);
		}
	}

	if (candidate.steps.length !== loaded.steps.length) {
		throw new StackFileError(`Refusing to save: step count changed from ${loaded.steps.length} to ${candidate.steps.length}, which would silently alter the loaded build file.`);
	}

	for (let index = 0; index < loaded.steps.length; index++) {
		const expected = loaded.steps[index];
		const actual = candidate.steps[index];
		if (actual.id !== expected.id) {
			throw new StackFileError(`Refusing to save: step order changed at position ${index + 1} (expected "${expected.id}", found "${actual.id}").`);
		}
		if (actual.kind !== expected.kind) {
			throw new StackFileError(`Refusing to save: step "${expected.id}" changed kind from "${expected.kind}" to "${actual.kind}".`);
		}
		if (JSON.stringify(actual) !== JSON.stringify(expected)) {
			throw new StackFileError(`Refusing to save: read-only step "${expected.id}" (${expected.kind}) would be altered or corrupted.`);
		}
	}
}

export function defaultStackFileName(id: string): string {
	const safe = id.trim() || 'stack';
	return safe.endsWith(STACK_FILE_EXTENSION) ? safe : `${safe}${STACK_FILE_EXTENSION}`;
}

/**
 * Validate and serialize an open build file session losslessly.
 * Refuses any save that fails v0 contract validation, introduces host paths or
 * run history, or would omit/corrupt any part of the loaded document.
 */
export function saveStackBuildFileSession(session: StackBuildFileSession): PreparedStackBuildFileSave {
	const forbidden = findForbiddenExportField(session.document);
	if (forbidden) {
		throw new StackFileError(`Refusing to save: found ${forbidden}. Build files export logical input references only.`);
	}
	assertLogicalReferencesOnly(session.document);

	const candidate: StackFile = {
		...cloneStackFile(session.document),
		id: session.document.id.trim(),
		label: session.document.label.trim(),
		description: session.document.description.trim(),
	};

	const validated = validateStackFile(candidate);
	verifyLosslessPreservation(session.loaded, validated);
	assertLogicalReferencesOnly(validated);

	const json = `${JSON.stringify(validated, null, 2)}\n`;
	// Round-trip self-check through parseStackFile before returning bytes to write/download.
	parseStackFile(json, defaultStackFileName(validated.id));

	return {
		stack: validated,
		json,
		suggestedFileName: defaultStackFileName(validated.id),
	};
}

/** Derive a valid v0 stack id (`^[A-Za-z][A-Za-z0-9_-]*$`) from a display label. */
export function slugifyStackId(label: string): string {
	const cleaned = label
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, '-')
		.replace(/^-+|-+$/g, '');
	if (!cleaned) return 'custom-stack';
	return /^[a-z]/.test(cleaned) ? cleaned : `stack-${cleaned}`;
}

/**
 * Normalize and validate a vault-relative `.stack.json` path (browser-safe, no Node `path`).
 * Refuses plain `.json` paths so portable build files stay clearly distinct from legacy presets.
 */
export function normalizeVaultStackFilePath(rawPath: string): string {
	const raw = rawPath.trim();
	if (!raw) {
		throw new StackFileError('Enter a vault file path ending in .stack.json.');
	}
	if (isHostFilesystemPath(raw)) {
		throw new StackFileError(`"${rawPath}" is a host filesystem path. Enter a relative path inside this vault (for example, Stacks/my-build.stack.json).`);
	}
	const trimmed = raw;
	if (/\.json$/i.test(trimmed) && !isStackBuildFileName(trimmed)) {
		throw new StackFileError('Use the .stack.json extension for portable build files so they stay distinct from legacy stack preset JSON.');
	}
	const withExtension = isStackBuildFileName(trimmed) ? trimmed : `${trimmed}${STACK_FILE_EXTENSION}`;
	assertRelativeStackPath(withExtension);
	return withExtension;
}

function stepIdFromOntology(ontology: string, used: Set<string>): string {
	const base = ontology.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+/, '');
	const candidateBase = /^[A-Za-z]/.test(base) ? base : `step-${base || 'import'}`;
	let id = candidateBase;
	let suffix = 2;
	while (used.has(id)) {
		id = `${candidateBase}-${suffix++}`;
	}
	used.add(id);
	return id;
}

/**
 * Export a guided *Set up a framework stack* selection as a portable v0 `.stack.json`
 * ONLY when every selected option can be represented losslessly with logical input
 * references. Refuses clearly whenever saving would omit filters, storage forms,
 * unsupported mapping options, or missing logical paths.
 */
export function exportGuidedSelectionToStackFile(input: GuidedStackExportInput): PreparedStackBuildFileSave {
	const slots = frameworkSlots(input.selection);
	if (!slots.length) {
		throw new StackFileError('Cannot save a build file with no frameworks selected. Choose at least one framework first.');
	}

	const trimmedLabel = input.label.trim();
	if (!trimmedLabel) {
		throw new StackFileError('Stack name is empty. Enter a name before saving a build file.');
	}

	if (input.selection.detail === 'top-levels') {
		const filtered = slots.filter((slot) => stackSourceWhere(slot.ontology, input.selection.detail) !== undefined);
		if (filtered.length > 0) {
			const names = filtered.map((slot) => slot.entry.label).join(', ');
			throw new StackFileError(
				`Refusing to save: "Top framework levels as notes" applies row filters to ${names} that v0 .stack.json build files cannot represent yet. Switch Detail to "Every framework level as notes", or use a legacy stack preset instead.`,
			);
		}
	}

	const mappings = activeMappings(input.selection, slots);
	for (const mapping of mappings) {
		if (mapping.kind === 'from-slot') continue;
		const effectiveForm = newMappingForm(
			input.mappingForms?.[mapping.id],
			input.runMappingForm ?? null,
			input.defaultMappingForm,
		);
		if (effectiveForm === 'table') {
			throw new StackFileError(
				`Refusing to save: "${mapping.label}" uses mapping table storage, which v0 .stack.json build files cannot represent yet. Switch mapping storage to notes, or use a legacy stack preset instead.`,
			);
		}
		if (mapping.id === 'cri-80053') {
			throw new StackFileError(
				'Refusing to save: optional mapping "CRI Profile to NIST 800-53 (direct)" uses workbook orientation options that v0 .stack.json build files cannot represent yet. Untick that mapping, or use a legacy stack preset instead.',
			);
		}
	}

	const requires: string[] = [];
	const seenRequires = new Set<string>();
	const addRequire = (logicalPath: string) => {
		if (!seenRequires.has(logicalPath)) {
			seenRequires.add(logicalPath);
			requires.push(logicalPath);
		}
	};

	const usedIds = new Set<string>();
	const steps: StackStep[] = [];
	let touchesRestricted = false;

	for (const slot of slots) {
		const ref = input.frameworkSources[slot.ontology];
		if (!ref || !ref.path.trim()) {
			throw new StackFileError(
				`Refusing to save: "${slot.entry.label}" has no logical input path yet. Add its source file in "Add the files" first, or open an existing .stack.json build file.`,
			);
		}
		const sourcePath = ref.path.trim();
		assertPortableLogicalPath(sourcePath, slot.entry.label);
		addRequire(sourcePath);

		const destination = (ref.destination ?? slot.entry.suggestedFolder ?? '').trim().replace(/^\/+|\/+$/g, '');
		if (destination) assertPortableLogicalPath(destination, `${slot.entry.label} destination`);

		if (RESTRICTED.test(sourcePath) || (destination && RESTRICTED.test(destination)) || RESTRICTED.test(slot.ontology)) {
			touchesRestricted = true;
		}

		const id = stepIdFromOntology(slot.ontology, usedIds);
		const isSpreadsheet = /\.(xlsx|xls)$/i.test(sourcePath);
		steps.push({
			kind: 'import',
			id,
			label: slot.entry.label,
			source: sourcePath,
			recipe: slot.entry.id,
			...(isSpreadsheet && ref.sheet ? { sheet: ref.sheet } : {}),
			...(isSpreadsheet && typeof ref.headerRow === 'number' && ref.headerRow > 0 ? { headerRow: ref.headerRow + 1 } : {}),
			...(destination ? { destination } : {}),
			role: 'framework',
			graphKey: id,
		});
	}

	for (const mapping of mappings) {
		if (mapping.kind === 'from-slot') {
			// Emitted inline by the framework recipe itself; no separate step needed.
			continue;
		}
		if (mapping.kind === 'built-in') {
			if (mapping.id !== 'csf-80053') {
				throw new StackFileError(`Refusing to save: built-in mapping "${mapping.label}" has no portable v0 source reference yet.`);
			}
			const destination = `_crosswalker/mappings/${mapping.from}-to-${mapping.to}`;
			addRequire(BUILT_IN_CSF_80053_SOURCE);
			steps.push({
				kind: 'import',
				id: stepIdFromOntology(`map-${mapping.id}`, usedIds),
				label: mapping.label,
				source: BUILT_IN_CSF_80053_SOURCE,
				destination,
				role: 'mapping',
			});
			continue;
		}

		const ref = input.mappingSources[mapping.id];
		if (!ref || !ref.path.trim()) {
			throw new StackFileError(
				`Refusing to save: "${mapping.label}" has no logical input path yet. Add its mapping file in "Add the files" first, or open an existing .stack.json build file.`,
			);
		}
		const sourcePath = ref.path.trim();
		assertPortableLogicalPath(sourcePath, mapping.label);
		addRequire(sourcePath);

		const destination = (ref.destination ?? `_crosswalker/mappings/${mapping.from}-to-${mapping.to}`).trim().replace(/^\/+|\/+$/g, '');
		assertPortableLogicalPath(destination, `${mapping.label} destination`);

		if (RESTRICTED.test(sourcePath) || RESTRICTED.test(destination) || RESTRICTED.test(mapping.from) || RESTRICTED.test(mapping.to)) {
			touchesRestricted = true;
		}

		if (mapping.id === '80053-attack' || mapping.id === 'cri-attack') {
			steps.push({
				kind: 'derived-mappings',
				id: stepIdFromOntology(`map-${mapping.id}`, usedIds),
				reader: 'ctid-json',
				label: mapping.label,
				destination,
				provider: 'CTID Mappings Explorer',
				from: mapping.from,
				to: mapping.to,
				release: ATTACK_MAPPING_RELEASE,
				inputs: { bundle: sourcePath },
			});
			continue;
		}

		throw new StackFileError(`Refusing to save: mapping "${mapping.label}" cannot be represented losslessly in v0 .stack.json yet.`);
	}

	const stackId = input.id?.trim() || slugifyStackId(trimmedLabel);
	const description = input.description?.trim() || `Build ${trimmedLabel} with Crosswalker.`;
	const isPublic = input.publicStack ?? !touchesRestricted;

	const candidate: StackFile = {
		stack: 'v0',
		id: stackId,
		label: trimmedLabel,
		description,
		public: isPublic,
		requires,
		steps,
	};

	const validated = validateStackFile(candidate);
	assertLogicalReferencesOnly(validated);

	const json = `${JSON.stringify(validated, null, 2)}\n`;
	parseStackFile(json, defaultStackFileName(validated.id));

	return {
		stack: validated,
		json,
		suggestedFileName: defaultStackFileName(validated.id),
	};
}

/** Build a read-only UI summary row for any of the 9 v0 stack step kinds. */
export function summarizeStackStep(step: StackStep, zeroBasedIndex: number): StackStepSummary {
	const index = zeroBasedIndex + 1;
	const kindLabel = STEP_KIND_LABELS[step.kind];
	const readOnlyReason = 'Preserved unchanged on save (read-only in this screen).';

	switch (step.kind) {
		case 'import': {
			const details = [
				`Role: ${step.role}`,
				`Source: ${step.source} (${stackInputRoot(step.source)})`,
			];
			if (step.recipe) {
				details.push(`Recipe: ${step.recipe}${isRecipePath(step.recipe) ? ` (${stackInputRoot(step.recipe)})` : ' (built-in)'}`);
			}
			if (step.sheet) details.push(`Sheet: ${step.sheet}`);
			if (step.headerRow !== undefined) details.push(`Header row: ${step.headerRow}`);
			if (step.destination) details.push(`Destination: ${step.destination}`);
			if (step.graphKey) details.push(`Graph key: ${step.graphKey}`);
			return { index, id: step.id, kind: step.kind, kindLabel, title: step.label, details, editable: false, readOnlyReason };
		}
		case 'derived-mappings': {
			const orderedInputs = READER_INPUTS[step.reader]
				.map((name) => `${name}=${step.inputs[name]}`)
				.join(', ');
			const details = [
				`Reader: ${step.reader} (${step.from} to ${step.to})`,
				`Destination: ${step.destination}`,
				`Provider: ${step.provider} (${step.release})`,
				`Inputs: ${orderedInputs}`,
			];
			if (step.when) details.push(`Condition: ${step.when}`);
			return { index, id: step.id, kind: step.kind, kindLabel, title: step.label, details, editable: false, readOnlyReason };
		}
		case 'note': {
			const fmKeys = Object.keys(step.frontmatter);
			const details = [
				fmKeys.length ? `Frontmatter keys: ${fmKeys.join(', ')}` : 'Frontmatter: empty',
				`Body length: ${step.body.length} characters`,
			];
			return { index, id: step.id, kind: step.kind, kindLabel, title: step.path, details, editable: false, readOnlyReason };
		}
		case 'set-fields': {
			const preview = step.files.slice(0, 3).join(', ') + (step.files.length > 3 ? `, +${step.files.length - 3} more` : '');
			const details = [
				`Files (${step.files.length}): ${preview}`,
				`Fields: ${Object.keys(step.fields).join(', ')}`,
			];
			return { index, id: step.id, kind: step.kind, kindLabel, title: step.folder, details, editable: false, readOnlyReason };
		}
		case 'license': {
			const details = [
				`Publisher: ${step.publisher}`,
				`Style: ${step.style}`,
				`File: ${step.file} (${stackInputRoot(step.file)})`,
			];
			if (step.style === 'wrapped-md') {
				details.push(`License: ${step.license} (${step.shortName})`);
			}
			if (step.when) details.push(`Condition: ${step.when}`);
			return { index, id: step.id, kind: step.kind, kindLabel, title: step.folder, details, editable: false, readOnlyReason };
		}
		case 'query': {
			const refs = extractQuerySetReferences(step.params);
			const details = [`Template: ${step.template}`];
			if (refs.length) details.push(`Referenced sets: ${refs.join(', ')}`);
			const paramKeys = Object.keys(step.params);
			if (paramKeys.length) details.push(`Params: ${paramKeys.join(', ')}`);
			return { index, id: step.id, kind: step.kind, kindLabel, title: step.path, details, editable: false, readOnlyReason };
		}
		case 'start-here': {
			const placeholders = START_HERE_PLACEHOLDERS.filter((placeholder) => step.lines.includes(placeholder));
			const details = [`Lines: ${step.lines.length}`];
			if (placeholders.length) details.push(`Placeholders: ${placeholders.join(', ')}`);
			return { index, id: step.id, kind: step.kind, kindLabel, title: step.path, details, editable: false, readOnlyReason };
		}
		case 'graph':
			return {
				index,
				id: step.id,
				kind: step.kind,
				kindLabel,
				title: step.path,
				details: ['Writes graph color groups from framework steps.'],
				editable: false,
				readOnlyReason,
			};
		case 'report':
			return {
				index,
				id: step.id,
				kind: step.kind,
				kindLabel,
				title: 'Source report',
				details: ['Records logical source inputs used during the build.'],
				editable: false,
				readOnlyReason,
			};
	}
}

/** Produce a complete read-only structural summary of a v0 build file for the UI. */
export function summarizeStackBuildFile(stack: StackFile): StackBuildFileSummary {
	return {
		id: stack.id,
		label: stack.label,
		description: stack.description,
		public: stack.public,
		requires: stack.requires.map((path) => ({ path, root: stackInputRoot(path) })),
		...(stack.guard ? { guardMarker: stack.guard.emptyOrMarker } : {}),
		inputs: collectStackInputs(stack),
		steps: stack.steps.map((step, index) => summarizeStackStep(step, index)),
	};
}
