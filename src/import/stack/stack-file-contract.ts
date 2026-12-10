/**
 * Pure, browser-safe v0 stack file contract: schema + cross-step validation,
 * named-input inventory, path-root rules, and ordered build planning.
 *
 * Intentionally free of Node-only and Obsidian imports so the same contract
 * runs in CLI adapters, browser/Obsidian plugin UI, and tests.
 */
import Ajv2020 from 'ajv/dist/2020';
import type { ErrorObject, ValidateFunction } from 'ajv';
import schema from '../../../spec/stack.schema.json';
import { getRecipeTemplate } from '../../views/recipe-templates';

export const RESTRICTED = /(_licensed|\bcri\b|cri-profile|iso[-_ ]?27|\biso\b|soc[-_ ]?2|\bpci\b|\bcis\b|cis-controls|\bscf\b)/i;

/** These are the named sources each reader takes, not arbitrary arguments. */
export const READER_INPUTS = {
	'ctid-json': ['bundle'],
	'd3fend-controls': ['catalog', 'table'],
	'd3fend-attack-mitigations': ['table'],
	'olir-workbook': ['workbook'],
} as const;
export type Reader = keyof typeof READER_INPUTS;

export const STACK_STEP_KINDS = [
	'import',
	'derived-mappings',
	'note',
	'set-fields',
	'license',
	'query',
	'start-here',
	'graph',
	'report',
] as const;
export type StackStepKind = typeof STACK_STEP_KINDS[number];

export const START_HERE_PLACEHOLDERS = [
	'{{frameworks}}',
	'{{mappings}}',
	'{{graph-colors}}',
] as const;
export type StartHerePlaceholder = typeof START_HERE_PLACEHOLDERS[number];

export type StackJsonValue =
	| string
	| number
	| boolean
	| null
	| StackJsonValue[]
	| { [key: string]: StackJsonValue };
export type StackFields = Record<string, StackJsonValue>;

type Step<K extends StackStepKind> = { kind: K; id: string };

export type ImportStep = Step<'import'> & {
	label: string;
	source: string;
	recipe?: string;
	sheet?: string;
	headerRow?: number;
	destination?: string;
	role: 'framework' | 'mapping' | 'evidence';
	describe?: string;
	graphKey?: string;
};

export type DerivedStep = Step<'derived-mappings'> & {
	reader: Reader;
	label: string;
	destination: string;
	provider: string;
	from: string;
	to: string;
	release: string;
	inputs: Record<string, string>;
	when?: string;
};

export type NoteStep = Step<'note'> & {
	path: string;
	frontmatter: StackFields;
	body: string;
};

export type SetFieldsStep = Step<'set-fields'> & {
	folder: string;
	files: string[];
	fields: StackFields;
};

export type LicenseStep = Step<'license'> & {
	folder: string;
	publisher: string;
	url: string;
	file: string;
	when?: string;
} & ({ style: 'terms' } | { style: 'wrapped-md'; name: string; shortName: string; license: string });

export type QueryStep = Step<'query'> & {
	path: string;
	template: string;
	params: StackFields;
};

export type StartHereStep = Step<'start-here'> & {
	path: string;
	lines: string[];
};

export type GraphStep = Step<'graph'> & {
	path: string;
};

export type ReportStep = Step<'report'>;

export type StackStep =
	| ImportStep
	| DerivedStep
	| NoteStep
	| SetFieldsStep
	| LicenseStep
	| QueryStep
	| StartHereStep
	| GraphStep
	| ReportStep;

export interface StackFile {
	stack: 'v0';
	id: string;
	label: string;
	description: string;
	public: boolean;
	requires: string[];
	steps: StackStep[];
	guard?: { emptyOrMarker: string };
}

export class StackFileError extends Error {}

export type StackInputRoot = 'sources' | 'repo';

export interface StackInputRoots {
	sourcesDir: string;
	repoRoot: string;
}

