/**
 * settings-carry.ts: keep list settings this build only partly understands.
 *
 * `loadSettings` rebuilds `stacks`, `stackRuns` and `recipeRuns` from the
 * fields this build knows and drops whole entries it cannot read (an unknown
 * preset, a newer run shape). That keeps runtime safe, but writing the rebuilt
 * lists back would delete what a newer build (or another device on one) wrote
 * the moment an older build saves. Startup saves on any version change, so a
 * rollback alone was enough.
 *
 * The carry is the private half of that split:
 * - entries this build cannot read are held verbatim and never reach runtime;
 * - entries it can read keep their original form, including unknown and
 *   nested fields, for as long as runtime leaves them unchanged.
 *
 * On save the lists are rebuilt from runtime (the authority for every entry
 * this build understands) plus the held entries. A held entry is dropped only
 * when runtime has since written or removed the record with the same key, so
 * a deliberate delete or a newer run of the same record wins and nothing is
 * duplicated or brought back.
 *
 * Pure. No vault or Obsidian access.
 */

import { normalizeStackDefinition, normalizeStackRun, type StackDefinition, type StackRunRecord } from '../import/stack/stack-persistence';
import { normalizeRecipeRun, type RecipeRunRecord } from '../import/recipe-runs';

/** What one list setting carries past this build's normalizer. */
export interface CarriedList {
	/** The stored value was not a list (a shape this build cannot read). Kept while runtime stays empty. */
	whole?: { value: unknown };
	/** Readable entries by key: the stored form and the canonical form runtime received. */
	originals: Map<string, { raw: unknown; canonical: string }>;
	/** Entries this build cannot read, verbatim, with their record key when one is readable. */
	setAside: Array<{ raw: unknown; key: string | null }>;
}

export interface SettingsCarry {
	stacks: CarriedList;
	stackRuns: CarriedList;
	recipeRuns: CarriedList;
}

interface CarriedLists {
	stacks: StackDefinition[];
	stackRuns: StackRunRecord[];
	recipeRuns: RecipeRunRecord[];
}

const emptyList = (): CarriedList => ({ originals: new Map(), setAside: [] });

export function emptySettingsCarry(): SettingsCarry {
	return { stacks: emptyList(), stackRuns: emptyList(), recipeRuns: emptyList() };
}

const object = (value: unknown): value is Record<string, unknown> =>
	value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/** Record identity, matching each list's own dedupe key. Null when unreadable. */
export const stackKey = (value: unknown): string | null => object(value) && text(value.id) ? value.id : null;
export const stackRunKey = (value: unknown): string | null => object(value) && text(value.stackId) ? value.stackId : null;
export const recipeRunKey = (value: unknown): string | null =>
	object(value) && text(value.recipeId) && text(value.importSetId) ? `${value.recipeId}\u0000${value.importSetId}` : null;

/** Key-order independent JSON for equality only. Null when the value is not plain JSON. */
function canonical(value: unknown): string | null {
	try {
		return JSON.stringify(value, (_key, item: unknown) => object(item)
			? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]))
			: item) ?? null;
	} catch {
		return null;
	}
}

function carryList<T>(raw: unknown, accepted: readonly T[], normalize: (value: unknown) => T | null,
	key: (value: unknown) => string | null): CarriedList {
	const carried = emptyList();
	if (raw === undefined) return carried;
	if (!Array.isArray(raw)) {
		carried.whole = { value: raw };
		return carried;
	}
	const received = new Map<string, string | null>();
	for (const entry of accepted) {
		const entryKey = key(entry);
		if (entryKey !== null) received.set(entryKey, canonical(entry));
	}
	for (const item of raw) {
		let normalized: T | null;
		try { normalized = normalize(item); }
		catch { normalized = null; }
		if (!normalized) {
			carried.setAside.push({ raw: item, key: key(item) });
			continue;
		}
		const itemKey = key(normalized);
		const form = canonical(normalized);
		// A readable duplicate or an entry past a cap was dropped by the
		// normalizer on purpose and is not carried.
		if (itemKey === null || form === null || received.get(itemKey) !== form || carried.originals.has(itemKey)) continue;
		carried.originals.set(itemKey, { raw: item, canonical: form });
	}
	return carried;
}

/**
 * Split what was stored into what runtime received (`lists`, already
 * normalized by the caller) and what only the next save needs.
 */
export function carrySettings(loaded: unknown, lists: CarriedLists): SettingsCarry {
	const stored = object(loaded) ? loaded : {};
	return {
		stacks: carryList(stored.stacks, lists.stacks, normalizeStackDefinition, stackKey),
		stackRuns: carryList(stored.stackRuns, lists.stackRuns,
			(value) => normalizeStackRun(value, lists.stacks), stackRunKey),
		recipeRuns: carryList(stored.recipeRuns, lists.recipeRuns, normalizeRecipeRun, recipeRunKey),
	};
}

function restoreList(list: readonly unknown[], carried: CarriedList, key: (value: unknown) => string | null,
	removedOwners: ReadonlySet<string> = new Set()): unknown {
	if (carried.whole && list.length === 0) return carried.whole.value;
	const out: unknown[] = [];
	const present = new Set<string>();
	const written = new Set<string>();
	for (const entry of list) {
		const entryKey = key(entry);
		const original = entryKey === null ? undefined : carried.originals.get(entryKey);
		if (entryKey !== null) present.add(entryKey);
		if (original && canonical(entry) === original.canonical) {
			out.push(original.raw);
		} else {
			out.push(entry);
			if (entryKey !== null) written.add(entryKey);
		}
	}
	for (const held of carried.setAside) {
		if (held.key !== null && (written.has(held.key) || removedOwners.has(held.key)
			|| (carried.originals.has(held.key) && !present.has(held.key)))) continue;
		out.push(held.raw);
	}
	return out;
}

/**
 * The three list settings as they should be written: runtime entries (in their
 * stored form when unchanged) followed by the held entries runtime has not
 * superseded. Every other setting passes through untouched.
 */
export function withCarriedSettings(settings: CarriedLists, carry: SettingsCarry): Record<string, unknown> {
	const liveStacks = new Set(settings.stacks.map((stack) => stack.id));
	// Runs of a stack this build loaded and the user then deleted go with it.
	const deletedStacks = new Set([...carry.stacks.originals.keys()].filter((id) => !liveStacks.has(id)));
	return {
		...settings,
		stacks: restoreList(settings.stacks, carry.stacks, stackKey),
		stackRuns: restoreList(settings.stackRuns, carry.stackRuns, stackRunKey, deletedStacks),
		recipeRuns: restoreList(settings.recipeRuns, carry.recipeRuns, recipeRunKey),
	};
}
