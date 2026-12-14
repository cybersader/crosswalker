import { browser } from '@wdio/globals';
import { expect } from 'expect';

export const picker = '.crosswalker-recipe-picker-modal';
const builtIns = [
	'Controls by family', 'Crosswalk density by framework pair', 'Evidence for a control', 'Framework hierarchy',
	'Mapping coverage matrix', 'Mapping coverage matrix by tactic',
	'Mappings to a family',
];

export async function openPicker() {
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
		'Tip: edit options in the query’s index.md. Refresh rebuilds view.base, so edit a separate copy for a custom view.');
	return offered.map(card => card.title);
}

export async function closePicker() {
	await browser.keys('Escape');
	await browser.$(picker).waitForExist({ reverse: true });
}