export type StackInputUsage =
	| { kind: 'requires' }
	| { kind: 'import-source'; stepId: string; label: string; role: ImportStep['role'] }
	| { kind: 'import-recipe'; stepId: string; label: string }
	| { kind: 'derived-input'; stepId: string; label: string; reader: Reader; inputName: string }
	| { kind: 'license'; stepId: string; folder: string; style: LicenseStep['style']; whenSetId?: string; optional: boolean };

export interface StackInputItem {
	path: string;
	root: StackInputRoot;
	required: boolean;
	usages: StackInputUsage[];
}

export interface StackRecipeRef {
	stepId: string;
	label: string;
	recipe: string;
	kind: 'path' | 'built-in';
	root?: StackInputRoot;
}

export interface StackLicenseInput {
	stepId: string;
	folder: string;
	publisher: string;
	url: string;
	file: string;
	root: StackInputRoot;
	style: LicenseStep['style'];
	whenSetId?: string;
	optional: boolean;
}

export interface StackInputInventory {
	/** Deduplicated file inputs in first-seen order (`requires` first, then steps). */
	all: StackInputItem[];
	required: StackInputItem[];
	optional: StackInputItem[];
	recipes: StackRecipeRef[];
	licenses: StackLicenseInput[];
}

export interface PlannedImportStep {
	kind: 'import';
	index: number;
	id: string;
	step: ImportStep;
	sourceRoot: StackInputRoot;
	recipeKind: 'none' | 'built-in' | 'path';
	recipeRoot?: StackInputRoot;
	displayLabel: string;
	destination: string;
	graphKey?: string;
}

export interface PlannedDerivedStep {
	kind: 'derived-mappings';
	index: number;
	id: string;
	step: DerivedStep;
	inputs: Array<{ name: string; path: string; root: StackInputRoot }>;
	compareAgainstSetId?: string;
}

export interface PlannedNoteStep {
	kind: 'note';
	index: number;
	id: string;
	step: NoteStep;
}

export interface PlannedSetFieldsStep {
	kind: 'set-fields';
	index: number;
	id: string;
	step: SetFieldsStep;
	targetPaths: string[];
}

export interface PlannedLicenseStep {
	kind: 'license';
	index: number;
	id: string;
	step: LicenseStep;
	fileRoot: StackInputRoot;
	optional: boolean;
	whenSetId?: string;
	markdownPath: string;
	textPath: string;
}

export interface PlannedQueryStep {
	kind: 'query';
	index: number;
	id: string;
	step: QueryStep;
	referencedSetIds: string[];
}

export interface PlannedStartHereStep {
	kind: 'start-here';
	index: number;
	id: string;
	step: StartHereStep;
	placeholders: StartHerePlaceholder[];
}

export interface PlannedGraphStep {
	kind: 'graph';
	index: number;
	id: string;
	step: GraphStep;
}

export interface PlannedReportStep {
	kind: 'report';
	index: number;
	id: string;
	step: ReportStep;
}

export type PlannedStackStep =
	| PlannedImportStep
	| PlannedDerivedStep
	| PlannedNoteStep
	| PlannedSetFieldsStep
	| PlannedLicenseStep
	| PlannedQueryStep
	| PlannedStartHereStep
	| PlannedGraphStep
	| PlannedReportStep;

export type PlannedBuildUnit =
	| Exclude<PlannedStackStep, PlannedDerivedStep>
	| { kind: 'derived-mappings-batch'; steps: PlannedDerivedStep[] };

export interface StackBuildPlan {
	stack: StackFile;
	inputs: StackInputInventory;
	steps: PlannedStackStep[];
	units: PlannedBuildUnit[];
	setProducerIds: string[];
	guardMarker?: string;
}

export interface PlanStackBuildOptions {
	hasQueryTemplate?: (templateId: string) => boolean;
}

export interface RenderedLicenseFiles {
	markdown: string;
	text?: string;
	linkOnly: boolean;
}

let validateSchema: ValidateFunction<StackFile> | undefined;

