import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { importMappings, openVaultFile, readPivot, removeFixtures } from './helpers/acceptance-vault';
import { captureThemes } from './helpers/capture-themes';
import { matrixLoading, observePivot, stopObservingPivot } from './helpers/pivot-observation';
import { requireFrontmatterIndexed } from './helpers/vault-readiness';

const root = 'TablePivot';
const host = `${root}/Review.md`;
const query = '_crosswalker/queries/mapping-coverage-matrix';
const view = `${query}/view.base`;
const grid = '.workspace-leaf.mod-active .crosswalker-pivot-grid';
const mappings = [
	'demo-a:AC-2\tskos:exactMatch\tdemo-b:X\t1',
	'demo-a:AC-3\tskos:exactMatch\tdemo-b:X\t1',
	'demo-a:AC-3\tskos:exactMatch\tdemo-b:Y\t1',
];

async function createMatrix(form: 'notes' | 'table', rows: string[]) {
	await importMappings(`${root}/Maps`, rows, form);
	await browser.executeObsidian(async ({ app }, host) => { await app.vault.create(host, '# Review\n'); }, host);
	await openVaultFile(host);
	await browser.executeObsidianCommand('crosswalker:insert-query-into-note');
	await browser.waitUntil(() => browser.execute(() => {
		const card = Array.from(document.querySelectorAll('.crosswalker-recipe-card'))
			.find(el => el.querySelector('.crosswalker-card-title')?.textContent === 'Mapping coverage matrix');
		const configure = card?.querySelector<HTMLButtonElement>('.crosswalker-card-header button');
		configure?.click();
		return !!configure;
	}), { timeout: 10_000 });
	const apply = browser.$('.crosswalker-recipe-card .crosswalker-insert-row button');
	await apply.waitForEnabled({ timeout: 10_000 });
	await apply.click();
	await browser.waitUntil(() => browser.executeObsidian(({ app, obsidian }) =>
		app.workspace.getActiveViewOfType(obsidian.MarkdownView)?.editor.getValue().includes('![[mapping-coverage-matrix/view.base]]')));
	await requireFrontmatterIndexed({ pathPrefixes: `${query}/index.md`, requireKeys: ['crosswalker_query'] });
	await openVaultFile(view);
}

async function expectCells(first: string) {
	await browser.waitUntil(() => browser.execute((selector, first) =>
		document.querySelectorAll(`${selector} tbody td`).length === 4 && document.querySelector(`${selector} tbody td`)?.textContent === first, grid, first), { timeout: 10_000 });
	expect(await readPivot()).toEqual({
		columns: ['demo-b:X', 'demo-b:Y'],
		rows: [['demo-a:AC-2', first, null], ['demo-a:AC-3', '1', '1']],
	});
}

async function expectMessage(text: string) {
	await browser.waitUntil(() => browser.execute((selector, text) =>
		document.querySelector(`${selector} .crosswalker-pivot-empty`)?.textContent?.trim() === text, grid, text),
	{ timeout: 10_000, timeoutMsg: `Expected matrix message: ${text}` });
	const message = await browser.$(grid).getText();
	expect(message).toBe(text);
	expect(message).not.toContain('No data for this pivot');
	if (!text.startsWith('No mappings match')) expect(message).not.toContain('No mappings match this query');
	expect(await browser.$(`${grid} .crosswalker-pivot-cell`).isExisting()).toBe(false);
}

async function expectSwitch(filter: string, first: string) {
	const previous = `${root}/Previous.base`;
	await browser.executeObsidian(async ({ app }, { previous, filter }) => {
		await app.vault.create(previous, `filters: '${filter}'\nviews:\n  - type: table\n    name: Previous results\n`);
	}, { previous, filter });
	await openVaultFile(previous);
	await browser.$('.workspace-leaf.mod-active .bases-view[data-view-type="table"] .bases-table-cell').waitForDisplayed();
	await observePivot();
	try {
		await openVaultFile(view);
		await expectCells(first);
	} finally {
		const changes = await stopObservingPivot();
		const settled = await browser.execute(selector => document.querySelector(selector)?.textContent?.trim(), grid);
		// An early Bases update can skip loading. No other message or partial grid may precede the answer.
		const visible = changes.map(c => c.text).filter(Boolean);
		expect([[settled], [matrixLoading, settled]]).toContainEqual(visible);
	}
}

