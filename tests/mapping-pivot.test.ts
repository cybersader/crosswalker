import { renderParameterEditor } from '../src/views/recipe-parameter-editor';
import { buildLoadedRecipe } from '../src/views/recipe-loader';
import { renderFamilyMappings } from '../src/views/mapping-family-table';
import { familyQuery, familyFilter } from '../src/views/mapping-families';
import { SHIPPED_RECIPES } from '../src/views/recipe-templates';
import { load } from 'js-yaml';
import * as codec from '../src/mappings/mapping-table';
import { TFile, type App } from 'obsidian';
import { assignMappingRowIds, edgeFrontmatterToTableRow, MAPPING_TABLE_FORMAT, serializeMappingTable } from '../src/mappings/mapping-table';
import { buildCrosswalkerPivotViewFactory, formatPivotTooLargeMessage } from '../src/views/crosswalker-pivot-view';
import * as pivotGrid from '../src/views/pivot-grid';
import { loadImportSetChoices } from '../src/views/import-set-options';
import { mappingPivotSource, matrixFilter } from '../src/views/mapping-pivot';
import { renderPreviousRecipeTemplates, renderRecipeTemplate } from '../src/views/recipe-templates';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAPPING_TABLE_TRADE_OFF } from '../src/import/mapping-form-copy';
import density from '../recipes/v0-1/crosswalk-density.json';

jest.mock('obsidian', () => ({
	...jest.requireActual('./__mocks__/obsidian'),
	Setting: class extends jest.requireActual('./__mocks__/obsidian').Setting { controlEl = { empty: jest.fn() }; },
	Component: class { registerEvent() {} register() {} }, setIcon: jest.fn(),
}));

const id = 'iset-demo12';
const recipe = 'nist-csf-coverage-matrix';
const provenance = { import_set: { id, scheme: 'endpoint-v1' }, spec_version: '1' };
const edges = [
	{ subject_id: 'A', object_id: 'X', match_confidence: 0.7, tactic: 'Keep', review_status: 'proposed' },
	{ subject_id: 'B', object_id: 'Y', tactic: 'Other', review_status: 'approved' },
	{ subject_id: 'C', object_id: 'Z', match_confidence: 0.69 },
	{ subject_id: 'D', object_id: 'Z', predicate_modifier: 'NOT' },
].map(row => ({ ...row, kind: 'crosswalk-edge', predicate_id: 'is_equivalent_to', _crosswalker: provenance }));

function table(rows: Record<string, unknown>[] = edges, set = id): string {
	// A valid empty table still has its column headings. Papa omits them for [].
	if (!rows.length) return table([edges[0]], set).replace(/^m-[^\n]+\n$/m, '');
	return serializeMappingTable({
		crosswalker_format: MAPPING_TABLE_FORMAT,
		crosswalker_provenance: { ...provenance, import_set: { ...provenance.import_set, id: set, mapping_form: 'table' } },
	}, assignMappingRowIds(rows.map(row => edgeFrontmatterToTableRow(row).row!)));
}

function vault(files: Record<string, string>, notes: unknown[] = []) {
	const markdown = notes.map((_, i) => new TFile(`${i}.md`));
	return {
		vault: {
			getFiles: () => [...markdown, ...Object.keys(files).map(path => new TFile(path))],
			getMarkdownFiles: () => markdown,
			getAbstractFileByPath: (path: string) => new TFile(path),
			read: jest.fn(async (file: TFile) => files[file.path]), on: jest.fn(),
		},
		metadataCache: { getFileCache: (file: TFile) => ({ frontmatter: notes[markdown.indexOf(file)] }) },
	} as unknown as App;
}

// Drive the actual view with the serialized filter tree and the nested config Bases exposes.
function matrix(tactic = '') {
	const yaml = renderRecipeTemplate(tactic ? 'nist-csf-to-mitre-coverage' : recipe, {
		mapping_set: id, confidence_threshold: 0.7, tactic_filter: tactic,
	});
	return load(yaml!) as { filters: { and: unknown[] }; views: Array<{ name: string; type: string; config: Record<string, unknown>; filters?: unknown }> };
}

function element(tag = 'div', options?: { cls?: string; text?: string }): HTMLElement {
	const el = document.createElement(tag);
	el.className = options?.cls ?? '';
	el.textContent = options?.text ?? '';
	function add(tag: string, opts?: { cls?: string; text?: string }) { return el.appendChild(element(tag, opts)); }
	return Object.assign(el, {
		setText: (value: string) => { el.textContent = value; }, empty: () => el.replaceChildren(), addClass: (cls: string) => el.classList.add(cls), createEl: add,
		createDiv: add.bind(null, 'div'), createSpan: add.bind(null, 'span'),
	});
}