function schemaProblem(error: ErrorObject | undefined): string {
	if (!error) return 'The stack has an unexpected shape. Check it against spec/stack.schema.json.';
	const where = error.instancePath || 'The stack';
	if (error.keyword === 'enum' && where.endsWith('/kind')) {
		return `Unknown step kind at ${where}. Choose one of: ${schema.$defs.step.properties.kind.enum.join(', ')}.`;
	}
	if (error.keyword === 'enum' && where.endsWith('/reader')) {
		return `Unknown mapping reader at ${where}. Choose one of: ${Object.keys(READER_INPUTS).join(', ')}.`;
	}
	if (error.keyword === 'additionalProperties') {
		return `Unexpected field "${String(error.params.additionalProperty)}" at ${where}. Remove it or check the spelling against spec/stack.schema.json.`;
	}
	return `${where} ${error.message ?? 'is invalid'}. Fix it using spec/stack.schema.json.`;
}

export function assertRelativeStackPath(value: string): void {
	if (/[\\:\p{Cc}]/u.test(value) || value.split('/').some((part) => !part || /[. ]$/.test(part))) {
		throw new StackFileError(`Invalid stack path ${JSON.stringify(value)}. Use a relative path with forward slashes, no parent segments, and no trailing dots or spaces.`);
	}
}

export function checkPublicSource(value: string): void {
	if (RESTRICTED.test(value)) {
		throw new StackFileError(`Refusing ${value}: public stacks use public-domain, openly licensed or synthetic content only. Choose a public source or use a private stack.`);
	}
}

export function checkPublicFolder(folder: string): void {
	if (RESTRICTED.test(folder)) {
		throw new StackFileError(`The vault has a folder named "${folder}", which looks like licensed content. Remove its source from the build.`);
	}
}

export function isRecipePath(recipe: string): boolean {
	return /[/\\:]|\.json$/i.test(recipe);
}

/**
 * Exact v0 input-root contract: paths starting with `Frameworks/` resolve from
 * the sources directory (`--sources-dir`); every other input path resolves from
 * the repository root, never silently relative to the stack file's directory.
 */
export function stackInputRoot(inputPath: string): StackInputRoot {
	return inputPath.startsWith('Frameworks/') ? 'sources' : 'repo';
}

export function resolveStackInputPath(inputPath: string, roots: StackInputRoots): string {
	assertRelativeStackPath(inputPath);
	const rawBase = stackInputRoot(inputPath) === 'sources' ? roots.sourcesDir : roots.repoRoot;
	if (!rawBase || rawBase === '.') return inputPath;
	const trimmed = rawBase.replace(/[/\\]+$/, '');
	if (!trimmed) return `/${inputPath}`;
	return `${trimmed}/${inputPath}`;
}

export function parseDerivedWhen(when: string | undefined): string | undefined {
	if (!when) return undefined;
	return when.slice('adds-pairs-over:'.length);
}

export function parseLicenseWhen(when: string | undefined): string | undefined {
	if (!when) return undefined;
	return when.slice('set:'.length);
}

export function isLicenseInputOptional(step: Pick<LicenseStep, 'style' | 'when'>): boolean {
	return step.style === 'terms' || Boolean(step.when);
}

/** Substitute only whole-value references; human-written Markdown is literal. */
export function queryParams(params: StackFields, resolve: (id: string) => string): StackFields {
	const substitute = (value: StackJsonValue): StackJsonValue => {
		if (typeof value === 'string') {
			const ref = /^\{set:([^{}]*)\}$/.exec(value);
			return ref ? resolve(ref[1]) : value;
		}
		if (Array.isArray(value)) return value.map(substitute);
		if (value && typeof value === 'object') return queryParams(value, resolve);
		return value;
	};
	return Object.fromEntries(Object.entries(params).map(([key, value]) => [key, substitute(value)]));
}

export function extractQuerySetReferences(params: StackFields): string[] {
	const ids: string[] = [];
	const seen = new Set<string>();
	queryParams(params, (id) => {
		if (!seen.has(id)) {
			seen.add(id);
			ids.push(id);
		}
		return id;
	});
	return ids;
}

