import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { importMappings, removeFixtures } from './helpers/acceptance-vault';

const folder = 'ReviewRenumber';
const row = '.crosswalker-mapping-review .crosswalker-mr-row';

async function approvedOnScreen() {
	return browser.execute(selector => Array.from(document.querySelectorAll<HTMLElement>(selector))
		.filter(el => el.querySelector<HTMLSelectElement>('[data-field="review_status"]')?.value === 'approved')
		.map(el => el.dataset.rowId), row);
}

describe('Pending mapping review across a refused save', () => {
	after(async () => {
		await browser.executeObsidian(({ app }) => {
			for (const leaf of app.workspace.getLeavesOfType('crosswalker-mapping-review')) leaf.detach();
		});
		await removeFixtures(folder);
	});

	it('shows and saves the approval on the original claim after its occurrence number changes', async () => {
		await importMappings(folder, ['0.6', '0.8', '0.9'].map(score =>
			`demo-a:AC-2\tskos:exactMatch\tdemo-b:X\t${score}`), 'table');
		const { path, original, marker } = await browser.executeObsidian(async ({ app }, folder) => {
			const file = app.vault.getFiles().find(f => f.path.endsWith('.mapping-table.tsv'))!;
			const original = await app.vault.read(file);
			const id = /^# import_set: "([^"]+)"/m.exec(original)![1];
			// @ts-expect-error Internal registry, same screen as the table picker opens.
			await app.plugins.plugins.crosswalker.openMappingReview(file.path);
			return { path: file.path, original, marker: `${folder}/${id}.converting.json` };
		}, folder);
		const lines = original.replace(/\n$/, '').split('\n');
		const header = lines.splice(0, lines.findIndex(line => line.startsWith('row_id\t')) + 1);
		const columns = header.at(-1)!.split('\t');
		const claims = lines.map(line => line.split('\t'));
		expect(claims).toHaveLength(3);
		const ids = claims.map(c => c[0]);
		const score = claims[1][columns.indexOf('confidence')];
		const status = browser.$(`${row}[data-row-id="${ids[1]}"] [data-field="review_status"]`);
		await status.waitForEnabled();
		// A marker appearing after load makes the real save refuse, keeping the pending edit.
		await browser.executeObsidian(async ({ app }, marker) => { await app.vault.create(marker, '{'); }, marker);
		await status.selectByAttribute('value', 'approved');
		await browser.$('.crosswalker-mr-status[data-state="error"]').waitForDisplayed();
		expect(await browser.$('.crosswalker-mr-banner').getText()).toContain('Conversion marker');
		expect(await browser.executeObsidian(({ app }, path) => app.vault.adapter.read(path), path)).toBe(original);

		// Remove occurrence 01, renumber 02 and 03. The old ID now names the wrong claim.
		const remaining = claims.slice(1).map((claim, i) => [ids[i], ...claim.slice(1)].join('\t'));
		await browser.executeObsidian(async ({ app }, { path, text, marker }) => {
			await app.vault.modify(app.vault.getFileByPath(path)!, text);
			await app.vault.delete(app.vault.getFileByPath(marker)!);
		}, { path, text: [...header, ...remaining].join('\n') + '\n', marker });
		await browser.$('.crosswalker-mr-reopen').click();
		await browser.waitUntil(() => browser.execute(selector => document.querySelectorAll(selector).length === 2, row));
		expect(await approvedOnScreen()).toEqual([ids[0]]);
		await browser.$('.crosswalker-mr-status[data-state="saved"]').waitForDisplayed();
		const saved = await browser.executeObsidian(({ app }, path) => app.vault.adapter.read(path), path);
		const approved = saved.split('\n').map(line => line.split('\t')).filter(c => c[columns.indexOf('review_status')] === 'approved');
		expect(approved.map(c => [c[0], c[columns.indexOf('confidence')]])).toEqual([[ids[0], score]]);
		expect(await approvedOnScreen()).toEqual([ids[0]]);
	});
});
