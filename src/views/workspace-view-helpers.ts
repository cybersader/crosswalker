/**
 * workspace-view-helpers.ts — pure logic for the Crosswalker workspace view.
 *
 * Kept Obsidian-free so installed-framework discovery can be tested without
 * mocking the plugin API. The caller adapts vault files into `MinimalVaultNode`
 * values and includes the identity facts read from each note's frontmatter.
 */

import { RECIPE_REGISTRY } from '../import/recipe-registry';

export interface MinimalVaultNode {
	path: string;
	name: string;
	/** Present (possibly empty) for folders; absent for files. */
	children?: MinimalVaultNode[];
	/** `_crosswalker.producer.kind`, when this is a Markdown note. */
	producerKind?: string;
	/** Top-level `kind`, which marks relationship notes (junction, edge, mapping set). */
	noteKind?: string;
	/** Canonical ontology identity derived from the note's CURIE prefix. */
	ontologyId?: string;
	/** `_crosswalker.recipe.id`, used only to choose the best display label/action. */
	recipeId?: string;
	importSetId?: string;
	/** True for a control that is no longer in its source. */
	removed?: boolean;
	/** Number of frontmatter wikilinks in this note. */
	linkCount?: number;
	/** The note's full `curie`, used only for example ids in the copied summary. */
	curie?: string;
	/** True when the note names a parent (`parent_curie` or `parent`). */
	hasParent?: boolean;
	/** Top-level frontmatter keys, for the copied schema summary. */
	propertyKeys?: readonly string[];
}

export interface InstalledOntologySummary {
	/** Canonical identity shared by every note in this group. */
	id: string;
	/** User-facing label, when a bundled recipe recognizes the identity. */
	name: string;
	noteCount: number;
	/** Distinct owners, including when a framework combines several imports. */
	importSetIds?: string[];
	/** Of those notes, controls that are no longer in the source. Absent when there are none. */
	removedCount?: number;
	linkCount: number;
	/** One exact bundled recipe id, when the generated notes name one. */
	recipeId?: string;
	/** Notes that name a parent, so the framework has hierarchy to show. */
	notesWithParent?: number;
	/** Relationship notes (crosswalks) with this framework on either side. */
	crosswalkCount?: number;
	/** Top-level frontmatter keys and how many notes use each, most used first. */
	propertyKeys?: { key: string; count: number }[];
	/** Deepest folder that holds every note of this framework ('' for the vault root). */
	folder?: string;
	/** A few example ids, in vault order. */
	sampleIds?: string[];
}

/**
 * Tier 1 notes that describe a relationship or a mapping set, not a concept
 * of a framework. They carry a CURIE too, so they are excluded by kind.
 */
export const RELATIONSHIP_NOTE_KINDS: ReadonlySet<string> = new Set(['junction-note', 'crosswalk-edge', 'mapping-set']);

type RecipeIdentity = { id: string; label: string; ontology: string };

/**
 * Derive installed frameworks from note identity, never from folder shape.
 *
 * Every concept note stamped with a Crosswalker producer contributes to the
 * group named by its ontology id (the prefix before `:` in `curie`, populated
 * by the adapter). Any producer counts, not only the plugin: a valid Tier 1
 * producer is first-class (commitment 1), and the import wizard's set
 * discovery already counts every stamped set, so the two surfaces agree.
 * Therefore a flat import whose notes live directly under the output root and
 * a hierarchical import spread across nested folders produce the same summary.
 * Unstamped hand-authored notes, relationship notes, and notes without a
 * usable identity do not register. Underscore-prefixed subtrees remain excluded because they
 * are Crosswalker/internal or protected-corpus storage, not user imports.
 */