/** Validate the v0 stack format, then references and paths that span fields or steps. */
export function validateStackFile(value: unknown): StackFile {
	validateSchema ??= new Ajv2020().compile<StackFile>(schema);
	if (!validateSchema(value)) throw new StackFileError(schemaProblem(validateSchema.errors?.[0]));
	const earlier = new Map<string, StackStep>();
	const source = (file: string) => {
		assertRelativeStackPath(file);
		if (value.public) checkPublicSource(file);
	};
	const folder = (file: string) => {
		assertRelativeStackPath(file);
		if (value.public) checkPublicFolder(file);
	};
	const output = (file: string) => {
		assertRelativeStackPath(file);
		const slash = file.lastIndexOf('/');
		if (slash !== -1) folder(file.slice(0, slash));
	};
	const requireEarlierSet = (from: string, id: string, mappingOnly = false) => {
		const step = earlier.get(id);
		if (step?.kind !== 'derived-mappings' && !(step?.kind === 'import' && (!mappingOnly || step.role === 'mapping'))) {
			throw new StackFileError(`Step "${from}" references "${id}" but it is not an earlier ${mappingOnly ? 'mapping' : 'import or derived mapping'} step. Correct the id or move the referenced step earlier.`);
		}
		return id;
	};
	value.requires.forEach(source);
	for (const step of value.steps) {
		if (earlier.has(step.id)) throw new StackFileError(`Duplicate step id "${step.id}". Give every step a different id and update any references.`);
		switch (step.kind) {
			case 'import':
				source(step.source);
				if (step.recipe && isRecipePath(step.recipe)) source(step.recipe);
				if (step.destination && step.destination !== '.') folder(step.destination);
				break;
			case 'derived-mappings': {
				folder(step.destination);
				const names: readonly string[] = READER_INPUTS[step.reader];
				const keys = Object.keys(step.inputs);
				if (keys.length !== names.length || keys.some((key) => !names.includes(key))) {
					throw new StackFileError(`Reader "${step.reader}" needs these named inputs: ${names.join(', ')}. Update inputs on step "${step.id}".`);
				}
				Object.values(step.inputs).forEach(source);
				if (step.when) {
					if (step.reader !== 'olir-workbook') throw new StackFileError(`Step "${step.id}" uses adds-pairs-over with the wrong reader. Remove when or use olir-workbook.`);
					requireEarlierSet(step.id, step.when.slice('adds-pairs-over:'.length), true);
				}
				break;
			}
			case 'set-fields':
				folder(step.folder);
				step.files.forEach((file) => output(`${step.folder}/${file}`));
				break;
			case 'license':
				folder(step.folder);
				source(step.file);
				if (step.when) requireEarlierSet(step.id, step.when.slice('set:'.length));
				break;
			case 'query':
				output(step.path);
				queryParams(step.params, (id) => requireEarlierSet(step.id, id));
				break;
			case 'note':
			case 'start-here':
			case 'graph':
				output(step.path);
				break;
		}
		earlier.set(step.id, step);
	}
	if (value.guard) {
		const marker = value.guard.emptyOrMarker;
		if (marker.includes('/') || !value.steps.some((step) => (step.kind === 'note' || step.kind === 'start-here') && step.path === marker)) {
			throw new StackFileError('The replacement marker must be a root note written by this stack. Give guard.emptyOrMarker the path of a note or start-here step, or remove the guard.');
		}
	}
	return value;
}

/** Parse raw JSON text and validate it against the v0 stack contract. */
export function parseStackFile(contents: string, sourceLabel?: string): StackFile {
	let value: unknown;
	try {
		value = JSON.parse(contents);
	} catch {
		const subject = sourceLabel ? `Stack file "${sourceLabel}"` : 'Stack file';
		throw new StackFileError(`${subject} is not valid JSON. Fix its syntax, then try again.`);
	}
	return validateStackFile(value);
}

