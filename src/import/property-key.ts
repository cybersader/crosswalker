/**
 * Default property keys for source column headers.
 *
 * One rule for every surface that proposes a property key from a header (the
 * classic wizard, the workbench and its mapping view model). ASCII headers keep
 * the historical snake_case result byte-for-byte, so keys already written to
 * notes and saved recipes do not move. A header with no ASCII letters or digits
 * (a header written only in Japanese, Chinese, Cyrillic and so on) used to
 * become an empty key, or a shared fallback, so two such columns wrote one
 * property and the later value replaced the earlier one. Those headers now keep
 * their own letters and digits.
 */

/** Snake_case key for a header, or `''` when the header has no letters or digits at all. */
export function defaultPropertyKey(header: string): string {
	const ascii = snake(header.toLowerCase(), /[^a-z0-9]+/g);
	if (ascii) return ascii;
	return snake(header.normalize('NFC').toLowerCase(), /[^\p{L}\p{M}\p{N}]+/gu);
}

function snake(text: string, separators: RegExp): string {
	return text.replace(separators, '_').replace(/^_+|_+$/g, '');
}

/** Why a column's property key differs from the key the user or default gave it. */
export type PropertyKeyAdjustment = 'empty' | 'duplicate';

export interface ResolvedPropertyKey {
	key: string;
	/** Present when the key was filled in or renamed. */
	adjusted?: PropertyKeyAdjustment;
	/** For `duplicate`: the key the column asked for. */
	requested?: string;
}

export interface PropertyKeyRequest {
	column: string;
	key: string | undefined;
	/** Highest wins a shared key; a tie goes to the earlier column. Default 0. */
	priority?: number;
}

/**
 * Give every column a non-empty property key that no other column uses. One
 * column keeps a shared key and the others get `_2`, `_3` and so on, in column
 * order. An empty key falls back to the header's default key, then to `value`,
 * and never takes a key another column asked for. `taken` holds keys something
 * other than these columns already writes.
 */
export function resolveUniquePropertyKeys(
	requests: ReadonlyArray<PropertyKeyRequest>,
	taken: Iterable<string> = [],
): Map<string, ResolvedPropertyKey> {
	const used = new Set<string>(taken);
	const wanted = requests.map(({ column, key, priority = 0 }) => {
		const requested = (key ?? '').trim();
		return { column, requested, base: requested || defaultPropertyKey(column) || 'value', priority: requested ? priority : -1 };
	});
	const owners = new Map<string, (typeof wanted)[number]>();
	for (const want of wanted) {
		const owner = owners.get(want.base);
		if (!used.has(want.base) && (!owner || want.priority > owner.priority)) owners.set(want.base, want);
	}
	for (const base of owners.keys()) used.add(base);

	const out = new Map<string, ResolvedPropertyKey>();
	for (const want of wanted) {
		let key = want.base;
		if (owners.get(key) !== want) {
			for (let n = 2; used.has(key); n++) key = `${want.base}_${n}`;
			used.add(key);
		}
		if (!want.requested) out.set(want.column, { key, adjusted: 'empty' });
		else if (key !== want.requested) out.set(want.column, { key, adjusted: 'duplicate', requested: want.requested });
		else out.set(want.column, { key });
	}
	return out;
}