export function deriveInstalledOntologies(
	outputRoot: MinimalVaultNode | null | undefined,
	registry: RecipeIdentity[] = RECIPE_REGISTRY,
): InstalledOntologySummary[] {
	if (!outputRoot) return [];
	const notes: MinimalVaultNode[] = [];
	const visit = (node: MinimalVaultNode, isRoot = false): void => {
		if (node.children) {
			if (!isRoot && node.name.startsWith('_')) return;
			for (const child of node.children) visit(child);
			return;
		}
		notes.push(node);
	};
	visit(outputRoot, true);
	return summarizeOntologyNotes(notes, registry);
}

/**
 * The same derivation over a flat list of notes from anywhere in the vault.
 * Whole-vault discovery (status bar, workspace view, graph colors) uses this so
 * the count never depends on the output folder setting: a vault built by the
 * command line or the demo builder puts frameworks wherever its recipe said.
 * Notes inside any underscore-prefixed folder are skipped, matching the
 * subtree rule above.
 */
export function deriveInstalledOntologiesFromNotes(
	notes: readonly MinimalVaultNode[],
	registry: RecipeIdentity[] = RECIPE_REGISTRY,
): InstalledOntologySummary[] {
	return summarizeOntologyNotes(notes.filter((n) => !inUnderscoreFolder(n.path)), registry);
}

export function inUnderscoreFolder(path: string): boolean {
	const segments = path.split('/');
	segments.pop();
	return segments.some((s) => s.startsWith('_'));
}

/**
 * Return the trimmed ontology id this note contributes to, or null when the
 * note does not count toward any installed framework (non-Markdown, inside an
 * underscore-prefixed folder, missing a producer stamp, a relationship note,
 * or missing a CURIE prefix).
 *
 * Shared by whole-vault discovery and incremental status-bar tracking so both
 * surfaces apply the exact same eligibility rules (including removed controls
 * and generated group notes).
 */
export function countedOntologyIdForNote(
	node: Pick<MinimalVaultNode, 'path' | 'name' | 'producerKind' | 'noteKind' | 'ontologyId'>,
	options: { checkUnderscoreFolder?: boolean } = {},
): string | null {
	if (options.checkUnderscoreFolder !== false && inUnderscoreFolder(node.path)) return null;
	if (!node.name.toLowerCase().endsWith('.md')) return null;
	if (!node.producerKind?.trim()) return null;
	if (node.noteKind && RELATIONSHIP_NOTE_KINDS.has(node.noteKind)) return null;
	const id = node.ontologyId?.trim();
	return id || null;
}