/** Collect all deduplicated file inputs, recipes, and licenses declared by a stack. */
export function collectStackInputs(stack: StackFile): StackInputInventory {
	const byPath = new Map<string, StackInputItem>();
	const recipes: StackRecipeRef[] = [];
	const licenses: StackLicenseInput[] = [];

	const add = (inputPath: string, required: boolean, usage: StackInputUsage) => {
		const existing = byPath.get(inputPath);
		if (existing) {
			existing.required = existing.required || required;
			existing.usages.push(usage);
			return;
		}
		byPath.set(inputPath, {
			path: inputPath,
			root: stackInputRoot(inputPath),
			required,
			usages: [usage],
		});
	};

	for (const source of stack.requires) {
		add(source, true, { kind: 'requires' });
	}

	for (const step of stack.steps) {
		switch (step.kind) {
			case 'import':
				add(step.source, true, { kind: 'import-source', stepId: step.id, label: step.label, role: step.role });
				if (step.recipe) {
					if (isRecipePath(step.recipe)) {
						const root = stackInputRoot(step.recipe);
						add(step.recipe, true, { kind: 'import-recipe', stepId: step.id, label: step.label });
						recipes.push({ stepId: step.id, label: step.label, recipe: step.recipe, kind: 'path', root });
					} else {
						recipes.push({ stepId: step.id, label: step.label, recipe: step.recipe, kind: 'built-in' });
					}
				}
				break;
			case 'derived-mappings':
				for (const inputName of READER_INPUTS[step.reader]) {
					const file = step.inputs[inputName];
					if (file !== undefined) {
						add(file, true, {
							kind: 'derived-input',
							stepId: step.id,
							label: step.label,
							reader: step.reader,
							inputName,
						});
					}
				}
				break;
			case 'license': {
				const optional = isLicenseInputOptional(step);
				const whenSetId = parseLicenseWhen(step.when);
				const root = stackInputRoot(step.file);
				add(step.file, !optional, {
					kind: 'license',
					stepId: step.id,
					folder: step.folder,
					style: step.style,
					...(whenSetId ? { whenSetId } : {}),
					optional,
				});
				licenses.push({
					stepId: step.id,
					folder: step.folder,
					publisher: step.publisher,
					url: step.url,
					file: step.file,
					root,
					style: step.style,
					...(whenSetId ? { whenSetId } : {}),
					optional,
				});
				break;
			}
		}
	}

	const all = [...byPath.values()];
	return {
		all,
		required: all.filter((item) => item.required),
		optional: all.filter((item) => !item.required),
		recipes,
		licenses,
	};
}

