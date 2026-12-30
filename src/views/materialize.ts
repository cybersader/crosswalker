/** A snapshot is an explicit read of one saved query, never a cache for the next read. */
import { parseYaml, type App, type BasesConfigFile, type TFile } from 'obsidian';
import { canonicalJsonString } from '../audit/contracts/canonical-json';
import { discoverImportSet } from '../generation/import-set';
import { runSetDisplayName } from '../import/recipe-runs';
import { countTier2StartupPendingFiles } from '../tier2/startup-readiness';
import { plural } from '../utils/plural';
import { evidenceCells, evidenceControl, evidenceDocumentFile, evidenceHeaders, evidenceSummary } from './control-evidence-view';
import { readControlEvidence, type EvidenceViewDeps } from './evidence-report-command';
import { familyFilter, familyHelp, familyQuery } from './mapping-families';
import { familySummary, familyTable } from './mapping-family-table';
import { mappingPivotSource, matrixFilter } from './mapping-pivot';
import { computePivotGrid, PIVOT_MAX_CELLS, type PivotGridResult } from './pivot-grid';
import { readQueryFrontmatter } from './query-frontmatter-io';
import { indexFileFor, queryFolderFor, viewFileFor } from './query-frontmatter-schema';
import { renderPreviousRecipeTemplates, renderRecipeTemplate, SHIPPED_RECIPES } from './recipe-templates';

const native = 'Obsidian calculates this view and Crosswalker cannot read its rows. For a native table, open view.base and run “Bases: Copy table to clipboard”. For other views, take a screenshot of the rows you need.';
const drift = 'This view differs from its saved settings in index.md. “Crosswalker: Maintenance: refresh saved query views” rebuilds saved views and replaces manual changes to view.base. To keep a custom filter, copy view.base outside the query folder before refreshing. The snapshot uses the saved settings only.';
const legacy = 'This older query selects a folder. Create a new query and choose a mapping set to save its results. Refreshing the old view cannot choose a set for you.';
const unreadable = 'Crosswalker could not read the saved query. Check its settings in index.md and its view.base file, then try again.';
const tooLarge = 'The results are too large for one readable Markdown note. Choose a smaller mapping set or narrow the query settings and save again.';
const mappingError = 'Crosswalker could not read all the mappings. Check the mapping files and try again.';
const MAX_BYTES = 2 * 1024 * 1024;

/** Prevent table breaks, raw HTML, tags, embeds and links in untrusted labels. */
function literal(value: string): string {
	return value.replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/[&<>|[\]`*_~#\\$^=%@]|:(?=\/\/)/g, c => `&#${c.charCodeAt(0)};`)
		.replace(/\b(www)\./gi, '$1&#46;');
}

/** Keep tables short enough to navigate in reading view. Never truncate. */
function table(headers: string[], length: number, row: (index: number) => string[]): string {
	const line = (values: string[]) => `| ${values.map(literal).join(' | ')} |`;
	const lines = [];
	let size = 0;
	for (let i = 0; i < length; i++) {
		if (i % 100 === 0) lines.push('', line(headers), line(headers.map(() => '---')));
		const text = line(row(i));
		size += text.length;
		if (size > MAX_BYTES) throw new RangeError(tooLarge);
		lines.push(text);
	}
	return lines.join('\n');
}

export function matrixMarkdown(grid: PivotGridResult): string {
	const { rowKeys, colKeys, cells, totalEntries, range } = grid;
	const panels = [`${rowKeys.length} rows × ${colKeys.length} columns, ${totalEntries.toLocaleString()} entries${range ? `, range ${range.min.toLocaleString()}–${range.max.toLocaleString()}` : ''}.`,
		'Each cell counts matching mappings from the source row to the target column. A dash means no matching mapping.'];
	let size = 0;
	for (let start = 0; start < colKeys.length; start += 8) {
		const columns = colKeys.slice(start, start + 8);
		if (colKeys.length > 8) panels.push(`### Target columns ${start + 1} to ${start + columns.length} of ${colKeys.length}`);
		const panel = table(['Source', ...columns], rowKeys.length, i => [rowKeys[i], ...cells[i].slice(start, start + 8).map(value => value?.toLocaleString() ?? '–')]);
		size += panel.length;
		if (size > MAX_BYTES) throw new RangeError(tooLarge);
		panels.push(panel);
	}
	return panels.join('\n\n');
}

/** The name the query picker shows for the set, with its id, which stays the same if the folder is renamed. */
async function setName(app: App, id: string): Promise<string> {
	const set = await discoverImportSet(app, id).catch(() => undefined);
	return set ? `${runSetDisplayName(set)} (${id})` : id;
}

function localTime(at: Date): string {
	const minutes = -at.getTimezoneOffset();
	const pad = (value: number) => String(value).padStart(2, '0');
	const offset = `${minutes < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(minutes) / 60))}:${pad(Math.abs(minutes) % 60)}`;
	return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${at.toTimeString().slice(0, 8)} (UTC${offset})`;
}

/** As in the coverage report, web links disclose the site, never a login,
 * private path, query or fragment. The link note identifies the exact record. */
function externalLabel(location: string): string {
	try {
		const url = new URL(location);
		if (url.protocol === 'http:' || url.protocol === 'https:') return url.origin;
		if (url.protocol === 'mailto:') return `mailto:${url.pathname}`;
		if (url.protocol === 'file:' || url.host) {
			url.username = url.password = url.search = url.hash = '';
			return url.href;
		}
		return url.protocol;
	} catch { return 'Unreadable external address'; }
}

/** On paper, a basename or an instruction to click is not a destination. */
function evidenceTable(app: App, links: Parameters<typeof evidenceCells>[0][]): string {
	const explanations = new Set<string>();
	const rows = table(evidenceHeaders, links.length, i => {
		const link = links[i];
		const { target, cells, help } = evidenceCells(link);
		if (target.kind === 'vault') {
			cells[0] = evidenceDocumentFile(app, target.linkpath, link.path)?.path ?? target.linkpath;
		} else {
			const label = target.kind === 'external' ? externalLabel(target.location) : 'No document was recorded';
			cells[0] = `${label}. Link note: ${link.path}`;
		}
		if (target.kind === 'empty' && link.reason === 'evidence-missing') {
			cells[1] = 'No. No document was recorded.';
			explanations.add('The link note does not name an evidence document. Record the document there before reviewing the link.');
		} else if (help) {
			// Name the result an explanation belongs to, unless it opens with it.
			const result = cells[1].replace(/ Expected: .*$/, '');
			const named = help.replace(/`/g, '').startsWith(result.replace(/^(Yes|No)\. /, '').replace(/\.$/, ''));
			explanations.add(`${named ? '' : `**${literal(result)}** `}${literal(help.replace('Open the link and', 'Open the evidence link note and'))}`);
		}
		return cells;
	});
	return explanations.size ? [rows, '## How the links were counted', ...explanations].join('\n\n') : rows;
}

