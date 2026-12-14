import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { readFileSync } from 'node:fs';
import { openVaultFile, removeFixtures } from './helpers/acceptance-vault';
import { captureThemes } from './helpers/capture-themes';

const host = 'Picker review.md';
const folder = '_crosswalker/recipes';
const picker = '.crosswalker-recipe-picker-modal';
const builtIns = [
	'Controls by family', 'Crosswalk density by framework pair', 'Framework hierarchy',
	'Mapping coverage matrix', 'Mapping coverage matrix by tactic',
];

async function openPicker() {
	await browser.executeObsidianCommand('crosswalker:insert-query-into-note');
	await browser.$(`${picker} .crosswalker-browser-footer`).waitForDisplayed();
	const offered = await browser.execute(selector => Array.from(document.querySelectorAll(`${selector} .crosswalker-recipe-card`), card => ({
		title: card.querySelector('.crosswalker-card-title')?.textContent,
		configure: card.querySelector<HTMLButtonElement>('.crosswalker-card-header button:enabled')?.textContent,
	})), picker);
	expect(offered.map(card => card.title).sort()).toEqual(builtIns);
	expect(offered.every(card => card.configure === 'Configure')).toBe(true);
	expect(await browser.$(picker).getText()).not.toContain('Orphan controls');
	expect(await browser.$(`${picker} .crosswalker-browser-footer span`).getText()).toBe(
		'Tip: edit params in the query’s index.md. Refresh rebuilds view.base, so edit a separate copy for a custom view.');
}

// WCAG relative luminance for the opaque colors in Obsidian's default themes.
function luminance(color: string) {
	const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
	if (!rgb) throw new Error(`Expected an opaque RGB color, received ${color}`);
	const [r, g, b] = rgb.slice(1).map(value => {
		const c = Number(value) / 255;
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

async function closePicker() {
	await browser.keys('Escape');
	await browser.$(picker).waitForExist({ reverse: true });
}

describe('Saved query picker', () => {
	after(async () => {
		if (await browser.$(picker).isExisting()) await closePicker();
		await removeFixtures(host, ...['custom', 'copy', 'broken'].map(name => `${folder}/${name}.json`));
	});

	it('keeps the five built-ins runnable and explains each unavailable vault recipe separately', async () => {
		await browser.executeObsidian(async ({ app }, host) => { await app.vault.create(host, '# Review\n'); }, host);
		await openVaultFile(host);
		await openPicker();
		expect(await browser.$(`${picker} details`).isExisting()).toBe(false);
		await closePicker();

		const copy = readFileSync('recipes/v0-1/coverage-matrix.json', 'utf8');
		const custom = JSON.parse(copy);
		custom.recipe = 'local-coverage';
		custom.query.title = 'Local coverage';
		await browser.executeObsidian(async ({ app }, { folder, copy, custom }) => {
			if (!app.vault.getFolderByPath(folder)) await app.vault.createFolder(folder);
			await app.vault.create(`${folder}/custom.json`, custom);
			await app.vault.create(`${folder}/copy.json`, copy);
			await app.vault.create(`${folder}/broken.json`, '{');
		}, { folder, copy, custom: JSON.stringify(custom) });
		await openPicker();
		const group = `${picker} details.crosswalker-recipe-load-errors`;
		const collapsed = !(await browser.$(group).getProperty('open'));
		if (collapsed) await browser.$(`${group} summary`).click();
		await browser.$(`${group} li`).waitForDisplayed();
		expect(await browser.$(`${group} summary`).getText()).toBe('Recipes that cannot be applied (3)');
		const reasons = await browser.execute(selector => Array.from(document.querySelectorAll(`${selector} li`), li => li.textContent), group);
		expect(reasons.sort()).toEqual([
			expect.stringContaining('broken.json: This file is not valid JSON'),
			expect.stringContaining('copy.json: “Mapping coverage matrix” reuses a built-in ID.'),
			expect.stringContaining('custom.json: “Local coverage” is a custom recipe.'),
		]);
		expect(await browser.$(`${group} :is(button, input, a, [role="button"])`).isExisting()).toBe(false);
		const contrasts: number[] = [];
		await captureThemes('picker-cannot-apply', async theme => {
			const colors = await browser.execute(selector => {
				const group = document.querySelector(selector)!;
				return { text: getComputedStyle(group.querySelector('li')!).color, background: getComputedStyle(group).backgroundColor };
			}, group);
			const [dark, light] = [colors.text, colors.background].map(luminance).sort((a, b) => a - b);
			const contrast = (light + 0.05) / (dark + 0.05);
			console.log(`[picker] ${theme}: ${colors.text} on ${colors.background}, ${contrast.toFixed(2)}:1`);
			contrasts.push(contrast);
		});
		expect(contrasts).toHaveLength(2);
		expect(Math.min(...contrasts)).toBeGreaterThanOrEqual(4.5);
		expect(collapsed).toBe(true);
		expect(await browser.$(picker).getText()).toContain('Once you choose a query and set its options, Crosswalker saves it and adds it to your note.');
	});
});
