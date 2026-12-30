/**
 * visual-controls-by-family.spec.ts — real-Obsidian verification and theme
 * screenshots for issue #216:
 *   1. Controls by family matches exact and delimited prefixes (AC, AC-1)
 *      in real Obsidian Bases without matching ACX or AU.
 *   2. Choosing a framework whose notes have no `family` property (even when
 *      organized into family folders) shows a clear warning before creating
 *      the view and disables Apply when a family filter is entered.
 *
 * Screenshots land in test-screenshots/controls-by-family-*.png.
 */

import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { openVaultFile, removeFixtures } from './helpers/acceptance-vault';
import { requireFrontmatterIndexed } from './helpers/vault-readiness';

const OUT = path.resolve('test-screenshots');
const ROOT = 'FamilyFilterTest';
const HOST = `${ROOT}/Review.md`;
const QUERIES = '_crosswalker/queries';
const QUERY_SLUG = 'controls-by-family';

const setTheme = (theme: 'light' | 'dark') => browser.executeObsidian((_obs, name) => {
	document.body.classList.remove('theme-light', 'theme-dark');
	document.body.classList.add(`theme-${name}`);
}, theme);

async function closePicker(): Promise<void> {
	await browser.executeObsidian(() => {
		const modal = document.querySelector('.crosswalker-recipe-picker-modal');
		modal?.querySelector<HTMLElement>('.modal-close-button')?.click();
	});
	await browser.pause(200);
}

