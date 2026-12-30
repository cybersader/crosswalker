import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { importMappings, openVaultFile, readPivot, removeFixtures } from './helpers/acceptance-vault';
import { renderRecipeTemplate } from '../../src/views/recipe-templates';
import { captureThemes } from './helpers/capture-themes';
import { importRows, root } from './helpers/flagship-vault';
import { requireFrontmatterIndexed } from './helpers/vault-readiness';

const host = `${root}/Review.md`;
const folder = (slug: string) => `_crosswalker/queries/${slug}`;
const matrix = 'mapping-coverage-matrix';
const evidence = 'evidence-for-a-control';
const native = 'framework-hierarchy';
const family = 'mappings-to-a-family';
const queries = [matrix, evidence, native, family];
const picker = '.crosswalker-embed-modal .crosswalker-browse-row';
const preview = '.workspace-leaf.mod-active .markdown-preview-view';

// Start with real imports and saved views. Each test exercises the snapshot
// command, not a second trip through the separate query creation wizard.
async function createQuery(slug: string, recipe: string, params: Record<string, unknown>, shape = 'table') {
	const path = folder(slug);
	const settings = { slug, recipe, shape, params, query_id: `q-2026-12-30-${String(queries.indexOf(slug) + 1).padStart(8, '0')}`,
		view_file: `${path}/view.base`, schema_version: 2, generated_at: new Date().toISOString() };
	await browser.executeObsidian(async ({ app }, { path, settings, yaml }) => {
		await app.vault.createFolder(path);
		await app.vault.create(settings.view_file, yaml);
		await app.vault.create(`${path}/index.md`, `---\ncrosswalker_query: ${JSON.stringify(settings)}\n---\n`);
	}, { path, settings, yaml: renderRecipeTemplate(recipe, params)! });
	await requireFrontmatterIndexed({ pathPrefixes: `${path}/index.md`, requireKeys: ['crosswalker_query'] });
	await openVaultFile(settings.view_file);
}

async function setId(prefix: string): Promise<string> {
	return browser.executeObsidian(({ app }, prefix) => {
		const file = app.vault.getMarkdownFiles().find(file => file.path.startsWith(prefix))!;
		return app.metadataCache.getFileCache(file)!.frontmatter!._crosswalker.import_set.id;
	}, prefix);
}

async function choose(slug: string) {
	await browser.executeObsidianCommand('crosswalker:materialize-query');
	await browser.$(picker).waitForDisplayed();
	await browser.$(`${picker}[aria-label="Save snapshot: ${slug}"]`).click();
}

async function saved(slug: string, previous = '') {
	const path = await browser.waitUntil(() => browser.executeObsidian(({ app }, prefix, previous) => {
		const path = app.workspace.getActiveFile()?.path;
		return path && path !== previous && path.startsWith(prefix) ? path : false;
	}, `${folder(slug)}/snapshots/`, previous), { timeout: 20_000, timeoutMsg: `No new snapshot of ${slug} opened` });
	await browser.$(`${preview} table`).waitForDisplayed();
	return { path, text: await browser.executeObsidian(({ app }, path) => app.vault.adapter.read(path), path) };
}

async function cells(selector: string) {
	return browser.execute(selector => Array.from(document.querySelectorAll(`${selector} table tr`), row =>
		Array.from(row.children, cell => cell.textContent)), selector);
}

async function expectLocalClock(text: string) {
	const utc = /^saved_at: "([^"]+)"$/m.exec(text)![1];
	const date = await browser.execute(stamp => {
		const at = new Date(stamp);
		const zone = at.toTimeString().match(/GMT([+-]\d\d)(\d\d)/)!;
		const day = [at.getFullYear(), at.getMonth() + 1, at.getDate()].map(n => String(n).padStart(2, '0')).join('-');
		return `${day} ${at.toTimeString().slice(0, 8)} (UTC${zone[1]}:${zone[2]})`;
	}, utc);
	expect(text).toContain(`Saved ${date} from`);
}

async function countSnapshots() {
	return browser.executeObsidian(({ app }) => app.vault.getMarkdownFiles().filter(file => file.path.includes('/snapshots/')).length);
}