/** Check the global settings and the actual results tab. The second evidence
 * tab is a separate, unscored native table and never supplies these rows. */
function resultView(base: BasesConfigFile, evidence: boolean) {
	return canonicalJsonString(evidence ? { ...base, views: base.views?.slice(0, 1) } : base);
}

/** A concurrent claim is not a failed write. No caller owns a pre-existing folder. */
async function claimFolder(app: App, path: string): Promise<boolean> {
	if (app.vault.getAbstractFileByPath(path)) return false;
	try { await app.vault.createFolder(path); return true; }
	catch (error) {
		if (await app.vault.adapter.exists(path)) return false;
		throw error;
	}
}

async function removeEmpty(app: App, path: string) {
	try {
		const { files, folders } = await app.vault.adapter.list(path);
		if (!files.length && !folders.length) await app.vault.adapter.rmdir(path, false);
	} catch { /* A concurrent writer may have added a file. Never remove it. */ }
}

async function writeSnapshot(app: App, slug: string, stamp: string, body: string): Promise<TFile> {
	const root = `${queryFolderFor(slug)}/snapshots`;
	const createdRoot = await claimFolder(app, root);
	const prefix = stamp.replace(/:/g, '-');
	try {
		for (let i = 0; i < 100; i++) {
			const date = i ? `${prefix}-${i}` : prefix;
			const folder = `${root}/${date}`;
			if (!await claimFolder(app, folder)) continue;
			const path = `${folder}/${slug}-${date}.md`;
			try { return await app.vault.create(path, body); }
			catch (error) {
				await removeEmpty(app, folder);
				if (error instanceof Error && /already exists|EEXIST/i.test(error.message)) continue;
				throw error;
			}
		}
		throw new Error('No unused timestamp');
	} catch (error) {
		if (createdRoot) await removeEmpty(app, root);
		throw error;
	}
}