describe('Visual — controls by family prefix and missing-property warning (#216)', function () {
	this.timeout(120_000);

	before(async () => {
		mkdirSync(OUT, { recursive: true });
		const setup = await browser.executeObsidian(async ({ app }, root) => {
			// @ts-expect-error Internal registry of loaded community plugins.
			const plugin = app.plugins.plugins.crosswalker;

			// 1. Framework with the capitalized `Family` key used by the command line: AC, AC-1, ACX, AU.
			const familyRows = [
				{ id: 'AC-0', Family: 'AC', title: 'Base access control' },
				{ id: 'AC-1', Family: 'AC-1', title: 'Access policy sub-family' },
				{ id: 'ACX-1', Family: 'ACX', title: 'Unrelated similar prefix' },
				{ id: 'AU-1', Family: 'AU', title: 'Audit logging' },
			];
			const withFamilyOutput = { basePath: `${root}/WithFamily`, overwriteMode: 'replace', createFolders: true };
			const withFamily = await plugin.runImport(
				{ columns: Object.keys(familyRows[0]), rows: familyRows, rowCount: familyRows.length, source: { type: 'csv' }, headerRow: 0 },
				{
					name: 'with-family-demo',
					version: '1.0',
					source: { type: 'csv' },
					transforms: {},
					output: withFamilyOutput,
					mapping: {
						hierarchy: [],
						frontmatter: Object.keys(familyRows[0]).map((column) => ({ column, key: column })),
						filename: { template: '{id}', sanitize: true },
						body: [],
						links: [],
					},
				},
				{ ...withFamilyOutput, sourceFileName: 'with-family-demo.csv', configId: 'with-family-demo' },
			);

			// 2. Framework WITHOUT `family` property: family exists only as folder level.
			const folderOnlyRows = [
				{ id: 'FO-1', folder_family: 'AC', title: 'Folder-only access control' },
				{ id: 'FO-2', folder_family: 'AU', title: 'Folder-only audit control' },
			];
			const folderOnlyOutput = { basePath: `${root}/FolderOnly`, overwriteMode: 'replace', createFolders: true };
			const folderOnly = await plugin.runImport(
				{ columns: Object.keys(folderOnlyRows[0]), rows: folderOnlyRows, rowCount: folderOnlyRows.length, source: { type: 'csv' }, headerRow: 0 },
				{
					name: 'folder-only-demo',
					version: '1.0',
					source: { type: 'csv' },
					transforms: {},
					output: folderOnlyOutput,
					mapping: {
						hierarchy: [{ column: 'folder_family', level: 1 }],
						frontmatter: [
							{ column: 'id', key: 'id' },
							{ column: 'title', key: 'title' },
						],
						filename: { template: '{id}', sanitize: true },
						body: [],
						links: [],
					},
				},
				{ ...folderOnlyOutput, sourceFileName: 'folder-only-demo.csv', configId: 'folder-only-demo' },
			);

			if (!app.vault.getAbstractFileByPath(`${root}/Review.md`)) {
				await app.vault.create(`${root}/Review.md`, '# Family filter review\n');
			}
			return {
				withFamilyOk: withFamily.success && withFamily.errors.length === 0,
				folderOnlyOk: folderOnly.success && folderOnly.errors.length === 0,
			};
		}, ROOT);

		expect(setup).toEqual({ withFamilyOk: true, folderOnlyOk: true });
		await requireFrontmatterIndexed({ pathPrefixes: `${ROOT}/WithFamily`, expectedCount: 4, requireKeys: ['_crosswalker', 'Family', 'id'] });
		await requireFrontmatterIndexed({ pathPrefixes: `${ROOT}/FolderOnly`, expectedCount: 2, requireKeys: ['_crosswalker', 'id'] });
	});

	after(async () => {
		await closePicker();
		await setTheme('light');
		await removeFixtures(ROOT, `${QUERIES}/${QUERY_SLUG}`);
	});

	it('warns before creating a view for a folder-only import and filters prefixes accurately in Bases', async () => {
		await openVaultFile(HOST);
		await browser.executeObsidianCommand('crosswalker:insert-query-into-note');
		await browser.waitUntil(() => browser.execute(() => {
			const card = Array.from(document.querySelectorAll('.crosswalker-recipe-card'))
				.find((el) => el.querySelector('.crosswalker-card-title')?.textContent === 'Controls by family');
			const configure = card?.querySelector<HTMLButtonElement>('.crosswalker-card-header button');
			configure?.click();
			return Boolean(configure);
		}), { timeout: 10_000, timeoutMsg: 'Missing Controls by family card' });

		const select = browser.$('.crosswalker-param-editor select');
		await select.waitForDisplayed({ timeout: 10_000 });

		// 1. Select the FolderOnly framework (no `family` frontmatter property).
		await browser.execute(() => {
			const sel = document.querySelector<HTMLSelectElement>('.crosswalker-param-editor select')!;
			const opt = Array.from(sel.options).find((o) => o.textContent?.toLowerCase().includes('folder-only') || o.textContent?.includes('FolderOnly'));
			if (!opt) throw new Error(`FolderOnly option not found in: ${Array.from(sel.options).map((o) => o.textContent).join(', ')}`);
			sel.value = opt.value;
			sel.dispatchEvent(new Event('change', { bubbles: true }));
		});

		const notice = browser.$('.crosswalker-family-filter-notice');
		await notice.waitForDisplayed({ timeout: 10_000 });
		const warningBlank = await notice.getText();
		expect(warningBlank).toMatch(/family property/i);
		expect(warningBlank).toMatch(/Leave the family filter blank/i);

		// Typing a filter disables Apply so no unexplained empty view is created.
		const filterInput = browser.$('.crosswalker-param-editor input[type="text"]');
		await filterInput.setValue('AC');
		const apply = browser.$('.crosswalker-recipe-card .crosswalker-insert-row button');
		expect(await apply.isEnabled()).toBe(false);
		expect(await notice.getText()).toMatch(/Clear the family filter/i);

		for (const theme of ['light', 'dark'] as const) {
			await setTheme(theme);
			await browser.pause(250);
			await browser.saveScreenshot(path.join(OUT, `controls-by-family-warning-${theme}.png`));
		}

		// 2. Switch to the WithFamily framework (has AC, AC-1, ACX, AU) and apply with prefix "AC".
		await browser.execute(() => {
			const sel = document.querySelector<HTMLSelectElement>('.crosswalker-param-editor select')!;
			const opt = Array.from(sel.options).find((o) => o.textContent?.toLowerCase().includes('with-family') || o.textContent?.includes('WithFamily'));
			if (!opt) throw new Error(`WithFamily option not found in: ${Array.from(sel.options).map((o) => o.textContent).join(', ')}`);
			sel.value = opt.value;
			sel.dispatchEvent(new Event('change', { bubbles: true }));
		});

		await apply.waitForEnabled({ timeout: 10_000 });
		expect(await notice.isDisplayed()).toBe(false);
		await apply.click();

		const viewPath = `${QUERIES}/${QUERY_SLUG}/view.base`;
		await browser.waitUntil(() => browser.executeObsidian(({ app, obsidian }, slug) =>
			app.workspace.getActiveViewOfType(obsidian.MarkdownView)?.editor.getValue().includes(`![[${slug}/view.base]]`), QUERY_SLUG),
		{ timeout: 10_000, timeoutMsg: 'Controls by family embed was not inserted' });
		await requireFrontmatterIndexed({ pathPrefixes: `${QUERIES}/${QUERY_SLUG}/index.md`, requireKeys: ['crosswalker_query'] });
		await openVaultFile(viewPath);

		const rowSelector = '.workspace-leaf.mod-active .bases-view[data-view-type="list"] .bases-list-item';
		await browser.$(rowSelector).waitForDisplayed({ timeout: 15_000 });
		const rendered = await browser.execute((sel) => Array.from(document.querySelectorAll(sel), (row) =>
			Array.from(row.querySelectorAll<HTMLElement>('.bases-rendered-value'), (el) => el.innerText.trim())), rowSelector);

		// Real Obsidian Bases must include AC and AC-1, and exclude ACX and AU.
		expect(rendered.sort()).toEqual([['AC-0', 'AC', 'AC-0'], ['AC-1', 'AC-1', 'AC-1']]);

		for (const theme of ['light', 'dark'] as const) {
			await setTheme(theme);
			await browser.pause(250);
			await browser.saveScreenshot(path.join(OUT, `controls-by-family-results-${theme}.png`));
		}
	});
});
