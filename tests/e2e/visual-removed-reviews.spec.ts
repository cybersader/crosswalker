/**
 * Issue #310: refreshing a mapping table in real Obsidian keeps reviewed rows
 * that left the source in a companion file and reports what was kept on the
 * import results screen. Captures light and dark screenshots to test-screenshots/.
 *
 * Synthetic data only.
 */
import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { importMappings, removeFixtures } from './helpers/acceptance-vault';

const OUT = path.resolve('test-screenshots');
const FOLDER = '_crosswalker/mappings/demo-a-to-demo-b';
const TABLE = `${FOLDER}/demo-a-to-demo-b.mapping-table.tsv`;
const COMPANION = `${FOLDER}/demo-a-to-demo-b.removed-reviews.tsv`;

const REFRESH_TSV = [
	'# mapping_set_id: "urn:example:synthetic"',
	'# subject_source: "demo-a"',
	'# object_source: "demo-b"',
	'subject_id\tpredicate_id\tobject_id\tconfidence',
	'demo-a:A-01\tskos:exactMatch\tdemo-b:B-1\t0.9',
	'demo-a:A-3\tskos:relatedMatch\tdemo-b:B-3\t0.5',
].join('\n');

async function shoot(name: string): Promise<void> {
	for (const theme of ['light', 'dark']) {
		await browser.execute((value) => {
			document.querySelectorAll('.notice-container .notice').forEach((notice) => notice.remove());
			document.body.classList.toggle('theme-light', value === 'light');
			document.body.classList.toggle('theme-dark', value === 'dark');
		}, theme);
		await browser.pause(300);
		await browser.saveScreenshot(path.join(OUT, `removed-reviews-${name}-${theme}.png`));
	}
}