async function overwrite(path: string, text: string) {
	await browser.executeObsidian(async ({ app }, { path, text }) => {
		await app.vault.modify(app.vault.getFileByPath(path)!, text);
	}, { path, text });
}

async function clean() {
	await browser.executeObsidian(({ app }) => { app.workspace.activeLeaf?.detach(); });
	await removeFixtures(root, query);
}

describe('Mapping coverage matrix for a table', () => {
	before(async () => {
		// The shipped matrix groups by target ID, not by framework as in pivot-cells.
		// Two different assertions for X give the same count and explicit gap.
		await createMatrix('table', [...mappings, 'demo-a:AC-2\tskos:broadMatch\tdemo-b:X\t0.8',
			'demo-a:AC-4\tskos:exactMatch\tdemo-b:Z\t0.3']);
	});
	after(clean);

	it('reads the live Bases filter and counts qualifying assertions, including repeated pairs', async () => {
		const runtime = await browser.executeObsidian(({ app, obsidian }) => {
			// The Bases leaf and these controller members are not in the public types.
			const { controller } = app.workspace.activeLeaf!.view as unknown as {
				controller: { viewName?: string; query?: { getSerializable?(): { views: { name: string }[] } } };
			};
			const base = controller.query?.getSerializable?.();
			const selected = base?.views.find(v => v.name === controller.viewName);
			return { version: obsidian.apiVersion, getSerializable: typeof controller.query?.getSerializable,
				viewName: controller.viewName, viewKeys: Object.keys(selected ?? {}).sort() };
		});
		console.log('[table pivot] Bases controller', JSON.stringify(runtime));
		expect(runtime).toMatchObject({ getSerializable: 'function', viewName: 'Mapping coverage matrix',
			viewKeys: expect.arrayContaining(['config', 'name', 'type']) });
		await expectCells('2');
		await captureThemes('matrix-table');
		expect(await browser.$(`${grid} .crosswalker-pivot-footer`).getText()).toBe('2 rows × 2 cols, 4 entries, range 1–2');
	});

	it('updates the open matrix on disk edits and distinguishes an empty table from a filtered one', async () => {
		const { path, original } = await browser.executeObsidian(async ({ app }) => {
			const file = app.vault.getFiles().find(f => f.path.endsWith('.mapping-table.tsv'))!;
			return { path: file.path, original: await app.vault.read(file) };
		});
		const lines = original.replace(/\n$/, '').split('\n');
		const header = lines.slice(0, lines.findIndex(line => line.startsWith('row_id\t')) + 1);
		const rows = lines.slice(header.length);
		const extra = rows.find(line => line.includes('skos:broadMatch'))!;
		const low = rows.find(line => line.includes('demo-a:AC-4'))!;
		expect(rows).toHaveLength(5);
		const reduced = lines.filter(line => line !== extra).join('\n') + '\n';
		try {
			await overwrite(path, reduced);
			await expectCells('1');
			await overwrite(path, reduced + extra + '\n');
			await expectCells('2');
			await overwrite(path, header.join('\n') + '\n');
			await expectMessage('This mapping set is empty. Choose another set or import mappings first.');
			await overwrite(path, [...header, low].join('\n') + '\n');
			await expectMessage('No mappings match this query. Check the confidence threshold and negated mappings.');
		} finally {
			await overwrite(path, original);
		}
		await expectCells('2');
	});

	it('accepts harmless reformatting but refuses an extra filter instead of ignoring it', async () => {
		await browser.executeObsidian(async ({ app, obsidian }, { root, view }) => {
			const base = obsidian.parseYaml(await app.vault.adapter.read(view));
			base.filters.and.reverse();
			await app.vault.create(`${root}/Reordered.base`, obsidian.stringifyYaml(base));
			base.filters.and.push('review_status == "approved"');
			await app.vault.create(`${root}/Custom.base`, obsidian.stringifyYaml(base));
		}, { root, view });
		await openVaultFile(`${root}/Custom.base`);
		await expectMessage('This query has a custom filter that Crosswalker cannot apply to a mapping table. Run “Crosswalker: Explore data: create a query in the current note” to recreate the matrix, or convert the set to notes.');
		await captureThemes('matrix-custom-filter');
		await openVaultFile(`${root}/Reordered.base`);
		await expectCells('2');
	});

	it('never shows a conflict or stale cells when switching from unrelated Bases results', async () => {
		await expectSwitch('file.name == "Review"', '2');
	});
});