describe('Save query results on request', () => {
	before(async () => {
		await browser.executeObsidian(async ({ app }, { root, host }) => {
			app.workspace.leftSplit.collapse();
			await app.vault.createFolder(root);
			await app.vault.create(host, `# Review\n![[mapping-coverage-matrix/view.base]]\n`);
			await app.vault.create(`${root}/Register.md`, '# Register');
		}, { root, host });
		await importRows('links', [{ id: 'Register' }, { id: 'Missing' }], {
			subject: `[[${root}/sky/A1]]`, subject_curie: 'sky:A1', predicate: 'has_evidence', object: `[[${root}/{id}]]`,
			coverage: 'full', status: 'approved', reviewer: 'Review team', review_date: new Date().toISOString().slice(0, 10), expires_at: '2999-01-01',
		});
		await importRows('sky', [{ id: 'A1', family: 'A', title: 'Blue' }, { id: 'A2', family: 'A', title: 'Green' }]);
		await importMappings(`${root}/Mappings`, ['sky:A1\tskos:exactMatch\tland:X\t1', 'sky:A2\tskos:broadMatch\tland:Y\t0.8', 'sky:A2\tskos:relatedMatch\tland:Z\t0.2']);
	});
	after(async () => removeFixtures(root, ...queries.map(folder)));

	it('opens a dated note with the same rows, counts and gaps as the live matrix', async () => {
		await createQuery(matrix, 'nist-csf-coverage-matrix', { mapping_set: await setId(`${root}/Mappings/`), confidence_threshold: 0.7 }, 'pivot');
		const grid = await readPivot();
		expect(grid.columns).toEqual(['land:X', 'land:Y']);
		await choose(matrix);
		const first = await saved(matrix);
		await expectLocalClock(first.text);
		expect(first.text).toContain('do_not_edit: true');
		expect(first.text).toContain('materialized: true');
		expect(await cells(preview)).toEqual([['Source', ...grid.columns], ...grid.rows.map(row => row.map(cell => cell ?? '–'))]);
		await captureThemes('snapshot-matrix');
		await choose(matrix);
		const next = await saved(matrix, first.path);
		expect(next.path).not.toBe(first.path);
		expect(await browser.executeObsidian(({ app }, path) => app.vault.adapter.read(path), first.path)).toBe(first.text);
	});

	it('saves the checked evidence rows in order, including the reason a missing document does not count', async () => {
		await createQuery(evidence, 'evidence-for-control', { control: 'sky:A1' });
		const live = '.workspace-leaf.mod-active .crosswalker-control-evidence';
		await browser.$(`${live} tbody td`).waitForDisplayed({ timeout: 20_000 });
		const expected = await cells(live);
		expect(expected).toHaveLength(3);
		await choose(evidence);
		const result = await saved(evidence);
		await expectLocalClock(result.text);
		expect(result.text).toContain('1 of 2 links counts');
		expect(result.text).toContain('**Yes. No approval baseline recorded.** Re-approve this link to record the baseline.');
		expect(result.text).toContain('It may have been deleted, moved or renamed.');
		expect(expected.slice(1).map(row => row[0])).toEqual(['Register', 'Missing']);
		expected[1][0] = `${root}/Register.md`;
		expected[2][0] = `${root}/Missing`;
		expect(await cells(preview)).toEqual(expected);
		await browser.execute(selector => document.querySelector(`${selector} table`)!.scrollIntoView({ block: 'center' }), preview);
		await captureThemes('snapshot-evidence');
		await requireFrontmatterIndexed({ pathPrefixes: result.path, requireKeys: ['do_not_edit'] });
		expect(await browser.executeObsidian(({ app }, path) => app.metadataCache.getFileCache(app.vault.getFileByPath(path)!)?.links ?? [], result.path)).toEqual([]);
	});

	it('selects the active saved view even when another query is newer, and cancel writes nothing', async () => {
		await openVaultFile(`${folder(matrix)}/view.base`);
		await readPivot();
		await browser.executeObsidianCommand('crosswalker:materialize-query');
		await browser.$(picker).waitForDisplayed();
		expect(await browser.$(picker).getAttribute('aria-label')).toBe(`Save snapshot: ${matrix}`);
		await captureThemes('snapshot-picker');
		await browser.keys('Escape');
		await openVaultFile(host);
		await browser.executeObsidianCommand('crosswalker:materialize-query');
		await browser.$(picker).waitForDisplayed();
		expect(await browser.$(picker).getText()).toContain('Current query: Mapping coverage matrix');
		await browser.keys('Escape');
		expect(await countSnapshots()).toBe(3);
	});

	it('does not save when a vault document lookup fails', async () => {
		const before = await countSnapshots();
		await browser.executeObsidian(({ app }, path) => {
			const cache = app.metadataCache;
			const original = cache.getFirstLinkpathDest;
			Object.assign(window, { restoreLookup: () => { cache.getFirstLinkpathDest = original; } });
			cache.getFirstLinkpathDest = (link, source) => {
				if (link === path) throw new Error('Temporary vault lookup failure');
				return original.call(cache, link, source);
			};
		}, `${root}/Register`);
		try {
			await choose(evidence);
			await browser.waitUntil(() => browser.execute(() => document.body.innerText.includes('Wait for the vault to finish loading')));
			expect(await countSnapshots()).toBe(before);
			await browser.keys('Escape');
		} finally {
			await browser.execute(() => {
				const host = window as Window & { restoreLookup?: () => void };
				host.restoreLookup?.();
				delete host.restoreLookup;
			});
		}
	});

	it('explains a changed view and saves after running the recommended refresh command', async () => {
		const path = `${folder(matrix)}/view.base`;
		const before = await countSnapshots();
		await browser.executeObsidian(async ({ app }, path) => {
			const file = app.vault.getFileByPath(path)!;
			await app.vault.modify(file, (await app.vault.read(file)).replace('>= 0.7', '>= 0.5'));
		}, path);
		await choose(matrix);
		await browser.waitUntil(() => browser.execute(() => document.body.innerText.includes('replaces manual changes to view.base')));
		expect(await countSnapshots()).toBe(before);
		await browser.keys('Escape');
		await browser.executeObsidianCommand('crosswalker:refresh-query-views');
		await browser.waitUntil(() => browser.executeObsidian(async ({ app }, path) => (await app.vault.adapter.read(path)).includes('>= 0.7'), path));
		await choose(matrix);
		expect((await saved(matrix)).text).toContain('Minimum confidence: 0.7.');
		expect(await countSnapshots()).toBe(before + 1);
	});

	it('refuses a native table without writing and verifies the Bases clipboard alternative', async () => {
		await createQuery(native, 'skos-hierarchy-narrower', { framework_set: await setId(`${root}/sky/`) });
		await browser.$('.workspace-leaf.mod-active .bases-tbody .bases-tr').waitForDisplayed();
		await choose(native);
		await browser.waitUntil(() => browser.execute(() => document.body.innerText.includes('Obsidian calculates this view')));
		await captureThemes('snapshot-refusal');
		expect(await browser.executeObsidian(({ app }, path) => app.vault.adapter.exists(path), `${folder(native)}/snapshots`)).toBe(false);
		await browser.keys('Escape');
		await browser.executeObsidianCommand('bases:copy-table');
		await browser.waitUntil(() => browser.execute(async () => {
			const text = await navigator.clipboard.readText();
			return text.includes('A1') && text.includes('A2');
		}), { timeoutMsg: 'The native table command did not copy both controls' });
	});

	it('reopens every family row as ordinary Markdown with Crosswalker disabled', async () => {
		await createQuery(family, 'mappings-by-family', { mapping_set: await setId(`${root}/Mappings/`), group_side: 'target', family: '' });
		const live = '.workspace-leaf.mod-active .crosswalker-family-view';
		await browser.$(`${live} tbody td`).waitForDisplayed({ timeout: 20_000 });
		const expected = await cells(live);
		expect(expected).toHaveLength(4);
		await choose(family);
		const result = await saved(family);
		expect(await cells(preview)).toEqual(expected);
		await openVaultFile(`${root}/Register.md`);
		await browser.executeObsidian(async ({ app }) => {
			// @ts-expect-error Host plugin registry in the disposable vault.
			await app.plugins.disablePlugin('crosswalker');
		});
		try {
			await browser.executeObsidian(async ({ app }, path) => {
				await app.workspace.getLeaf(false).openFile(app.vault.getFileByPath(path)!, { state: { mode: 'preview' }, active: true });
			}, result.path);
			await browser.$(`${preview} tbody td`).waitForDisplayed();
			expect(await cells(preview)).toEqual(expected);
		} finally {
			await browser.executeObsidian(async ({ app }) => {
				// @ts-expect-error Host plugin registry in the disposable vault.
				await app.plugins.enablePlugin('crosswalker');
			});
		}
	});
});
