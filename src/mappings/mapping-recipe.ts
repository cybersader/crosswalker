/** Read-only mapping revision preflight. Callers must finish this before any writes.
 * Shared by stamped standalone refresh and mapping form conversion.
 */
import type { App } from 'obsidian';
import type { CrosswalkerImportRecipe } from '../types/generated/recipe';
import { computeRecipeDocumentDigest, computeRecipeHash } from '../generation/hash';
import { countUnindexedMarkdownFiles, type MappingForm } from '../generation/import-set';
import { readNoteFrontmatterState } from '../export/vault-reader';
import { normalizeRecipe, diagnoseCanonicalRecipe } from '../import/recipe-document';
import { importSetRecipePath, readImportSetRecipe, vaultImportSetRecipeFiles } from '../import/import-set-recipes';
import { validateRecipe } from '../validation/validator';
import { formToReadFor, importSetIdOf, readConversionReadState } from './conversion-marker';
import { readMappingTables } from './mapping-table-reader';
import { frozenMappingRecipes } from './frozen-mapping-recipes';
import { recordedOlderRecipe } from './older-mapping-set';
import { findUpgrade, type Upgrade } from '../upgrades/file-upgrades';
import { curiePrefix } from '../import/sssom-parser';

export interface MappingRecipeRequest {
 setId: string;
 operation: 'refresh-notes' | 'refresh-table' | 'notes-to-table' | 'table-to-notes' | 'resume';
 /** Child discovery remains the caller's existing parent/producer lookup. */
 expectedParentSet?: string;
 expectedRecipeId?: string;
}
export interface SelectedMappingRecipe {
 original: CrosswalkerImportRecipe;
 provenanceRecipe: { id: string; hash: string; recipe_document_digest: string };
 form: MappingForm;
 paths: string[];
 /** The framework prefixes the set's mappings connect, each pair in one order. */
 pairs: ReadonlySet<string>;
 /**
  * Set when a file still holds an older record. `paths` is every file to check,
  * upgraded ones included: an earlier run may have stopped part way, and a person
  * may have edited a file since. Plan and write the upgrade before anything else.
  */
 upgrade?: { step: Upgrade; paths: string[] };
}
/** Explicit boundary: persisted snake_case is never structurally passed to the engine. */
export function mappingRecipeForGeneration(selected: SelectedMappingRecipe): NonNullable<import('../generation/generation-engine').RecipeImportOptions['provenanceRecipe']> {
 return {
  id: selected.provenanceRecipe.id,
  hash: selected.provenanceRecipe.hash,
  recipeDocumentDigest: selected.provenanceRecipe.recipe_document_digest,
 };
}
/** Said once, by the run that did it, in the results of a refresh or a conversion. */
export const MAPPING_SET_UPGRADED = 'This mapping set was made by an older version of Crosswalker, so it was upgraded first. The upgrade did not change its reviews, notes or links.';
const pairKey = (a: string, b: string) => [a, b].sort().join('\n');
/** Whose identifier this is: the prefix of a compact one, or the host and path of a web address up to its last separator. */
const namespaceOf = (id: unknown) => /^https?:\/\/(.*[/#](?=[^/#])|.*)/.exec(String(id))?.[1] ?? curiePrefix(String(id)) ?? '';
const pairOf = (row: { subject_id?: unknown; object_id?: unknown }) => pairKey(namespaceOf(row.subject_id), namespaceOf(row.object_id));
/**
 * Why a mapping file does not belong to the chosen set, or undefined. A file may
 * list the pair the other way round, hold further pairs, or name its frameworks
 * differently, so it is refused only when neither the names nor any mapping match.
 * A web address scheme, which is recorded as the name when a file declares none,
 * says nothing about whose identifiers these are.
 */
export function wrongPairRefusal(selected: SelectedMappingRecipe, source: string, target: string, rows: ReadonlyArray<Record<string, unknown>>): string | undefined {
 const { source_framework: from, target_framework: to } = selected.original.target.also_emit?.frontmatter?.managed ?? {};
 if (typeof from !== 'string' || typeof to !== 'string' || rows.some(row => selected.pairs.has(pairOf(row)))
  || (pairKey(from, to) === pairKey(source, target) && ![from, to].some(name => /^https?$/.test(name)))) return undefined;
 return `This file maps ${source} to ${target}, but the mapping set you chose maps ${from} to ${to}. Nothing was changed. Choose the set this file belongs to, or import the file as a new set.`;
}
const DIGEST = /^sha256-[a-f0-9]{64}$/;
function object(value: unknown): Record<string, unknown> | undefined {
 return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function refuse(cause: string): never {
 throw new Error(`Mapping recipe cannot be verified: ${cause}. The set and its saved recipes remain unchanged. Restore the exact original from backup, or import into a new set.`);
}
/** An older set no step recognises. It has no recipe that could be verified, so say what it is and what works. */
function refuseOlder(): never {
 throw new Error('This mapping set was made by an older version of Crosswalker that did not save enough information to refresh or convert it safely. Nothing was changed, and you can still open and read the set. To continue with this mapping file, import it as a new set. Reviews are not copied to the new set.');
}
/** Validate before normalization, then hash the same normalized complete document. */
export function normalizedMappingRecipe(recipe: unknown): CrosswalkerImportRecipe {
 if (!validateRecipe(recipe).valid) refuse('the original recipe is invalid');
 const normalized = normalizeRecipe(recipe as CrosswalkerImportRecipe);
 if (!validateRecipe(normalized).valid || diagnoseCanonicalRecipe(normalized).some(d => d.severity === 'blocking')) refuse('the original recipe has unsupported canonical semantics');
 return normalized;
}

export async function selectMappingRecipe(app: App, request: MappingRecipeRequest): Promise<SelectedMappingRecipe> {
 if (!/^iset-[a-z0-9]{6}$/.test(request.setId)) refuse('the import set identity is invalid');
 if (typeof app.vault.getFiles !== 'function' || typeof app.vault.getMarkdownFiles !== 'function'
  || typeof app.metadataCache?.getFileCache !== 'function') refuse('the complete vault listing is unavailable');
 // Do not wait or reinterpret a cold cache as an empty vault. The caller can retry.
 if (countUnindexedMarkdownFiles(app) > 0) refuse('vault indexing is incomplete; wait for indexing and try again');
 const state = await readConversionReadState(app);
 if (state.unusable.some(m => !m.setIds.length || m.setIds.includes(request.setId))) refuse('a conversion marker is unreadable; recover that conversion first');
 const markers = state.markers.filter(m => m.import_set === request.setId);
 if (markers.length > 1) refuse('conflicting conversion markers exist');
 const marker = markers[0];
 if (marker && request.operation !== 'resume') refuse('an active conversion must finish before refresh or another conversion');
 if (!marker && request.operation === 'resume') refuse('no conversion marker establishes the authoritative form');
 const form: MappingForm = marker ? formToReadFor(marker)
  : request.operation === 'refresh-table' || request.operation === 'table-to-notes' ? 'table' : 'notes';
 const votes: Array<{ path: string; provenance: unknown }> = [];
 const notes: Array<{ path: string; provenance: unknown; pair: string }> = [];
 const pairs = new Set<string>();
 for (const file of app.vault.getMarkdownFiles()) {
  const read = await readNoteFrontmatterState(app, file);
  if (read.state === 'unreadable') refuse('note metadata is unreadable; restore readable properties before retrying');
  if (read.state !== 'ok') continue;
  const fm = read.frontmatter;
  if (fm.kind === 'crosswalk-edge' && importSetIdOf(fm._crosswalker) === request.setId) notes.push({ path: file.path, provenance: fm._crosswalker, pair: pairOf(fm) });
 }
 const tables = await readMappingTables(app);
 if (tables.some(t => !t.readable || t.provenance !== 'valid')) refuse('a mapping table has unreadable ownership or provenance');
 const owned = tables.filter(t => importSetIdOf(t.header.crosswalker_provenance) === request.setId);
 if (!marker && (form === 'notes' ? owned.length > 0 : notes.length > 0)) refuse('both mapping forms exist without conversion authority');
 if (form === 'notes') { votes.push(...notes); for (const note of notes) pairs.add(note.pair); }
 else {
  if (owned.length !== 1) refuse('the table form requires exactly one owned table header');
  if (owned[0].errors.length || owned[0].rowErrors.length) refuse('the owned table is incomplete or has unreadable rows');
  votes.push({ path: owned[0].path, provenance: owned[0].header.crosswalker_provenance });
  for (const row of owned[0].rows) pairs.add(pairOf(row));
 }
 if (!votes.length) refuse('there are no authoritative mapping assertions');
 if (marker && (form === 'notes' ? votes.length : owned[0].rows.length) !== marker.source_count) refuse('the authoritative conversion population is incomplete');
 if (marker?.phase === 'retiring' && form === 'table' && owned[0].path !== marker.target_path) refuse('the verified target table does not match the conversion marker');
 if (marker?.phase === 'retiring' && form === 'notes' && votes.some(v => marker.target_path && !v.path.startsWith(`${marker.target_path.replace(/\/$/, '')}/`))) refuse('the verified target notes do not match the conversion marker path');
 let step: Upgrade | undefined;
 let seen: string | undefined;
 const others: string[] = [];
 const stamps = votes.map(vote => {
  const block = object(vote.provenance);
  const stamp = object(block?.recipe);
  if (request.expectedParentSet && object(block?.import_set)?.parent_set !== request.expectedParentSet) refuse('the child set has conflicting parent ownership');
  if (!stamp || typeof stamp.id !== 'string' || !stamp.id.trim() || typeof stamp.hash !== 'string' || !DIGEST.test(stamp.hash)) refuse('the recorded recipe identity or effective hash is corrupt');
  if (request.expectedRecipeId && stamp.id !== request.expectedRecipeId) refuse('the recorded child producer identity does not agree');
  if (!Object.prototype.hasOwnProperty.call(stamp, 'recipe_document_digest')) {
   // Each file on its own: a run that stopped part way left both kinds.
   // Files of one set normally agree, so the step is looked up again only when they differ.
   const key = JSON.stringify([stamp, block?.import_set]);
   if (key !== seen) step = findUpgrade(block) ?? refuseOlder();
   seen = key;
   return step!.recipe;
  }
  if (typeof stamp.recipe_document_digest !== 'string' || !DIGEST.test(stamp.recipe_document_digest)) refuse('the complete-document stamp is corrupt');
  return { id: stamp.id, hash: stamp.hash, recipe_document_digest: stamp.recipe_document_digest };
 });
 const first = stamps[0];
 if (stamps.some(s => s.id !== first.id || s.hash !== first.hash || s.recipe_document_digest !== first.recipe_document_digest)) refuse('conflicting recipe revisions are recorded across owned assertions');
 // An interrupted conversion also needs the other form's files in step.
 if (marker) for (const other of [...notes, ...owned.map(t => ({ path: t.path, provenance: t.header.crosswalker_provenance }))]) {
  const found = votes.some(v => v.path === other.path) ? undefined : findUpgrade(other.provenance);
  if (found?.recipe.recipe_document_digest === first.recipe_document_digest) { step = found; others.push(other.path); }
 }
 // The set's own copy, or the frozen recipe the upgrade is about to save as that copy.
 const retained = step ? recordedOlderRecipe(first.id, first.hash) : await retainedRecipe(app, request.setId, first.recipe_document_digest);
 const original = normalizedMappingRecipe(retained);
 if (original.recipe !== first.id) refuse('the retained original recipe identity does not agree');
 const effective = computeRecipeHash(original.target, original.source);
 if (effective !== first.hash) {
  const { source_framework: source, target_framework: target } = original.target.also_emit?.frontmatter?.managed ?? {};
  const frozen = typeof source === 'string' && typeof target === 'string' && frozenMappingRecipes(source, target).some(candidate =>
   candidate.recipe === first.id && computeRecipeHash(candidate.target, candidate.source) === first.hash
   && computeRecipeDocumentDigest(normalizeRecipe(candidate)) === first.recipe_document_digest);
  if (!frozen) refuse('the original effective hash does not agree with the recorded producer');
 }
 return {
  original, provenanceRecipe: { ...first }, form, paths: votes.map(v => v.path).sort(), pairs,
  ...(step ? { upgrade: { step, paths: [...votes.map(v => v.path).sort(), ...others] } } : {}),
 };
}
async function retainedRecipe(app: App, setId: string, digest: string): Promise<CrosswalkerImportRecipe> {
 const files = vaultImportSetRecipeFiles(app);
 const path = importSetRecipePath(setId, digest)!;
 if (!files) refuse('the original recipe storage is unavailable');
 let exists: boolean;
 try { exists = await files.exists(path); } catch { refuse('the original recipe storage cannot be read'); }
 if (!exists) refuse('the exact retained original is missing');
 return await readImportSetRecipe(files, setId, digest) ?? refuse('the exact retained original is unreadable, invalid or has a different document digest');
}
/** Whether a file's own record names exactly the selected recipe. */
export function sameRecipeStamp(provenance: unknown, selected: SelectedMappingRecipe): boolean {
 const recipe = provenance && typeof provenance === 'object' ? (provenance as Record<string, unknown>).recipe : undefined;
 if (!recipe || typeof recipe !== 'object') return false;
 const stamp = recipe as Record<string, unknown>;
 return stamp.id === selected.provenanceRecipe.id && stamp.hash === selected.provenanceRecipe.hash && stamp.recipe_document_digest === selected.provenanceRecipe.recipe_document_digest;
}