describe('A saved mapping matrix across conversion', () => {
	after(clean);
	it('follows the same set through the finish command and never combines the two forms', async () => {
		await createMatrix('notes', mappings);
		await expectCells('1');
		// Even the right set is stale: this previous query returns just one of three notes.
		await expectSwitch('subject_id == "demo-a:AC-2"', '1');
		const fixture = await browser.executeObsidian(async ({ app, obsidian }, { root, view, query }) => {
			const folder = `${root}/Maps`;
			const note = app.vault.getMarkdownFiles().find(f => f.path.startsWith(`${folder}/`) &&
				app.metadataCache.getFileCache(f)?.frontmatter?.subject_id === 'demo-a:AC-2')!;
			const set = app.metadataCache.getFileCache(note)!.frontmatter!._crosswalker.import_set.id;
			const marker = `${folder}/${set}.converting.json`;
			const job = { format: 'crosswalker-conversion-v1', import_set: set, from: 'notes', to: 'table', phase: 'writing',
				target_path: `${folder}/demo-a-to-demo-b.mapping-table.tsv`, source_count: 3,
				started_at: '2026-12-13T00:00:00.000Z', plugin_version: 'e2e' };
			// Resume validates the exact on-disk marker, including whitespace.
			await app.vault.create(marker, JSON.stringify(job, null, 2) + '\n');
			return { marker, job, note: note.path, text: await app.vault.read(note),
				saved: obsidian.parseYaml(await app.vault.adapter.read(view)), index: await app.vault.adapter.read(`${query}/index.md`) };
		}, { root, view, query });
		await browser.executeObsidianCommand('crosswalker:finish-mapping-conversions');
		await browser.waitUntil(() => browser.executeObsidian(({ app }, f) => !!app.vault.getFileByPath(f.job.target_path)
			&& !app.vault.getFileByPath(f.marker) && !app.vault.getFileByPath(f.note), fixture), { timeout: 20_000 });
		await openVaultFile(host);
		await openVaultFile(view);
		await expectCells('1');
		// Bases may normalize quotes and remove YAML comments on close. Compare
		// the full parsed view and the canonical saved query (including its ID).
		expect(await browser.executeObsidian(async ({ app, obsidian }, view) =>
			obsidian.parseYaml(await app.vault.adapter.read(view)), view)).toEqual(fixture.saved);
		expect(await browser.executeObsidian(({ app }, query) => app.vault.adapter.read(`${query}/index.md`), query)).toBe(fixture.index);
		// Simulate a verified target with a source note still awaiting retirement.
		await browser.executeObsidian(async ({ app }, f) => {
			await app.vault.create(f.marker, '{');
			await app.vault.create(f.note, f.text);
		}, fixture);
		await requireFrontmatterIndexed({ pathPrefixes: fixture.note, requireKeys: ['_crosswalker'] });
		await expectMessage('Cannot verify the mapping conversion. Finish interrupted mapping conversions, then reopen the query.');
		await overwrite(fixture.marker, JSON.stringify({ ...fixture.job, phase: 'retiring' }));
		await expectCells('1');
	});
});