describe('Mapping table refresh keeps removed reviews (visual E2E)', function () {
	this.timeout(240_000);

	before(async () => {
		mkdirSync(OUT, { recursive: true });
		await removeFixtures(FOLDER);
	});

	after(async () => {
		await browser.execute(() => {
			document.querySelectorAll('.modal-container .modal-close-button').forEach((btn) => (btn as HTMLElement).click());
		});
		await removeFixtures(FOLDER);
	});

	it('shows kept removed reviews on the results screen in light and dark themes and writes the companion file', async () => {
		await importMappings(FOLDER, [
			'demo-a:A-1\tskos:exactMatch\tdemo-b:B-1\t0.9',
			'demo-a:A-2\tskos:broadMatch\tdemo-b:B-2\t0.8',
			'demo-a:A-3\tskos:relatedMatch\tdemo-b:B-3\t0.5',
		], 'table', 'urn:example:synthetic');

		// Record human reviews on A-1 (to be renumbered to A-01) and A-2 (to be removed).
		const setId = await browser.executeObsidian(async ({ app }, tablePath) => {
			const file = app.vault.getFileByPath(tablePath);
			if (!file) throw new Error(`Missing table at ${tablePath}`);
			let recordedSetId = '';
			await app.vault.process(file, (text) => {
				const match = /^# import_set: "([^"]+)"/m.exec(text);
				recordedSetId = match ? match[1] : '';
				const lines = text.split('\n');
				const headerIdx = lines.findIndex((line) => !line.startsWith('#'));
				const cols = lines[headerIdx].split('\t');
				const put = (cells: string[], col: string, value: string) => { cells[cols.indexOf(col)] = value; };
				const json = (value: object) => `"${JSON.stringify(value).replace(/"/g, '""')}"`;
				return lines.map((line, i) => {
					if (i <= headerIdx || !line) return line;
					const cells = line.split('\t');
					const subject = cells[cols.indexOf('subject_id')];
					if (subject === 'demo-a:A-1') {
						put(cells, 'review_status', 'approved');
						put(cells, 'reviewer', 'Alex');
						put(cells, 'crosswalker_notes', json({ review_notes: 'Matches policy section 4.' }));
					} else if (subject === 'demo-a:A-2') {
						put(cells, 'review_status', 'deprecated');
						put(cells, 'reviewer', 'Morgan');
						put(cells, 'crosswalker_extra', json({ ticket: 'SEC-42' }));
					}
					return cells.join('\t');
				}).join('\n');
			});
			return recordedSetId;
		}, TABLE);
		expect(setId).toMatch(/^iset-/);

		// Open the real SSSOM import modal, paste the updated source, pick the existing table set, and refresh.
		await browser.executeObsidianCommand('crosswalker:import-sssom');
		await browser.$('.modal-container').waitForDisplayed({ timeout: 10_000 });

		// Click "Paste TSV"
		await browser.execute(() => {
			const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('.modal-container button'));
			const pasteBtn = buttons.find((b) => b.textContent?.trim() === 'Paste TSV');
			if (!pasteBtn) throw new Error('Missing Paste TSV button');
			pasteBtn.click();
		});
		await browser.$('.modal-container textarea').waitForDisplayed({ timeout: 10_000 });
		await browser.execute((tsv) => {
			const modals = document.querySelectorAll('.modal-container');
			const top = modals[modals.length - 1];
			const textarea = top.querySelector<HTMLTextAreaElement>('textarea');
			if (!textarea) throw new Error('Missing textarea');
			textarea.value = tsv;
			textarea.dispatchEvent(new Event('input', { bubbles: true }));
			const useBtn = Array.from(top.querySelectorAll<HTMLButtonElement>('button'))
				.find((b) => b.textContent?.trim() === 'Use this TSV');
			if (!useBtn) throw new Error('Missing Use this TSV button');
			useBtn.click();
		}, REFRESH_TSV);

		// Wait for the import-set dropdown, select the existing table set, and click Import.
		await browser.waitUntil(() => browser.execute((id) => {
			const select = document.querySelector<HTMLSelectElement>('.crosswalker-import-set-review select');
			return Boolean(select && Array.from(select.options).some((opt) => opt.value === id));
		}, setId), { timeout: 15_000, timeoutMsg: 'Existing mapping table set did not appear in dropdown' });

		await browser.execute((id) => {
			const select = document.querySelector<HTMLSelectElement>('.crosswalker-import-set-review select')!;
			select.value = id;
			select.dispatchEvent(new Event('change', { bubbles: true }));
		}, setId);

		await browser.waitUntil(() => browser.execute(() => {
			const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('.modal-button-container button'))
				.find((b) => b.textContent?.trim() === 'Import');
			return Boolean(btn && !btn.disabled);
		}), { timeout: 10_000, timeoutMsg: 'Import button did not enable' });

		await browser.execute(() => {
			const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('.modal-button-container button'))
				.find((b) => b.textContent?.trim() === 'Import')!;
			btn.click();
		});

		// Wait for the results screen and verify exact wording.
		await browser.$('.crosswalker-results-summary').waitForDisplayed({ timeout: 20_000 });
		const summaryText = await browser.$('.crosswalker-results-summary').getText();
		expect(summaryText).toContain('2 mappings you worked on kept');
		expect(summaryText).toContain(`2 mappings you worked on are no longer in the source. Crosswalker kept them, with your reviews, notes and fields, in ${COMPANION}:`);
		expect(summaryText).toContain('demo-a:A-1 to demo-b:B-1');
		expect(summaryText).toContain('demo-a:A-2 to demo-b:B-2');
		expect(summaryText).toContain('If a control was renumbered, review the new mapping and copy anything you still need.');
		expect(summaryText).not.toContain('had a review decision');

		await shoot('results');

		// Verify vault files on disk.
		const companionText = await browser.executeObsidian(({ app }, p) => app.vault.adapter.read(p), COMPANION);
		expect(companionText).toContain(`# import_set: "${setId}"`);
		expect(companionText).toContain('demo-a:A-1');
		expect(companionText).toContain('Matches policy section 4.');
		expect(companionText).toContain('demo-a:A-2');
		expect(companionText).toContain('SEC-42');

		const tableText = await browser.executeObsidian(({ app }, p) => app.vault.adapter.read(p), TABLE);
		expect(tableText).toContain('demo-a:A-01');
		expect(tableText).not.toContain('Matches policy section 4.');
	});
});
