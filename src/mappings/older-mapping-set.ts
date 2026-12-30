/**
 * older-mapping-set.ts: the upgrade step for mapping sets made by 0.1.3 to 0.1.6.
 *
 * Those releases recorded which recipe wrote a set (id and effective hash) but
 * kept no copy of it and no digest of the whole document, so nothing could
 * refresh or convert the set. All four used one recipe, frozen in
 * `frozen-mapping-recipes.ts` and checked against the tagged code (fixtures:
 * tests/fixtures/older-mapping-sets). The upgrade adds the digest and saves the
 * recipe copy. It writes nothing else.
 */
import { computeRecipeDocumentDigest, computeRecipeHash } from '../generation/hash';
import { parseNoteText } from '../generation/existing-note';
import { SSSOM_CURIE_PREFIX } from '../generation/crosswalk-identity';
import { scanRegions, wrapManagedBody } from '../generation/managed-body';
import { keepImportSetRecipe, vaultImportSetRecipeFiles } from '../import/import-set-recipes';
import { normalizeRecipe } from '../import/recipe-document';
import type { CrosswalkerImportRecipe } from '../types/generated/recipe';
import type { Upgrade } from '../upgrades/file-upgrades';
import { frozenMappingRecipes } from './frozen-mapping-recipes';
import { changedManagedKey, expectedConvertedNote, noteTableHeader, noteToRowFacts } from './mapping-conversion-recipe';
import { parseMappingTable } from './mapping-table';

type Properties = Record<string, unknown>;

/** The frozen 0.1.3 to 0.1.6 recipe with exactly this id and hash. The hash settles names that contain "-to-". */
export function recordedOlderRecipe(id: string, hash: unknown): CrosswalkerImportRecipe | undefined {
	const names = id.replace(/^sssom-/, '');
	// Every position, overlapping ones too: "acme-to" to "beta" is recorded as "acme-to-to-beta".
	for (let at = names.indexOf('-to-'); at !== -1; at = names.indexOf('-to-', at + 1)) {
		const recipe = frozenMappingRecipes(names.slice(0, at), names.slice(at + 4))[2];
		if (recipe.recipe === id && computeRecipeHash(recipe.target, recipe.source) === hash) return recipe;
	}
	return undefined;
}

/** The facts that say whose file this is and how its mappings are named. Every file of a set agrees on them. */
const ownership = (set: Properties | undefined): string =>
	JSON.stringify([set?.id, set?.scheme, set?.ontology, set?.derivation, set?.parent_set]);

export function olderMappingSet(record: unknown): Upgrade | undefined {
	const { recipe: stamp, import_set: set } = (record ?? {}) as { recipe?: Properties; import_set?: Properties };
	// 0.1.0 and 0.1.1 named mappings after the source framework, and a later
	// refresh kept that. Current code would name the same mappings differently.
	if (typeof stamp?.id !== 'string' || 'recipe_document_digest' in stamp || set?.ontology !== SSSOM_CURIE_PREFIX) return undefined;
	const original = recordedOlderRecipe(stamp.id, stamp.hash);
	if (!original) return undefined;
	const hash = stamp.hash as string;
	const digest = computeRecipeDocumentDigest(normalizeRecipe(original));
	const recipe = { id: stamp.id, hash, recipe_document_digest: digest };
	return {
		what: 'mapping set',
		instead: 'import the mapping file as a new set',
		recipe,
		check(path, text) {
			const table = !path.endsWith('.md');
			const read = (from: string): { properties: Properties; rest: unknown } => {
				if (!table) {
					const { frontmatter, body } = parseNoteText(from);
					return { properties: frontmatter, rest: body };
				}
				const { header: { crosswalker_provenance: _crosswalker, ...header }, ...rest } = parseMappingTable(from);
				return { properties: { _crosswalker }, rest: [header, rest] };
			};
			const before = read(text);
			const { recipe: recorded, import_set: owner } = (before.properties._crosswalker ?? {}) as { recipe?: Properties; import_set?: Properties };
			if (ownership(owner) !== ownership(set) || (owner?.mapping_form === 'table') !== table || (!table && before.properties.kind !== 'crosswalk-edge')) {
				return { problem: 'It no longer belongs to this mapping set, for example after a sync. Wait for Obsidian to finish indexing' };
			}
			const damaged = { problem: 'Its Crosswalker record was rearranged or damaged. Restore the file from a backup' };
			const stamped = !!recorded && 'recipe_document_digest' in recorded;
			if (recorded?.id !== recipe.id || recorded.hash !== hash || (stamped && recorded.recipe_document_digest !== digest)) return damaged;
			try {
				const problem = table ? undefined : noteProblem(original, recipe, before.properties, before.rest as string);
				if (problem) return { problem };
			} catch {
				return { problem: 'A property that Crosswalker wrote is missing or unreadable. Restore the file from a backup' };
			}
			if (stamped) return { text };
			const next = withDigest(text, hash, digest);
			const after = read(next);
			// The proof: read both texts back, and only the digest may differ.
			const added = (after.properties._crosswalker as { recipe?: Properties } | undefined)?.recipe;
			const proved = added?.recipe_document_digest === digest && delete added.recipe_document_digest
				&& JSON.stringify(after) === JSON.stringify(before);
			return proved ? { text: next } : damaged;
		},
		async prepare(app) {
			const files = vaultImportSetRecipeFiles(app);
			const kept = files && await keepImportSetRecipe(files, String(set.id), original, digest);
			if (!kept?.ok || kept.outcome === 'skipped') {
				throw new Error('Crosswalker could not save the settings this older mapping set needs, so its files were not changed. Check that the vault folder is writable, then try again.');
			}
		},
	};
}

/** What the frozen recipe would write differently today, from the note's own facts, and how to put it right. */
function noteProblem(original: CrosswalkerImportRecipe, provenanceRecipe: Upgrade['recipe'], fm: Properties, body: string): string | undefined {
	// Spaces around the recorded id do not matter to the identity index either.
	if (typeof fm.curie === 'string') fm = { ...fm, curie: fm.curie.trim() };
	const header = noteTableHeader(fm);
	const expected = expectedConvertedNote({ original }, header, noteToRowFacts(fm, header));
	const key = fm.curie !== expected.frontmatter.curie ? 'curie' : changedManagedKey(fm, expected.address.frontmatter);
	if (key) return `Change its ${key} property back to ${JSON.stringify(expected.frontmatter[key])}`;
	const text = body.replace(/\r\n/g, '\n');
	const scan = scanRegions(text);
	const span = scan.ok ? scan.spans.find((region) => region.name === 'body') : undefined;
	if (!span || text.slice(span.outerStart, span.outerEnd) !== wrapManagedBody(expected.body).trimEnd()) {
		return 'The text between its two "crosswalker:body" comment lines was edited. Move your own text below the second line and restore the original text between them';
	}
	return undefined;
}

/** Add the digest right after the recorded hash, in a properties block or in quoted JSON, leaving every other byte alone. */
function withDigest(text: string, hash: string, digest: string): string {
	const eol = text.includes('\r\n') ? '\r\n' : '\n';
	const line = new RegExp(`^([ \\t]+)hash: [^\\r\\n]*${hash}[^\\r\\n]*`, 'm');
	if (line.test(text)) return text.replace(line, `$&${eol}$1recipe_document_digest: ${digest}`);
	return text.replace(new RegExp(`(\\\\?")hash\\1:\\s*\\1${hash}\\1`), `$&,$1recipe_document_digest$1:$1${digest}$1`);
}
