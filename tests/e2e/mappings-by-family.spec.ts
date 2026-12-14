import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { createQuery, importMappings, removeFixtures } from './helpers/acceptance-vault';
import { captureThemes } from './helpers/capture-themes';
import { importFrameworks, root } from './helpers/flagship-vault';
import { observePivot, stopObservingPivot } from './helpers/pivot-observation';

const mappings = [
	'iso-27001:A.5.15\tskos:exactMatch\tnist-800-53:AC-1\t1\t',
	'iso-27001:A.5.16\tskos:broadMatch\tnist-800-53:AC-2\t0.9\t',
	'iso-27001:A.5.17\tskos:exactMatch\tnist-800-53:AU-1\t1\t',
	'iso-27001:A.5.18\tskos:exactMatch\tnist-800-53:AC-2\t1\tNOT',
];
const host = `${root}/Review.md`;
const slug = 'mappings-to-a-family';
const selector = '.workspace-leaf.mod-active .crosswalker-family-view';

describe('Pick a family without editing an expression', () => {
	afterEach(async () => {
		await browser.executeObsidian(({ app }) => { app.workspace.activeLeaf?.detach(); });
		await removeFixtures(root, `_crosswalker/queries/${slug}`);
	});

	it('keeps all mappings available when no framework hierarchy is installed', async () => {
		await importMappings(`${root}/Maps`, mappings, 'table', 'urn:example:iso-nist', ['predicate_modifier']);
		await browser.executeObsidian(async ({ app }, path) => { await app.vault.create(path, '# Review\n'); }, host);
		await createQuery(host, 'Mappings to a family', slug, async () => {
			expect(await browser.$('.crosswalker-family-parameters').getText()).toContain('No parent groups or family values');
			expect(await browser.$('select[aria-label="Family"]').getValue()).toBe('');
		});
		await browser.$(`${selector} tbody tr`).waitForDisplayed({ timeout: 10_000 });
		const text = await browser.$(selector).getText();
		expect(text).toContain('3 mappings, 3 source controls, 3 target controls');
		expect(text).toContain('no note found, or more than one');
		expect(text).toContain('No parent groups or family values');
	});

	for (const form of ['notes', 'table'] as const) {
		it(`shows the same ISO to AC claims from ${form}`, async () => {
			await importFrameworks();
			await importMappings(`${root}/Maps`, mappings, form, 'urn:example:iso-nist', ['predicate_modifier']);
			await browser.executeObsidian(async ({ app }, path) => {
				app.workspace.leftSplit.collapse();
				await app.vault.create(path, '# Review\n');
			}, host);
			await observePivot(selector);
			await createQuery(host, 'Mappings to a family', slug, async () => {
				const side = browser.$('.crosswalker-param-editor select[aria-label="Group by"]');
				const family = browser.$('.crosswalker-param-editor select[aria-label="Family"]');
				expect(await side.getValue()).toBe('target');
				await side.selectByVisibleText('Source families');
				await browser.$('select[aria-label="Family"] option[value="iso-27001:A.5"]').waitForExist();
				await side.selectByVisibleText('Target families');
				await browser.$('select[aria-label="Family"] option[value="nist-800-53:AC"]').waitForExist();
				await family.selectByVisibleText('AC (nist-800-53)');
				if (form === 'notes') {
					await browser.execute(() => document.querySelector('.crosswalker-family-parameters')!
						.closest('.crosswalker-recipe-card')!.scrollIntoView({ block: 'start' }));
					await captureThemes('mapping-family-picker');
				}
			});
			await browser.$(`${selector} tbody tr`).waitForDisplayed({ timeout: 10_000 });
			const text = await browser.$(selector).getText();
			expect(text).toContain('2 mappings, 2 source controls, 2 target controls');
			expect(text).toContain('1 negated mapping excluded');
			expect(text).toContain('A set stored as a table shows 0 there.');
			const data = await browser.execute(selector => {
				const root = document.querySelector(selector)!;
				return { rows: Array.from(root.querySelectorAll<HTMLTableRowElement>('tbody tr'), row => Array.from(row.cells, cell => cell.textContent)),
					links: root.querySelectorAll('tbody a[href]').length };
			}, selector);
			expect(data.links).toBe(4);
			expect(data.rows.map(row => row.slice(0, 4))).toEqual([
				['iso-27001:A.5.15 Sample 15', 'is equivalent to', 'nist-800-53:AC-1 Blue', '1'],
				['iso-27001:A.5.16 Sample 16', 'is narrower than', 'nist-800-53:AC-2 Green', '0.9'],
			]);
			await captureThemes(`mapping-family-${form}`, async theme => {
				await browser.$(`${selector} tbody tr`).waitForDisplayed();
				const ratios = await browser.execute(selector => {
					function luminance(css: string) {
						const channels = css.match(/\d+/g)!.map(c => Number(c) / 255)
							.map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
						return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
					}
					const root = document.querySelector(selector)!;
					return ['strong', 'p', 'button', 'th', 'td', 'a'].map(tag => {
						const node = root.querySelector(tag)!;
						let surface = node;
						while (getComputedStyle(surface).backgroundColor === 'rgba(0, 0, 0, 0)') surface = surface.parentElement!;
						const fg = luminance(getComputedStyle(node).color), bg = luminance(getComputedStyle(surface).backgroundColor);
						return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
					});
				}, selector);
				console.log(`[family] ${theme} minimum contrast ${Math.min(...ratios).toFixed(2)}`);
				expect(Math.min(...ratios)).toBeGreaterThanOrEqual(4.5);
			});
			const changes = await stopObservingPivot();
			expect(changes.length).toBeGreaterThan(0);
			for (const { text } of changes) {
				if (!text || text === 'Loading mappings…') continue;
				expect(text).toContain('2 mappings, 2 source controls, 2 target controls');
				expect(text).not.toMatch(/AU-1|A\.5\.18|not found|no mappings|empty|indexing|conflict/i);
			}
			await browser.$(`${selector} button`).click();
			expect(await browser.$(selector).getText()).toContain('iso-27001:A.5.18');
			await browser.$(`${selector} button`).click();
			await browser.$(`${selector} tbody a`).click();
			await browser.waitUntil(() => browser.executeObsidian(({ app }) => app.workspace.getActiveFile()?.basename === 'A.5.15'));
		});
	}
});
