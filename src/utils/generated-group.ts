/**
 * Notes Crosswalker makes to group a framework's entries: a hub per folder, a
 * facet per shared value, and a parent level the source has no row for. They are
 * navigation. Counting one as a control reports a requirement nobody published.
 *
 * Each test needs a mark only the engine writes. `kind` alone is not enough: a
 * source may have its own `kind` column, and a real requirement must never
 * disappear from a total because of the word in it.
 */
export function isGeneratedGroup(fm: Record<string, unknown>): boolean {
	if ((fm.kind === 'hub' || fm.kind === 'facet') && typeof fm.curie === 'string') {
		return fm.curie.trim().split(':')[1]?.startsWith(`${fm.kind}/`) ?? false;
	}
	// Removed when a source row takes the note over, so a published family counts.
	const managed = fm._crosswalker_managed_keys;
	return typeof fm.implied_level === 'string' && Array.isArray(managed) && managed.includes('implied_level');
}
