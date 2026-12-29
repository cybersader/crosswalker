import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { createQuery, importMappings, removeFixtures } from './helpers/acceptance-vault';
import { captureThemes } from './helpers/capture-themes';

const root = 'PivotSizeLimit';
const host = `${root}/Review.md`;
const query = '_crosswalker/queries/mapping-coverage-matrix';
const grid = '.workspace-leaf.mod-active .crosswalker-pivot-grid';

describe('Pivot size limit message in Obsidian', () => {
	after(async () => {
		await browser.executeObsidian(({ app }) => { app.workspace.activeLeaf?.detach(); });
		await removeFixtures(root, query);
	});

	it('shows the actionable size limit message without rendering cells for a 1,000 x 1,000 sparse matrix', async () => {
		const rows = Array.from({ length: 1_000 }, (_, i) => `demo-a:C-${i}\tskos:exactMatch\tdemo-b:T-${i}\t1`);
		await importMappings(`${root}/Maps`, rows, 'table', 'urn:example:pivot-size-limit');
		await browser.executeObsidian(async ({ app }, path) => {
			await app.vault.create(path, '# Pivot size limit check\n');
		}, host);
		await createQuery(host, 'Mapping coverage matrix', 'mapping-coverage-matrix');

		const expected = 'This pivot has 1,000 rows and 1,000 columns (1,000,000 cells), which is over the limit of 250,000 cells. Filter the view or choose another row or column property to narrow it.';
		await browser.waitUntil(() => browser.execute((selector, text) =>
			document.querySelector(`${selector} .crosswalker-pivot-empty`)?.textContent?.trim() === text, grid, expected),
		{ timeout: 15_000, timeoutMsg: `Expected pivot size limit message: ${expected}` });

		expect(await browser.$(`${grid} .crosswalker-pivot-cell`).isExisting()).toBe(false);
		expect(await browser.$(`${grid} .crosswalker-pivot-empty`).getText()).toBe(expected);
		await captureThemes('pivot-size-limit');
	});
});
