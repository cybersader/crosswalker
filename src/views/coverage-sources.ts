import type { App } from 'obsidian';
import type { CrosswalkerProvenance } from '../generation/import-set-block';
import { resolveSetRoot } from '../generation/import-set';
import { runSetDisplayName } from '../import/recipe-runs';
import { readIncompleteSourceCheck, type IncompleteSourceCheck } from '../import/import-set-recipes';
import type { ControlOutsideTotal, EvidenceCoverageRow } from '../tier2/evidence-coverage';

export interface CoverageSource {
	name: string;
	count: number;
	incomplete: IncompleteSourceCheck | null;
}

/** Membership comes from the projected notes. Folders are for display only. */
export async function coverageSources(app: App, ontology: string, rows: EvidenceCoverageRow[], outside: ControlOutsideTotal[]): Promise<CoverageSource[]> {
	const sets = new Map<string, { paths: string[]; count: number }>();
	const add = (row: EvidenceCoverageRow | ControlOutsideTotal, counted: boolean) => {
		const id = row.import_set_id ?? '';
		const group = sets.get(id) ?? { paths: [], count: 0 };
		group.paths.push(row.vault_path);
		if (counted) group.count++;
		sets.set(id, group);
	};
	for (const row of rows) add(row, true);
	for (const row of outside) add(row, false);

	// Only a combined report needs names. Read at most one cached destination per
	// set and corroborate it against the member paths, as in import discovery.
	const groups = [];
	const labels = new Map<string, number>();
	for (const [id, { paths, count }] of sets) {
		if (!id) continue;
		let root = null;
		if (sets.size > 1) {
			const file = app.vault.getFileByPath(paths[0]);
			const provenance = file && app.metadataCache.getFileCache(file)?.frontmatter?._crosswalker as CrosswalkerProvenance | undefined;
			const stamp = provenance?.import_set;
			root = resolveSetRoot(stamp?.id === id && typeof stamp.destination === 'string' ? stamp.destination : null, paths);
		}
		const name = runSetDisplayName({ id, root, ontology });
		labels.set(name, (labels.get(name) ?? 0) + 1);
		groups.push({ name, root, count, incomplete: await readIncompleteSourceCheck(app.vault.adapter, id) });
	}
	// Like the set chooser, expand duplicate folder names. If two sets actually
	// share a folder, number them rather than exposing internal identifiers.
	const sources = groups.map(({ name, root, count, incomplete }) => ({
		name: labels.get(name)! > 1 && root ? root : name, count, incomplete,
	}));
	const reserved = new Set(sources.map(source => source.name));
	const next = new Map<string, number>();
	for (const source of sources) {
		const base = source.name;
		let n = next.get(base) ?? 1;
		if (n > 1) {
			while (reserved.has(`${base} (${n})`)) n++;
			source.name = `${base} (${n})`;
			reserved.add(source.name);
		}
		next.set(base, n + 1);
	}
	return sources.sort((a, b) => a.name.localeCompare(b.name));
}

/** The date identifies the last recorded check, not a guess at when notes changed. */
export function sourceWarning(check: IncompleteSourceCheck, name?: string): string {
	const when = `${check.started_at.slice(0, 10)} at ${check.started_at.slice(11, 16)} UTC`;
	const which = name ? ` of ${name}` : '';
	const run = `${check.kind === 'refresh' ? 'The last recorded refresh' : 'The first import'}${which} on ${when}`;
	const missing = check.kind === 'import' || check.missing ? ' Some controls may be missing from the total.' : '';
	const retry = 'Refresh this framework again with the complete source file. If the results list problems, fix those first.';
	if (check.reason === 'unrecorded') {
		return `${run} could not update every control note. Controls may be counted or left out incorrectly.${missing} Check that the notes can be edited, then refresh again and review the results.`;
	}
	if (check.reason === 'unproven' || check.reason === 'empty') {
		const n = check.still_counted;
		const counted = n ? ` At the time, ${n} ${n === 1 ? 'control' : 'controls'} still counted because Crosswalker could not confirm whether ${n === 1 ? 'it' : 'they'} left the source.` : '';
		if (check.reason === 'empty') return `${run} found no rows.${counted}${missing} ${retry}`;
		return `${run} could not match every control by ID.${counted}${missing} When you refresh with the complete file, compare the controls listed in the results with the source. Names made from several fields may never match a single ID.`;
	}
	const status = check.reason === 'unreadable' ? 'could not read the whole source' : check.kind === 'refresh' ? 'did not finish checking which controls left the source' : 'did not finish';
	const counted = check.kind === 'refresh' ? ' Controls no longer in the source may still be counted.' : '';
	return `${run} ${status}.${counted}${missing} ${retry}`;
}