function open(app: App, config = matrix(), filteredNotes: unknown[] = [], missing?: 'getSerializable' | 'viewName', update: 'early' | 'deferred' | 'normal' = 'normal') {
	const root = element();
	const controller = {
		query: { getSerializable: missing === 'getSerializable' ? undefined : () => config, views: config.views.map(v => ({ ...v, data: { config: v.config } })) },
		viewName: missing === 'viewName' ? undefined : config.views[0].name, results: filteredNotes.map(frontmatter => ({ frontmatter })),
	};
	const warn = jest.fn();
	const view = buildCrosswalkerPivotViewFactory({ app, debug: { warn } })(controller, root);
	if (update === 'early') view.onDataUpdated();
	view.onload();
	if (update === 'normal') view.onDataUpdated();
	return { view, root, warn, controller, grid: () => Array.from(root.querySelectorAll('tr'), row => Array.from(row.children, cell => cell.textContent)) };
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

describe('Saved mapping matrices in the existing Bases pivot', () => {
	it('waits for the first Bases update even when a vault event arrives and the previous query used the same set', async () => {
		const app = vault({}, edges);
		const { view, root, grid, controller } = open(app, matrix(), [edges[0]], undefined, 'deferred');
		document.body.appendChild(root);
		try {
			const modify = (app.vault.on as jest.Mock).mock.calls.find(([event]) => event === 'modify')![1];
			modify(new TFile('other.mapping-table.tsv'));
			await new Promise(resolve => setTimeout(resolve, 120));
			expect(root.textContent?.trim()).toBe('Loading the matrix…');
			controller.results = [{ frontmatter: edges[1] }];
			view.onDataUpdated();
			await tick();
			expect(grid()).toEqual([['', 'Y'], ['B', '1']]);
		} finally {
			view.onunload();
			root.remove();
		}
	});

	it('honors a Bases update delivered before onload', async () => {
		const result = open(vault({}, edges), matrix(), [edges[0]], undefined, 'early');
		await tick();
		expect(result.grid()).toEqual([['', 'X'], ['A', '1']]);
	});

	it('waits for a new update when reloaded during an earlier render', async () => {
		const { view, root, controller, grid } = open(vault({}, edges), matrix(), [edges[0]]);
		view.onunload();
		view.onload();
		await tick();
		expect(root.textContent?.trim()).toBe('Loading the matrix…');
		controller.results = [{ frontmatter: edges[1] }];
		view.onDataUpdated();
		await tick();
		expect(grid()).toEqual([['', 'Y'], ['B', '1']]);
	});

	it('explains a missing update after five seconds without drawing stale data and accepts a late update', async () => {
		jest.useFakeTimers();
		try {
			const { view, root, controller, grid } = open(vault({}, edges), matrix(), [edges[0]], undefined, 'deferred');
			await jest.advanceTimersByTimeAsync(4999);
			expect(root.textContent?.trim()).toBe('Loading the matrix…');
			await jest.advanceTimersByTimeAsync(1);
			expect(root.textContent?.trim()).toBe("Obsidian has not sent this query's results yet. Close and reopen the query.");
			expect(grid()).toEqual([]);
			controller.results = [{ frontmatter: edges[1] }];
			view.onDataUpdated();
			await jest.advanceTimersByTimeAsync(0);
			expect(grid()).toEqual([['', 'Y'], ['B', '1']]);
			expect(root.textContent).not.toContain('reopen');
		} finally { jest.useRealTimers(); }
	});

	it('respects an empty query result even when the controller still has earlier matches', async () => {
		const { view, root, grid } = open(vault({}, edges), matrix(), [edges[0]], undefined, 'deferred');
		Object.assign(view, { data: { data: [] } });
		view.onDataUpdated();
		await tick();
		expect(grid()).toEqual([]);
		expect(root.textContent).toMatch(/no mappings match/i);
	});

	const unrelated = [
		{ ...edges[1], kind: 'concept' },
		{ ...edges[1], _crosswalker: { import_set: { id: 'iset-demo34' } } },
		{ subject_id: 'B', object_id: 'Y' },
	];
	it.each(unrelated)('ignores unrelated or unindexed results when a table owns the set: %j', async entry => {
		const result = open(vault({ 'set.mapping-table.tsv': table([edges[0]]) }), matrix(), [entry]);
		await tick();
		expect(result.root.textContent).not.toMatch(/both notes and a table/i);
		expect(result.grid()).toEqual([['', 'X'], ['A', '1']]);
	});

	it('checks a cold cache against the note before diagnosing a conflict', async () => {
		const app = vault({ 'set.mapping-table.tsv': table([edges[0]]), '0.md': '---\nkind: concept\n---\n' }, [undefined]);
		app.metadataCache.getFileCache = () => null;
		const result = open(app, matrix(), [{}]);
		await tick();
		expect(result.grid()).toEqual([['', 'X'], ['A', '1']]);
		expect(app.vault.read).toHaveBeenCalledWith(app.vault.getMarkdownFiles()[0]);
	});

	it('does not read any files while more than 200 notes await indexing', async () => {
		const cold = Array.from({ length: 201 }, () => ({}));
		const app = vault({ 'set.mapping-table.tsv': table() }, cold);
		app.metadataCache.getFileCache = () => null;
		const result = open(app, matrix(), cold);
		await tick();
		expect(result.root.textContent).toMatch(/still indexing notes/);
		expect(app.vault.read).not.toHaveBeenCalled();
	});

	it('detects mixed storage when an uncached file is a mapping note in this set', async () => {
		const note = `---\nkind: crosswalk-edge\n_crosswalker:\n  import_set:\n    id: ${id}\n---\n`;
		const app = vault({ 'set.mapping-table.tsv': table(), '0.md': note }, [undefined]);
		app.metadataCache.getFileCache = () => null;
		const result = open(app, matrix(), [{}]);
		await tick();
		expect(result.root.textContent).toMatch(/recorded as both notes and a table/);
		expect(result.grid()).toEqual([]);
	});

	it('reports indexing rather than absence or a conflict for an unreadable uncached file', async () => {
		const app = vault({ 'set.mapping-table.tsv': table() }, [undefined]);
		app.metadataCache.getFileCache = () => null;
		(app.vault.read as jest.Mock).mockRejectedValueOnce(new Error('Unavailable'));
		const result = open(app, matrix(), [{}]);
		await tick();
		expect(result.root.textContent).toMatch(/still indexing notes/);
		expect(result.grid()).toEqual([]);
	});

	it('never draws unverified or unrelated entries alongside a mapping note', async () => {
		const result = open(vault({}, edges), matrix(), [edges[0], ...unrelated]);
		await tick();
		expect(result.grid()).toEqual([['', 'X'], ['A', '1']]);
	});

	it.each(['', 'Keep'])('shows the same cells for both forms with tactic "%s"', async tactic => {
		// Bases supplies only the qualifying notes. The last note has no endpoint.
		const qualifying = tactic ? edges.slice(0, 1) : edges.slice(0, 2);
		const notes = open(vault({}, edges), matrix(tactic), [...qualifying, { ...edges[0], object_id: '' }]);
		const rows = open(vault({ 'other.mapping-table.tsv': table([edges[1]], 'iset-demo34'), 'moved.mapping-table.tsv': table() }), matrix(tactic));
		await tick();
		expect(notes.grid()).toEqual(tactic ? [['', 'X'], ['A', '1']] : [['', 'X', 'Y'], ['A', '1', '—'], ['B', '—', '1']]);
		expect(rows.grid()).toEqual(notes.grid());
	});

	it('omits a missing endpoint and warns about the incomplete table instead of counting a bogus pair', async () => {
		const partial = table().replace('\tB\tis_equivalent_to\tY\t', '\tB\tis_equivalent_to\t\t');
		const result = open(vault({ 'set.mapping-table.tsv': partial }));
		await tick();
		expect(result.grid()).toEqual([['', 'X'], ['A', '1']]);
		expect(result.root.textContent).toMatch(/incomplete/i);
	});

	it.each(['notes', 'table'])('distinguishes an empty %s set from one with no qualifying rows', async form => {
		const fixture = (rows: typeof edges) => form === 'table' ? vault({ 'set.mapping-table.tsv': table(rows) })
			: vault({}, [{ kind: 'mapping-set', _crosswalker: provenance }, ...rows]);
		const empty = open(fixture([]));
		const excluded = open(fixture(edges.slice(2)));
		await tick();
		expect(empty.root.textContent).toMatch(/mapping set is empty/i);
		expect(excluded.root.textContent).toMatch(/no mappings match/i);
		expect(excluded.root.textContent).not.toMatch(/tactic/i);
	});

	it('does not substitute rows for a custom global or per-view filter', async () => {
		for (const local of [true, false]) {
			const config = matrix();
			if (local) config.views[0].filters = 'review_status == "approved"';
			else config.filters.and.push('review_status == "approved"');
			const app = vault({ 'set.mapping-table.tsv': table() });
			const result = open(app, config);
			await tick();
			expect(result.grid()).toEqual([]);
			expect(result.root.textContent).toMatch(/custom filter.*create a query in the current note/i);
			expect(result.root.textContent).not.toMatch(/no data for this pivot/i);
		}
	});

	it.each(['global', 'view'])('recognizes a table target inside a custom %s filter group', async location => {
		const config = matrix();
		const extra = 'review_status == "approved"';
		if (location === 'view') {
			config.views[0].filters = config.filters;
			config.filters = { and: [extra] };
		} else config.filters = { and: [config.filters, extra] };
		const result = open(vault({ 'set.mapping-table.tsv': table() }), config);
		await tick();
		expect(result.grid()).toEqual([]);
		expect(result.root.textContent).toMatch(/custom filter/i);
	});

	it('recognizes reordered, reformatted clauses without changing quoted tactic values', async () => {
		const config = matrix('Keep  both');
		config.filters.and = config.filters.and.reverse().map(clause => typeof clause === 'string'
			? `  ${clause.replace(' == ', '==')}  `
			: { or: (clause as { or: string[] }).or.reverse().map(expr => expr.replaceAll(' ', '')) });
		const rows = [{ ...edges[0], tactic: 'Keep  both' }, { ...edges[1], tactic: 'Keep both' }];
		const result = open(vault({ 'set.mapping-table.tsv': table(rows) }), config);
		await tick();
		expect(result.grid()).toEqual([['', 'X'], ['A', '1']]);
	});

	it.each([true, false])('refuses mixed storage without a marker even when the note matches: %s', async matches => {
		const note = matches ? edges[0] : edges[2];
		const result = open(vault({ 'set.mapping-table.tsv': table() }, [note]), matrix(), matches ? [note] : []);
		await tick();
		expect(result.grid()).toEqual([]);
		expect(result.root.textContent).toMatch(/both notes and a table.*finish or roll back/i);
	});

	it('parses only the selected body among three tables, and none for excluded notes', async () => {
		const parse = jest.spyOn(codec, 'parseMappingTableCooperatively');
		try {
			const files = { 'a.mapping-table.tsv': table(edges, 'iset-demo34'), 'b.mapping-table.tsv': table(), 'c.mapping-table.tsv': table(edges, 'iset-demo56') };
			const result = open(vault(files));
			await tick();
			expect(result.grid()).toHaveLength(3);
			expect(parse).toHaveBeenCalledTimes(1);
			expect(parse).toHaveBeenCalledWith(files['b.mapping-table.tsv']);
			parse.mockClear();
			const notes = open(vault({ 'a.mapping-table.tsv': files['a.mapping-table.tsv'] }, [edges[2]]));
			await tick();
			expect(notes.root.textContent).toMatch(/no mappings match/i);
			expect(parse).not.toHaveBeenCalled();
		} finally { parse.mockRestore(); }
	});

	it.each(['getSerializable', 'viewName'] as const)('reports missing controller member %s with a debug warning', async missing => {
		const result = open(vault({ 'set.mapping-table.tsv': table() }), matrix(), [], missing);
		await tick();
		expect(result.grid()).toEqual([]);
		expect(result.root.textContent).toMatch(/version of Obsidian.*filter.*update Obsidian/i);
		expect(result.warn).toHaveBeenCalled();
	});

	it('never chooses the first view when the active view is unknown', async () => {
		const config = matrix();
		config.views.push({ ...config.views[0], name: 'Another', filters: 'review_status == "approved"' });
		const result = open(vault({ 'set.mapping-table.tsv': table() }), config, [], 'viewName');
		await tick();
		expect(result.grid()).toEqual([]);
		expect(result.root.textContent).toMatch(/custom filter/i);
		expect(result.warn).toHaveBeenCalled();
	});

	it('keeps a table with only invalid rows selectable and labels the problem', async () => {
		const invalid = table([edges[0]]).replace('\tA\tis_equivalent_to\tX\t', '\tA\tis_equivalent_to\t\t');
		const app = vault({ 'invalid.mapping-table.tsv': invalid });
		expect(await loadImportSetChoices(app, 'mapping')).toMatchObject({ options: [{ id, label: expect.stringMatching(/0 valid rows.*invalid/) }] });
		const result = open(app);
		await tick();
		expect(result.root.textContent).toMatch(/incomplete/i);
	});

	it('uses the table only when authoritative during a conversion', async () => {
		const marker = { format: 'crosswalker-conversion-v1', import_set: id, from: 'notes', to: 'table', target_path: 'set.mapping-table.tsv',
			source_count: 4, started_at: '2026-01-01T00:00:00Z', plugin_version: '1.0.0' };
		for (const phase of ['writing', 'retiring']) {
			const result = open(vault({ 'set.mapping-table.tsv': table(), [`${id}.converting.json`]: JSON.stringify({ ...marker, phase }) }), matrix(), [edges[0]]);
			await tick();
			expect(result.grid()).toHaveLength(phase === 'writing' ? 2 : 3);
			expect(result.root.textContent).toContain('Conversion in progress.');
		}
	});

	it('does not call unreadable data an empty set or show partial conversion results', async () => {
		const broken = open(vault({ 'set.mapping-table.tsv': 'bad' }));
		const blocked = open(vault({ 'set.mapping-table.tsv': table(), [`${id}.converting.json`]: 'bad' }), matrix(), [edges[0]]);
		await tick();
		expect(broken.root.textContent).toMatch(/check.*mapping table/i);
		expect(blocked.root.textContent).toMatch(/conversion/i);
		expect(blocked.grid()).toEqual([]);
	});

	it('updates repeated pairs on a table edit without waiting for a note to change', async () => {
		const path = 'set.mapping-table.tsv';
		const files = { [path]: table([edges[0]]) };
		const app = vault(files);
		const { root, grid, view } = open(app);
		document.body.appendChild(root);
		try {
			await tick();
			expect(grid()[1]).toEqual(['A', '1']);
			files[path] = table([edges[0], { ...edges[0], predicate_id: 'intersects_with' }]);
			const modify = (app.vault.on as jest.Mock).mock.calls.find(([event]) => event === 'modify')![1];
			modify(new TFile(path));
			await new Promise(resolve => setTimeout(resolve, 120));
			expect(grid()[1]).toEqual(['A', '2']);
		} finally {
			view.onunload();
			root.remove();
		}
	});

	it('ignores late reads after the view is closed', async () => {
		const app = vault({ 'set.mapping-table.tsv': table() });
		const { root, view } = open(app);
		view.onunload();
		await tick();
		expect(root.textContent).toBe('');
	});

	it('stops before building or rendering cells when a matrix exceeds the cell limit', async () => {
		const computeSpy = jest.spyOn(pivotGrid, 'computePivotGrid');
		try {
			const rows = Array.from({ length: 501 }, (_, i) => ({ ...edges[0], subject_id: `s${i}`, object_id: `o${i}` }));
			const result = open(vault({ 'set.mapping-table.tsv': table(rows) }));
			for (let i = 0; i < 100 && !result.root.querySelector('.crosswalker-pivot-empty'); i++) await tick();
			const message = result.root.textContent?.trim() ?? '';
			expect(message).toBe(formatPivotTooLargeMessage({ rows: 501, cols: 501, cells: 251_001, limit: 250_000 }));
			expect(message).toMatch(/501 rows and 501 columns \(251,001 cells\)/);
			expect(message).toContain('250,000 cells');
			expect(message).toMatch(/Filter the view or choose another row or column property/);
			expect(message).not.toMatch(/[—·•∙]/);
			expect(result.grid()).toEqual([]);
			expect(computeSpy).toHaveBeenCalledTimes(1);
			expect(computeSpy.mock.results[0]?.value).toMatchObject({
				cells: [],
				tooLarge: { rows: 501, cols: 501, cells: 251_001, limit: 250_000 },
			});
		} finally { computeSpy.mockRestore(); }
	});

	it('formats the size limit message with singular and plural counts', () => {
		expect(formatPivotTooLargeMessage({ rows: 1, cols: 250_001, cells: 250_001, limit: 250_000 })).toBe(
			'This pivot has 1 row and 250,001 columns (250,001 cells), which is over the limit of 250,000 cells. Filter the view or choose another row or column property to narrow it.',
		);
	});

	it('offers a standalone table by provenance with a row count, but not an empty one', async () => {
		const app = vault({ 'moved.mapping-table.tsv': table(), 'empty.mapping-table.tsv': table([], 'iset-demo34') });
		expect(await loadImportSetChoices(app, 'mapping')).toEqual({ state: 'ready', preselect: id, options: [{ id, label: expect.stringContaining('4 rows') }] });
	});

	it('identifies which views still need notes at the decision point', () => {
		expect(density.query.description).toContain('mapping notes');
		expect(renderRecipeTemplate('crosswalk-density-by-framework', {})).toContain('notes only');
		expect(MAPPING_TABLE_TRADE_OFF).toContain('native Bases views');
	});

	it('recognizes both the updated and previous matrix confidence filters and rejects mixed ones', () => {
		for (const recipeId of ['nist-csf-coverage-matrix', 'nist-csf-to-mitre-coverage']) {
			const params = { mapping_set: id, confidence_threshold: 0.7, tactic_filter: recipeId === 'nist-csf-to-mitre-coverage' ? 'Keep' : '' };
			const current = load(renderRecipeTemplate(recipeId, params)!) as import('obsidian').BasesConfigFile;
			const previous = load(renderPreviousRecipeTemplates(recipeId, params)[1]) as import('obsidian').BasesConfigFile;
			const expected = recipeId === 'nist-csf-to-mitre-coverage'
				? { set: id, threshold: 0.7, tactic: 'Keep' }
				: { set: id, threshold: 0.7, tactic: undefined };
			expect(matrixFilter(current, current.views![0].name)).toEqual(expected);
			expect(matrixFilter(previous, previous.views![0].name)).toEqual(expected);
		}
		// Swapping the && operands in the blank check stays recognized.
		const swapped = matrix();
		const orClause = swapped.filters.and.find(c => typeof c === 'object' && c && 'or' in c && (c as { or: string[] }).or.some(s => s.includes('match_confidence'))) as { or: string[] };
		orClause.or[0] = 'sssom_confidence.isEmpty() && match_confidence.isEmpty()';
		expect(matrixFilter(swapped as unknown as import('obsidian').BasesConfigFile, swapped.views[0].name)).toEqual({ set: id, threshold: 0.7, tactic: undefined });

		// Mixing old blank check with new score expression is rejected as custom.
		const mixed = matrix();
		const mixedOr = mixed.filters.and.find(c => typeof c === 'object' && c && 'or' in c && (c as { or: string[] }).or.some(s => s.includes('match_confidence'))) as { or: string[] };
		mixedOr.or[0] = 'match_confidence.isEmpty()';
		expect(matrixFilter(mixed as unknown as import('obsidian').BasesConfigFile, mixed.views[0].name)).toEqual({ set: id, custom: true });

		// A standalone sssom_confidence filter is rejected as custom.
		const custom = matrix();
		const customOr = custom.filters.and.find(c => typeof c === 'object' && c && 'or' in c && (c as { or: string[] }).or.some(s => s.includes('match_confidence'))) as { or: string[] };
		customOr.or[1] = 'sssom_confidence >= 0.7';
		expect(matrixFilter(custom as unknown as import('obsidian').BasesConfigFile, custom.views[0].name)).toEqual({ set: id, custom: true });

		// Real 0.1.9 and 0.1.10 saved matrix views are recognized for table sets without "custom filter".
		for (const release of ['0.1.9', '0.1.10']) {
			const fixture = JSON.parse(
				readFileSync(join(__dirname, 'fixtures/older-query-views', `${release}.json`), 'utf8'),
			) as { files: Record<string, string> };
			const matBase = load(fixture.files['_crosswalker/queries/set-coverage-matrix/view.base']) as import('obsidian').BasesConfigFile;
			expect(matrixFilter(matBase, matBase.views![0].name)).toEqual({ set: 'iset-rkwfn4', threshold: 0.7, tactic: undefined });
			const tacticBase = load(fixture.files['_crosswalker/queries/set-tactic-matrix/view.base']) as import('obsidian').BasesConfigFile;
			expect(matrixFilter(tacticBase, tacticBase.views![0].name)).toEqual({ set: 'iset-rkwfn4', threshold: 0.5, tactic: 'Persistence' });
		}
	});

	it('applies threshold to sssom_confidence (number or text), prefers match_confidence when both exist, and keeps unscored rows', async () => {
		const mixed = [
			{ subject_id: 'S1', object_id: 'T1', sssom_confidence: 0.9 },
			{ subject_id: 'S2', object_id: 'T2', sssom_confidence: '0.90' },
			{ subject_id: 'S3', object_id: 'T3', sssom_confidence: 0.5 },
			{ subject_id: 'S4', object_id: 'T4', sssom_confidence: '0.50' },
			{ subject_id: 'S5', object_id: 'T5', sssom_confidence: 1 },
			{ subject_id: 'S6', object_id: 'T6', sssom_confidence: '1' },
			{ subject_id: 'S7', object_id: 'T7', sssom_confidence: '' },
			{ subject_id: 'S8', object_id: 'T8' },
			{ subject_id: 'S9', object_id: 'T9', match_confidence: 0.4, sssom_confidence: 0.9 },
			{ subject_id: 'S10', object_id: 'T10', match_confidence: 0.9, sssom_confidence: 0.4 },
			{ subject_id: 'S11', object_id: 'T11', match_confidence: 0, sssom_confidence: 0.9 },
			{ subject_id: 'S12', object_id: 'T12', match_confidence: '', sssom_confidence: '0.5' },
			{ subject_id: 'S13', object_id: 'T13', sssom_confidence: ' ' },
			{ subject_id: 'S14', object_id: 'T14', sssom_confidence: 'high' },
		].map(row => ({ ...row, kind: 'crosswalk-edge', predicate_id: 'is_equivalent_to', _crosswalker: provenance }));
		const app = vault({}, mixed);
		const subjects = async (threshold: number) =>
			(await mappingPivotSource(app, { set: id, threshold }, undefined, () => true)).entries.map(e => e.subject_id);
		expect(await subjects(0)).toEqual(['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9', 'S10', 'S11', 'S12']);
		expect(await subjects(0.5)).toEqual(['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S10', 'S12']);
		expect(await subjects(0.7)).toEqual(['S1', 'S2', 'S5', 'S6', 'S7', 'S8', 'S10']);
		expect(await subjects(1)).toEqual(['S5', 'S6', 'S7', 'S8']);
	});

	it('gives the same counts across real 0.1.6 notes, converted notes and table fixtures at 0, 0.5, 0.7 and 1', async () => {
		const loadFixture = (name: string) => JSON.parse(
			readFileSync(join(__dirname, 'fixtures/older-mapping-sets', `${name}.json`), 'utf8'),
		) as { files: Record<string, string> };
		const fixtureApp = (name: string) => {
			const { files } = loadFixture(name);
			const notes: Record<string, unknown>[] = [];
			const tables: Record<string, string> = {};
			for (const [path, text] of Object.entries(files)) {
				if (path.endsWith('.mapping-table.tsv')) tables[path] = text;
				else if (path.endsWith('.md')) {
					const match = /^---\n([\s\S]*?)\n---/.exec(text);
					if (match) notes.push(load(match[1]) as Record<string, unknown>);
				}
			}
			return vault(tables, notes);
		};
		for (const [threshold, expected] of [[0, 3], [0.5, 3], [0.7, 2], [1, 1]] as const) {
			for (const name of ['0.1.6-notes', '0.1.6-table-to-notes', '0.1.6-table']) {
				const result = await mappingPivotSource(fixtureApp(name), { set: 'iset-rkwfn4', threshold }, undefined, () => true);
				expect(result.entries).toHaveLength(expected);
			}
		}
	});
});

describe('Mappings to a family', () => {
	const concepts = [
		{ curie: 'a:1', title: 'One', family: 'First' },
		{ curie: 'b:AC', title: 'Access' },
		{ curie: 'b:1', title: 'Blue', parent_curie: 'b:AC', family: 'Other' },
		{ curie: 'b:2', title: 'Green', parent_curie: 'b:AC' },
		{ curie: 'b:3', title: 'Orange', family: 'AU' },
	];
	const claims = [
		{ ...edges[1], subject_id: 'a:missing', object_id: 'b:2', predicate_id: 'is_narrower_than' },
		{ ...edges[0], subject_id: 'a:1', object_id: 'b:1' },
		{ ...edges[3], subject_id: 'a:4', object_id: 'b:1' },
		{ ...edges[2], subject_id: 'a:3', object_id: 'b:3' },
	];
	const filter = { set: id, side: 'target' as const, family: 'b:AC' };
	const query = (app: App, results?: Record<string, unknown>[]) => familyQuery(app, filter, results, () => true);
	const path = 'x.mapping-table.tsv';
	it('ships a runnable query with a set, side and family, preserving quoted family identities', () => {
		const recipe = SHIPPED_RECIPES.find(r => String(r.recipe) === 'mappings-by-family');
		expect((recipe?.query as { params?: unknown })?.params).toMatchObject({ mapping_set: { kind: 'mapping' }, group_side: { default: 'target' }, family: { default: '' } });
		const family = 'b:Test "X"';
		const base = load(renderRecipeTemplate('mappings-by-family', { mapping_set: id, group_side: 'target', family })!) as import('obsidian').BasesConfigFile;
		expect(familyFilter(base, base.views![0].name)).toEqual({ ...filter, family });
		base.views![0].filters = 'extra';
		expect(familyFilter(base, base.views![0].name)).toBeUndefined();
	});
	it('does not mistake a nested custom filter for just the selected set', () => {
		const base = load(renderRecipeTemplate('mappings-by-family', { mapping_set: id, group_side: 'target', family: '' })!) as import('obsidian').BasesConfigFile;
		base.filters = { and: [{ and: [`note._crosswalker.import_set.id == "${id}"`, 'extra'] }, 'kind == "crosswalk-edge"'] };
		expect(familyFilter(base, base.views![0].name)).toBeUndefined();
	});
	it('counts the whole answer but keeps only one page in the DOM', async () => {
		const large = Array.from({ length: 10_000 }, (_, i) => ({ ...claims[1], subject_id: `a:${i}` }));
		const app = vault({}, [...concepts, ...large]);
		const root = element();
		renderFamilyMappings(app, root, filter, await query(app, large));
		expect(root.textContent).toContain('10,000 mappings, 10,000 source controls, 1 target control');
		expect(root.querySelectorAll('tbody tr')).toHaveLength(100);
		root.querySelectorAll('button')[1].click();
		expect(root.querySelectorAll('tbody tr')).toHaveLength(100);
		expect(root.querySelector('tbody td')?.textContent).toContain('a:100');
	});
	it('reports ungrouped targets instead of treating an unresolved note as a negative answer', async () => {
		const result = await query(vault({}, [...concepts, ...claims, { ...claims[1], object_id: 'b:missing' }]));
		expect(result.message).toContain('1 mapping without a known target family');
	});
	it('returns identical ordered claims, scores, reviews, missing links and explicit negations in both forms', async () => {
		const notes = await query(vault({}, [...concepts, ...claims]), claims);
		const rows = await query(vault({ [path]: table(claims) }, concepts), []);
		expect(rows).toEqual(notes);
		expect(rows.groups).toEqual([{ id: 'b:AC', label: 'Access (b:AC)' }, { id: 'b:AU', label: 'AU (b)' }]);
		expect(rows.rows).toMatchObject([
			{ source: { id: 'a:1', path: '0.md' }, relationship: 'is equivalent to', target: { id: 'b:1', title: 'Blue' }, confidence: '0.7', review: 'proposed' },
			{ source: { id: 'a:missing' }, relationship: 'is narrower than', target: { id: 'b:2' }, review: 'approved' },
		]);
		expect(rows.rows[1].source.path).toBeUndefined();
		expect(rows.negated).toHaveLength(1);
		const repeated = await query(vault({ [path]: table([...claims, { ...claims[1], predicate_id: 'intersects_with' }]) }, concepts));
		expect(repeated.rows.map(row => row.relationship)).toEqual(['is equivalent to', 'overlaps', 'is narrower than']);
	});
	it('groups by either side without reversing the assertion; flat notes do not invent groups', async () => {
		const result = await familyQuery(vault({}, [...concepts, ...claims]), { ...filter, side: 'source', family: 'a:First' }, undefined, () => true);
		expect(result.rows.map(row => row.target.id)).toEqual(['b:1']);
		const flat = await query(vault({}, [{ curie: 'b:1', title: 'AC family' }, ...claims]));
		expect(flat.groups).toEqual([]);
		expect(flat.message).toContain('This family is no longer in the vault. Reopen the query picker to choose another.');
	});
	it('keeps the negated page across relevant changes without reading the table on unrelated edits', async () => {
		const denied = Array.from({ length: 101 }, (_, i) => ({ ...claims[2], subject_id: `a:${i}` }));
		const app = vault({ [path]: table([claims[1], ...denied]) }, concepts);
		const on = jest.fn();
		app.metadataCache.on = on;
		const config = load(renderRecipeTemplate('mappings-by-family', { mapping_set: id, group_side: 'target', family: 'b:AC' })!) as { views: { name: string; family: string }[] };
		const root = element();
		document.body.appendChild(root);
		const view = buildCrosswalkerPivotViewFactory({ app }, 'families')({
			query: { getSerializable: () => config }, viewName: config.views[0].name, entries: [],
		}, root);
		jest.useFakeTimers();
		try {
			view.onload();
			view.onDataUpdated();
			await jest.advanceTimersByTimeAsync(200);
			root.querySelector('button')!.click();
			root.querySelectorAll('button')[2].click();
			expect(root.textContent).toContain('Rows 101 to 101');
			const changed = on.mock.calls.find(([event]) => event === 'changed')![1];
			changed(new TFile('other.md'), '', { frontmatter: { title: 'Other' } });
			on.mock.calls.find(([event]) => event === 'deleted')![1](new TFile('other.md'), {});
			view.onDataUpdated(); // Bases can notify again with the same empty note result.
			await jest.advanceTimersByTimeAsync(200);
			expect(app.vault.read).toHaveBeenCalledTimes(1);
			expect(root.textContent).toContain('Rows 101 to 101');
			changed(new TFile('2.md'), '', { frontmatter: concepts[2] });
			await jest.advanceTimersByTimeAsync(200);
			expect(app.vault.read).toHaveBeenCalledTimes(2);
			expect(root.textContent).toContain('Negated mappings only');
			expect(root.textContent).toContain('Rows 101 to 101');
			config.views[0].family = '';
			view.onDataUpdated();
			await jest.advanceTimersByTimeAsync(200);
			expect(root.textContent).toContain('Show negated mappings');
			expect(root.textContent).not.toContain('Rows 101');
		} finally { view.onunload(); root.remove(); jest.useRealTimers(); }
	});
	it('retries the selected family automatically once indexing resolves', async () => {
		const app = vault({}, [...concepts, ...claims]);
		const cached = app.metadataCache.getFileCache;
		const on = jest.fn().mockReturnValue({});
		Object.assign(app.metadataCache, { getFileCache: () => null, on, offref: jest.fn() });
		const recipe = buildLoadedRecipe(SHIPPED_RECIPES.find(r => r.recipe === 'mappings-by-family')!, 'shipped', 'shipped:mappings-by-family');
		const editor = renderParameterEditor(element(), recipe, { family: 'b:AC' }, { app,
			loadChoices: async () => ({ state: 'ready', options: [{ id, label: 'Mappings' }], preselect: id }) });
		await tick();
		expect(editor.isComplete()).toBe(false);
		expect(on).toHaveBeenCalledWith('resolved', expect.any(Function));
		app.metadataCache.getFileCache = cached;
		on.mock.calls[0][1]();
		await tick();
		expect(editor.isComplete()).toBe(true);
		expect(editor.getValues()).toMatchObject({ mapping_set: id, family: 'b:AC' });
		expect(app.metadataCache.offref).toHaveBeenCalledTimes(1);
	});
	it('explains duplicate framework copies rather than suggesting another import', async () => {
		const app = vault({}, [...concepts, ...concepts, ...claims]);
		const result = await familyQuery(app, { ...filter, family: '' }, undefined, () => true);
		const root = element();
		renderFamilyMappings(app, root, { ...filter, family: '' }, result);
		expect(root.textContent).toContain('These controls exist in more than one imported copy of the framework, so they cannot be grouped.');
		expect(root.textContent).not.toContain('import a framework with a hierarchy');
		expect(result.duplicates).toBe(4); // target framework only
	});
	it('offers standalone techniques alongside parent techniques and counts only positive ungrouped mappings', async () => {
		const notes = [{ curie: 'attack:T1190' }, { curie: 'attack:T1059' }, { curie: 'attack:T1059.001', parent_curie: 'attack:T1059' },
			{ curie: 'attack:hub/_root', kind: 'hub' }, { curie: 'attack:facet/X', kind: 'facet' }, { curie: 'flat:1' }];
		const edges = ['attack:T1190', 'attack:T1059.001', 'attack:missing', 'flat:1'].map((object_id, i) => ({ ...claims[i], object_id }));
		const result = await familyQuery(vault({}, [...notes, ...edges]), { ...filter, family: 'attack:T1190' }, edges, () => true);
		expect(result.groups.map(g => g.id)).toEqual(['attack:T1059', 'attack:T1190']);
		expect(result.rows).toHaveLength(1);
		expect(result.message).toContain('1 mapping without a known target family');
	});
	it('distinguishes lag, missing sets, empty sets, conflicting forms, conversions and partial tables', async () => {
		const lag = vault({}, claims);
		lag.metadataCache.getFileCache = () => null;
		expect((await query(lag)).message).toMatch(/indexing/i);
		expect((await query(vault({}, claims), [])).message).toMatch(/indexing/i);
		expect((await query(vault({}))).message).toMatch(/not found/i);
		expect((await query(vault({ [path]: table([]) }))).message).toMatch(/empty/i);
		expect((await query(vault({ [path]: table(claims) }, claims))).message).toMatch(/both notes and a table/i);
		const marker = { format: 'crosswalker-conversion-v1', import_set: id, from: 'notes', to: 'table', phase: 'writing', target_path: path,
			source_count: 4, started_at: '2026-01-01T00:00:00Z', plugin_version: '1.0.0' };
		const converting = await query(vault({ [path]: table([]), [`${id}.converting.json`]: JSON.stringify(marker) }, [...concepts, ...claims]));
		expect(converting.message).toMatch(/conversion/i);
		expect(converting.rows).toHaveLength(2);
		const partial = await query(vault({ [path]: table(claims).replace('\ta:missing\t', '\t\t') }, concepts));
		expect(partial.message).toMatch(/incomplete/i);
		expect(partial.rows).toHaveLength(1);
	});
});