function summarizeOntologyNotes(
	notes: readonly MinimalVaultNode[],
	registry: RecipeIdentity[],
): InstalledOntologySummary[] {
	interface MutableSummary {
		id: string;
		noteCount: number;
		removedCount: number;
		linkCount: number;
		recipeIds: Set<string>;
		importSetIds: Set<string>;
		notesWithParent: number;
		keys: Map<string, number>;
		folder: string | null;
		sampleIds: string[];
	}
	const groups = new Map<string, MutableSummary>();

	for (const node of notes) {
		const id = countedOntologyIdForNote(node, { checkUnderscoreFolder: false });
		if (!id) continue;

		let group = groups.get(id);
		if (!group) {
			group = {
				id, noteCount: 0, removedCount: 0, linkCount: 0, recipeIds: new Set<string>(), importSetIds: new Set<string>(),
				notesWithParent: 0, keys: new Map<string, number>(), folder: null, sampleIds: [],
			};
			groups.set(id, group);
		}
		group.noteCount += 1;
		if (node.removed) group.removedCount += 1;
		group.linkCount += node.linkCount ?? 0;
		if (node.recipeId) group.recipeIds.add(node.recipeId);
		if (node.importSetId) group.importSetIds.add(node.importSetId);
		if (node.hasParent) group.notesWithParent += 1;
		for (const key of node.propertyKeys ?? []) group.keys.set(key, (group.keys.get(key) ?? 0) + 1);
		const folder = node.path.includes('/') ? node.path.slice(0, node.path.lastIndexOf('/')) : '';
		group.folder = group.folder === null ? folder : commonFolder(group.folder, folder);
		if (node.curie && group.sampleIds.length < SAMPLE_ID_COUNT) group.sampleIds.push(node.curie);
	}

	return Array.from(groups.values())
		.map((group): InstalledOntologySummary => {
			const recipeId = Array.from(group.recipeIds).sort()[0];
			const recipe = (recipeId ? registry.find((entry) => entry.id === recipeId) : undefined)
				?? registry.find((entry) => entry.ontology === group.id);
			return {
				id: group.id,
				name: recipe?.label ?? group.id,
				noteCount: group.noteCount,
				...(group.importSetIds.size ? { importSetIds: [...group.importSetIds] } : {}),
				...(group.removedCount > 0 ? { removedCount: group.removedCount } : {}),
				linkCount: group.linkCount,
				...(recipeId ? { recipeId } : {}),
				notesWithParent: group.notesWithParent,
				propertyKeys: Array.from(group.keys, ([key, count]) => ({ key, count }))
					.sort((a, b) => b.count - a.count || a.key.localeCompare(b.key)),
				folder: group.folder ?? '',
				sampleIds: group.sampleIds,
			};
		})
		.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

const SAMPLE_ID_COUNT = 3;

function commonFolder(a: string, b: string): string {
	const as = a ? a.split('/') : [];
	const bs = b ? b.split('/') : [];
	let i = 0;
	while (i < as.length && i < bs.length && as[i] === bs[i]) i += 1;
	return as.slice(0, i).join('/');
}

/**
 * Surface-level description of one framework for the clipboard: counts, where
 * it lives, which properties its notes carry, and a few ids. Plain text so it
 * pastes cleanly into a chat, an issue or a note. No note content is included.
 */
export function frameworkSummaryText(summary: InstalledOntologySummary): string {
	const n = (value: number | undefined): string => (value ?? 0).toLocaleString('en-US');
	const lines = [
		`Framework: ${summary.name === summary.id ? summary.id : `${summary.name} (id prefix: ${summary.id})`}`,
	];
	if (summary.recipeId) lines.push(`Recipe: ${summary.recipeId}`);
	lines.push(`Folder: ${summary.folder ? summary.folder : '(vault root)'}`);
	lines.push(`Notes: ${n(summary.noteCount)}`);
	if (summary.removedCount) lines.push(`Controls no longer in the source: ${n(summary.removedCount)}`);
	lines.push(`Notes with a parent: ${n(summary.notesWithParent)}`);
	lines.push(`Links in note properties: ${n(summary.linkCount)}`);
	lines.push(`Crosswalks to or from this framework: ${n(summary.crosswalkCount)}`);
	if (summary.propertyKeys?.length) {
		lines.push('Properties (notes using each):');
		for (const { key, count } of summary.propertyKeys) lines.push(`- ${key}: ${n(count)}`);
	}
	if (summary.sampleIds?.length) lines.push(`Example ids: ${summary.sampleIds.join(', ')}`);
	return lines.join('\n') + '\n';
}

/**
 * Every listed framework in one paste: totals first, then each framework's
 * block from frameworkSummaryText, separated by a blank line.
 */
export function frameworksSummaryText(summaries: readonly InstalledOntologySummary[]): string {
	const sum = (pick: (s: InstalledOntologySummary) => number | undefined): string =>
		summaries.reduce((total, s) => total + (pick(s) ?? 0), 0).toLocaleString('en-US');
	const flat = summaries.filter((s) => !s.notesWithParent && !s.linkCount).length;
	const head = [
		`Installed frameworks: ${summaries.length.toLocaleString('en-US')}`,
		`Notes: ${sum((s) => s.noteCount)}`,
		`Notes with a parent: ${sum((s) => s.notesWithParent)}`,
		`Links in note properties: ${sum((s) => s.linkCount)}`,
		`Crosswalk sides (a crosswalk between two listed frameworks counts once for each): ${sum((s) => s.crosswalkCount)}`,
		`Frameworks with no parents and no links: ${flat.toLocaleString('en-US')}`,
	].join('\n');
	return [head + '\n', ...summaries.map(frameworkSummaryText)].join('\n');
}

/** Identity facts a note's frontmatter carries. Path never participates. */
export interface NoteIdentityFacts {
	importSetId?: string;
	producerKind?: string;
	noteKind?: string;
	ontologyId?: string;
	recipeId?: string;
}

function curiePrefix(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined;
	const colon = value.indexOf(':');
	return colon > 0 ? value.slice(0, colon) : undefined;
}

/**
 * Read identity from parsed frontmatter: the producer (`_crosswalker.producer.kind`),
 * the note kind (`kind`), the owning framework (the prefix of `curie`, else of
 * `_crosswalker.source_ref.curie`), and the recipe (`_crosswalker.recipe.id`).
 */
export function identityFactsFromFrontmatter(frontmatter: unknown): NoteIdentityFacts {
	if (!frontmatter || typeof frontmatter !== 'object') return {};
	const fm = frontmatter as {
		curie?: unknown;
		kind?: unknown;
		_crosswalker?: {
			producer?: { kind?: unknown };
			import_set?: { id?: unknown };
			source_ref?: { curie?: unknown };
			recipe?: { id?: unknown };
		};
	};
	const producerKind = fm._crosswalker?.producer?.kind;
	const recipeId = fm._crosswalker?.recipe?.id;
	const importSetId = fm._crosswalker?.import_set?.id;
	const ontologyId = curiePrefix(fm.curie) ?? curiePrefix(fm._crosswalker?.source_ref?.curie);
	return {
		...(typeof importSetId === 'string' ? { importSetId } : {}),
		...(typeof producerKind === 'string' ? { producerKind } : {}),
		...(typeof fm.kind === 'string' ? { noteKind: fm.kind } : {}),
		...(ontologyId ? { ontologyId } : {}),
		...(typeof recipeId === 'string' ? { recipeId } : {}),
	};
}

/** Exact recipe match from canonical identity/provenance, with no path heuristic. */
export function findRecipeForOntologyIdentity(
	ontologyId: string,
	recipeId?: string,
	registry: RecipeIdentity[] = RECIPE_REGISTRY,
): OntologyRecipeMatch | null {
	const match = (recipeId ? registry.find((entry) => entry.id === recipeId) : undefined)
		?? registry.find((entry) => entry.ontology === ontologyId);
	return match ? { id: match.id, label: match.label } : null;
}

/** A recipe recognized as a likely match for an already-installed ontology folder. */
export interface OntologyRecipeMatch {
	id: string;
	label: string;
}

const NORMALIZE = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Legacy best-effort match from a display/folder name to a bundled recipe.
 * New installed-framework discovery uses `findRecipeForOntologyIdentity`;
 * this helper remains for callers that only possess an old folder label.
 */
export function findRecipeForOntologyName(
	folderName: string,
	registry: RecipeIdentity[] = RECIPE_REGISTRY,
): OntologyRecipeMatch | null {
	const target = NORMALIZE(folderName);
	if (!target) return null;

	let best: (OntologyRecipeMatch & { specificity: number }) | null = null;
	for (const entry of registry) {
		const labelCore = entry.label.split('(')[0];
		const candidates = [NORMALIZE(entry.ontology), NORMALIZE(labelCore)];
		for (const candidate of candidates) {
			if (!candidate) continue;
			if (target.includes(candidate) || candidate.includes(target)) {
				if (!best || candidate.length > best.specificity) {
					best = { id: entry.id, label: entry.label, specificity: candidate.length };
				}
			}
		}
	}
	return best ? { id: best.id, label: best.label } : null;
}
