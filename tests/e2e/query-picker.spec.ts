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
		const group = `${picker} details.crosswalker-recipe-load-errors[open]`;
		expect(await browser.$(`${group} summary`).getText()).toBe('Recipes that cannot be applied (3)');
		const reasons = await browser.execute(selector => Array.from(document.querySelectorAll(`${selector} li`), li => li.textContent), group);
		expect(reasons.sort()).toEqual([
			expect.stringContaining('broken.json: This file is not valid JSON'),
			expect.stringContaining('copy.json: “Mapping coverage matrix” reuses a built-in ID.'),
			expect.stringContaining('custom.json: “Local coverage” is a custom recipe.'),
		]);
		expect(await browser.$(`${group} :is(button, input, a, [role="button"])`).isExisting()).toBe(false);
		await captureThemes('picker-cannot-apply');
	});
});