type Answer = { body: string } | { error: string };
async function results(app: App, base: BasesConfigFile, at: Date, evidence: () => Promise<EvidenceViewDeps>): Promise<Answer> {
	const name = base.views?.[0]?.name;
	const control = evidenceControl(base, name);
	if (control) {
		const result = await readControlEvidence(await evidence(), control, at);
		if (result.message !== undefined) return { error: result.message };
		const { links, damaged } = result;
		if (damaged.length) return { error: `Coverage may be understated. Could not read ${damaged[0]}. Check its link properties.` };
		if (links.some(link => link.reason === 'evidence-unchecked')) {
			return { error: 'Crosswalker could not check every evidence document. Wait for the vault to finish loading, then save the snapshot again.' };
		}
		if (links.length * evidenceHeaders.length > PIVOT_MAX_CELLS) return { error: tooLarge };
		const summary = evidenceSummary(result);
		return { body: [summary.headline, literal(summary.detail), summary.web, links.length
			? evidenceTable(app, links) : 'No evidence links yet.'].filter(Boolean).join('\n\n') };
	}
	const family = familyFilter(base, name);
	const matrix = matrixFilter(base, name);
	if (!family && (!matrix || 'custom' in matrix)) return { error: unreadable };
	if (countTier2StartupPendingFiles(app)) return { error: 'Obsidian is still indexing notes or could not read their properties. Wait for indexing to finish, check the notes and try again.' };
	if (family) {
		const result = await familyQuery(app, family, undefined, () => true, undefined, true);
		if (result.read === undefined) return { error: result.message || mappingError };
		const summary = familySummary(family, result);
		const lines = [result.message, `Mapping set: ${await setName(app, family.set)}. ${plural(result.read, 'mapping')} read.`, summary.heading, summary.totals, summary.excluded, familyHelp(result)].filter((s): s is string => !!s).map(literal);
		let count = 0;
		for (const list of [result.rows, result.negated]) {
			if (!list.length) continue;
			const denied = list === result.negated;
			const { headers, cells } = familyTable(list, denied);
			count += list.length * headers.length;
			if (count > PIVOT_MAX_CELLS) return { error: tooLarge };
			if (denied) lines.push('## Negated mappings', 'Each row denies the relationship shown.');
			lines.push(table(headers, list.length, i => cells(list[i]).map(cell => cell.text)));
		}
		return { body: lines.join('\n\n') };
	}
	if (!matrix || 'custom' in matrix) return { error: unreadable };
	const source = await mappingPivotSource(app, matrix, undefined, () => true);
	if (source.read === undefined) return { error: source.message || mappingError };
	const grid = computePivotGrid(source.entries, { rowsBy: 'subject_id', colsBy: 'object_id', cellOp: 'count', empty: 'gap' });
	if (grid.tooLarge) return { error: `This matrix has ${grid.tooLarge.cells.toLocaleString()} cells. The limit is ${PIVOT_MAX_CELLS.toLocaleString()}. ${tooLarge}` };
	const settings = `Mapping set: ${literal(await setName(app, matrix.set))}. Minimum confidence: ${matrix.threshold}. Unscored mappings qualify. Negated mappings are excluded.${matrix.tactic ? ` Tactic: ${literal(matrix.tactic)}.` : ''}`;
	const counts = `${plural(source.read, 'mapping')} read, ${source.read - source.entries.length} excluded.`;
	return { body: [source.message, settings, counts, matrixMarkdown(grid)].filter(Boolean).join('\n\n') };
}

export async function materializeQuery(app: App, slug: string, evidence: () => Promise<EvidenceViewDeps>, options: { now?: Date; queryId?: string } = {}): Promise<{ file: TFile } | { error: string }> {
	const at = options.now ?? new Date();
	let failure = unreadable;
	try {
		if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(slug)) return { error: unreadable };
		const index = app.vault.getFileByPath(indexFileFor(slug));
		const query = index && (await readQueryFrontmatter(app, index)).data;
		if (!query || (options.queryId && options.queryId !== query.query_id) || query.slug !== slug || query.view_file !== viewFileFor(slug)) return { error: unreadable };
		const view = app.vault.getFileByPath(query.view_file);
		if (!view) return { error: unreadable };
		const recipe = SHIPPED_RECIPES.find(item => item.recipe === query.recipe);
		const template = renderRecipeTemplate(query.recipe, query.params);
		if (!recipe || !template) return { error: unreadable };
		const expected = parseYaml(template) as BasesConfigFile;
		const type = expected.views?.[0]?.type;
		if (type !== 'crosswalker-pivot' && type !== 'crosswalker-mappings' && type !== 'crosswalker-evidence') return { error: native };
		if (type === 'crosswalker-pivot' && !query.params.mapping_set) return { error: legacy };
		// A saved Bases edit can change the answer even if index.md did not change.
		const base = parseYaml(await app.vault.read(view)) as BasesConfigFile;
		const checked = type === 'crosswalker-evidence';
		const matchesCurrent = resultView(base, checked) === resultView(expected, checked);
		const matchesPrevious = !matchesCurrent && renderPreviousRecipeTemplates(query.recipe, query.params)
			.some(prev => resultView(base, checked) === resultView(parseYaml(prev) as BasesConfigFile, checked));
		if (!matchesCurrent && !matchesPrevious) return { error: drift };
		failure = query.recipe === 'evidence-for-control' ? 'Could not check the evidence. Check the saved query and reopen it.' : mappingError;
		const answer = await results(app, base, at, evidence);
		if ('error' in answer) return answer;
		const stamp = at.toISOString();
		const title = type === 'crosswalker-pivot' ? expected.views?.[0]?.name ?? recipe.query.title : recipe.query.title;
		const body = ['---', 'crosswalker.materialized: true', 'do_not_edit: true', `query_id: ${query.query_id}`, `saved_at: "${stamp}"`, '---', '',
			`# ${title}`, '', `Saved ${localTime(at)} from ${slug}.`, '', answer.body, ''].join('\n');
		if (new TextEncoder().encode(body).length > MAX_BYTES) return { error: tooLarge };
		failure = 'Could not write the snapshot. Check write access and free space in the query folder, then try again.';
		return { file: await writeSnapshot(app, slug, stamp, body) };
	} catch (error) {
		if (error instanceof RangeError && error.message === tooLarge) return { error: tooLarge };
	}
	return { error: failure };
}