/** Validate a stack file and derive its named-input inventory and ordered build plan. */
export function planStackBuild(stack: StackFile, options: PlanStackBuildOptions = {}): StackBuildPlan {
	const validated = validateStackFile(stack);
	const hasQueryTemplate = options.hasQueryTemplate ?? ((templateId: string) => getRecipeTemplate(templateId) !== null);
	const inputs = collectStackInputs(validated);
	const steps: PlannedStackStep[] = [];
	const units: PlannedBuildUnit[] = [];
	const setProducerIds: string[] = [];

	const pushUnit = (planned: PlannedStackStep) => {
		if (planned.kind === 'derived-mappings') {
			const previous = units[units.length - 1];
			if (previous?.kind === 'derived-mappings-batch') {
				previous.steps.push(planned);
			} else {
				units.push({ kind: 'derived-mappings-batch', steps: [planned] });
			}
			return;
		}
		units.push(planned);
	};

	for (let index = 0; index < validated.steps.length; index++) {
		const step = validated.steps[index];
		let planned: PlannedStackStep;
		switch (step.kind) {
			case 'import': {
				const recipeKind = !step.recipe ? 'none' : isRecipePath(step.recipe) ? 'path' : 'built-in';
				const destination = step.destination && step.destination !== '.' ? step.destination : '';
				planned = {
					kind: 'import',
					index,
					id: step.id,
					step,
					sourceRoot: stackInputRoot(step.source),
					recipeKind,
					...(recipeKind === 'path' && step.recipe ? { recipeRoot: stackInputRoot(step.recipe) } : {}),
					displayLabel: step.role === 'mapping' ? `${step.label} links` : step.label,
					destination,
					...(step.role === 'framework' ? { graphKey: step.graphKey ?? step.id } : {}),
				};
				setProducerIds.push(step.id);
				break;
			}
			case 'derived-mappings': {
				const compareAgainstSetId = parseDerivedWhen(step.when);
				planned = {
					kind: 'derived-mappings',
					index,
					id: step.id,
					step,
					inputs: READER_INPUTS[step.reader].map((name) => ({
						name,
						path: step.inputs[name],
						root: stackInputRoot(step.inputs[name]),
					})),
					...(compareAgainstSetId ? { compareAgainstSetId } : {}),
				};
				setProducerIds.push(step.id);
				break;
			}
			case 'note':
				planned = { kind: 'note', index, id: step.id, step };
				break;
			case 'set-fields':
				planned = {
					kind: 'set-fields',
					index,
					id: step.id,
					step,
					targetPaths: step.files.map((file) => `${step.folder}/${file}`),
				};
				break;
			case 'license': {
				const whenSetId = parseLicenseWhen(step.when);
				planned = {
					kind: 'license',
					index,
					id: step.id,
					step,
					fileRoot: stackInputRoot(step.file),
					optional: isLicenseInputOptional(step),
					...(whenSetId ? { whenSetId } : {}),
					markdownPath: `${step.folder}/LICENSE.md`,
					textPath: `${step.folder}/LICENSE.txt`,
				};
				break;
			}
			case 'query':
				if (!hasQueryTemplate(step.template)) {
					throw new StackFileError(`The shipped query template "${step.template}" is missing. Choose a shipped query template and update step "${step.id}".`);
				}
				planned = {
					kind: 'query',
					index,
					id: step.id,
					step,
					referencedSetIds: extractQuerySetReferences(step.params),
				};
				break;
			case 'start-here': {
				const placeholders = START_HERE_PLACEHOLDERS.filter((placeholder) => step.lines.includes(placeholder));
				planned = { kind: 'start-here', index, id: step.id, step, placeholders };
				break;
			}
			case 'graph':
				planned = { kind: 'graph', index, id: step.id, step };
				break;
			case 'report':
				planned = { kind: 'report', index, id: step.id, step };
				break;
		}
		steps.push(planned);
		pushUnit(planned);
	}

	return {
		stack: validated,
		inputs,
		steps,
		units,
		setProducerIds,
		...(validated.guard ? { guardMarker: validated.guard.emptyOrMarker } : {}),
	};
}

/** Render LICENSE.md (and optional LICENSE.txt) for a license step. */
export function renderLicenseFiles(step: LicenseStep, text?: string): RenderedLicenseFiles {
	if (step.style === 'terms' && text === undefined) {
		return {
			markdown: `${step.publisher}\n\n[Official terms](${step.url})\n`,
			linkOnly: true,
		};
	}
	if (text === undefined) {
		throw new StackFileError(`Missing fixture ${step.file}. Supply the file in the correct checkout, then run the build again.`);
	}
	const trimmed = text.replace(/\n$/, '');
	const markdown = step.style === 'wrapped-md'
		? [
			`# ${step.name} license`,
			'',
			`The ${step.shortName} data in this folder is published by ${step.publisher} under the ${step.license}. The text below is the upstream LICENSE file, unchanged.`,
			'',
			'```text',
			trimmed,
			'```',
			'',
		].join('\n')
		: `# ${step.publisher}\n\n[Official terms](${step.url})\n\n\`\`\`text\n${trimmed}\n\`\`\`\n`;
	return { markdown, text, linkOnly: false };
}

/** Expand whole-line `start-here` placeholders while keeping all other lines literal. */
export function renderStartHereLines(
	lines: readonly string[],
	bullets: Partial<Record<StartHerePlaceholder, readonly string[]>>,
): string {
	return lines
		.flatMap((line) => (Object.prototype.hasOwnProperty.call(bullets, line)
			? (bullets[line as StartHerePlaceholder] ?? [])
			: [line]))
		.join('\n');
}
