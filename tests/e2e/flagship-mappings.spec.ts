import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { createQuery, importMappings, readPivot, removeFixtures } from './helpers/acceptance-vault';
import { captureThemes } from './helpers/capture-themes';
import { importFrameworks, nativeRows, root, table } from './helpers/flagship-vault';

const mappings = [
	'iso-27001:A.5.15\tskos:exactMatch\tnist-800-53:AC-1\t1\t',
	'iso-27001:A.5.16\tskos:broadMatch\tnist-800-53:AC-2\t0.9\t',
	'iso-27001:A.5.17\tskos:exactMatch\tnist-800-53:AU-1\t1\t',
	'iso-27001:A.5.18\tskos:exactMatch\tnist-800-53:AC-2\t1\tNOT',
];
const host = `${root}/Review.md`;
const density = 'crosswalk-density-by-framework-pair';
const matrix = 'mapping-coverage-matrix';
const columns = ['subject_id', 'predicate_id', 'object_id'];
const acRows = [
	['iso-27001:A.5.15', 'is_equivalent_to', 'nist-800-53:AC-1'],
	['iso-27001:A.5.16', 'is_narrower_than', 'nist-800-53:AC-2'],
];

async function setup(form: 'notes' | 'table') {
	await importFrameworks();
	await importMappings(`${root}/Maps`, mappings, form, 'urn:example:iso-nist', ['predicate_modifier']);
	await browser.executeObsidian(async ({ app }, path) => {
		app.workspace.leftSplit.collapse();
		await app.vault.create(path, '# Review\n');
	}, host);
	await createQuery(host, 'Crosswalk density by framework pair', density);
	await browser.$(`${table} .bases-thead`).waitForDisplayed();
}

async function showMappingColumns() {
	await browser.execute(() => document.querySelector<HTMLElement>('.bases-toolbar-properties-menu [role=button]')!.click());
	await browser.$('.bases-properties-page').waitForDisplayed();
	// Keep the long relationship in the last column so both labels fit.
	for (const name of ['subject_id', 'object_id', 'predicate_id', 'pair', 'file name']) {
		await browser.waitUntil(() => browser.execute(name => {
			const item = Array.from(document.querySelectorAll<HTMLElement>('.bases-properties-page .bases-toolbar-menu-item'))
				.find(el => el.textContent?.trim() === name);
			item?.click();
			return !!item;
		}, name), { timeout: 5000, timeoutMsg: `Missing property: ${name}` });
	}
	await browser.keys('Escape');
}

// The mapping carries endpoint IDs, not the target note's family or folder.
async function filterToAC() {
	await browser.execute(() => document.querySelector<HTMLElement>('.bases-toolbar-filter-menu [role=button]')!.click());
	await browser.$('.bases-filter-page').waitForDisplayed();
	await browser.execute(() => {
		const buttons = Array.from(document.querySelectorAll<HTMLElement>('.bases-filter-page [role=button]'));
		buttons.find(el => el.offsetWidth && el.innerText.trim() === 'Add filter')!.click();
	});
	await browser.execute(() => {
		const controls = Array.from(document.querySelectorAll<HTMLElement>('.bases-filter-page [aria-label="Advanced filter"]'));
		controls.find(el => el.offsetWidth)!.click();
	});
	const editor = browser.$('.bases-filter-page .bases-toolbar-section:last-child .formula-editor-container :is([contenteditable=true], textarea, input)');
	await editor.waitForDisplayed({ timeout: 3000 });
	await editor.click();
	await browser.keys(['Control', 'a']);
	await browser.keys('subject_id.startsWith("iso-27001:") && object_id.startsWith("nist-800-53:AC-")');
	await browser.execute(() => document.querySelector<HTMLElement>('.bases-filter-page .bases-toolbar-section:last-child .filter-group-header')!.click());
	await browser.keys('Escape');
}

describe('Which ISO controls map to the NIST AC family?', () => {
	afterEach(async () => {
		await browser.executeObsidian(({ app }) => { app.workspace.activeLeaf?.detach(); });
		await removeFixtures(root, `_crosswalker/queries/${density}`, `_crosswalker/queries/${matrix}`);
	});

	it('lists non-negated ISO to AC assertions and their relationships via the native toolbar', async () => {
		await setup('notes');
		await browser.$(`${table} .bases-table-cell`).waitForDisplayed();
		await showMappingColumns();
		expect(await nativeRows(3, columns)).toEqual([...acRows, ['iso-27001:A.5.17', 'is_equivalent_to', 'nist-800-53:AU-1']]);
		await filterToAC();
		expect(await nativeRows(2, columns)).toEqual(acRows);
		await captureThemes('mappings');
	});

	for (const form of ['notes', 'table'] as const) {
		it(`checks the same family filter on the ${form} mapping matrix`, async () => {
			await setup(form);
			if (form === 'table') expect(await nativeRows(0, columns)).toEqual([]);
			await createQuery(host, 'Mapping coverage matrix', matrix);
			expect(await readPivot()).toEqual({ columns: ['nist-800-53:AC-1', 'nist-800-53:AC-2', 'nist-800-53:AU-1'], rows: [
				['iso-27001:A.5.15', '1', null, null], ['iso-27001:A.5.16', null, '1', null], ['iso-27001:A.5.17', null, null, '1'],
			] });
			await filterToAC();
			const grid = '.workspace-leaf.mod-active .crosswalker-pivot-grid';
			if (form === 'notes') {
				await browser.waitUntil(() => browser.execute(selector =>
					document.querySelectorAll(`${selector} .crosswalker-pivot-cell`).length === 4, grid),
				{ timeout: 10_000, timeoutMsg: 'Expected the filtered two-by-two matrix' });
				expect(await readPivot()).toEqual({ columns: ['nist-800-53:AC-1', 'nist-800-53:AC-2'], rows: [
					['iso-27001:A.5.15', '1', null], ['iso-27001:A.5.16', null, '1'],
				] });
			} else {
				const warning = 'This query has a custom filter that Crosswalker cannot apply to a mapping table.';
				// Loading and the refusal use the same placeholder. Wait for the actual answer.
				await browser.waitUntil(() => browser.execute((selector, text) =>
					document.querySelector<HTMLElement>(`${selector} .crosswalker-pivot-empty`)?.innerText.includes(text), grid, warning),
				{ timeout: 10_000, timeoutMsg: warning });
				expect(await browser.$(grid).getText()).toContain(warning);
				expect(await browser.$(`${grid} .crosswalker-pivot-cell`).isExisting()).toBe(false);
			}
		});
	}
});
