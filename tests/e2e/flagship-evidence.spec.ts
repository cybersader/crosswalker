import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { openVaultFile, removeFixtures } from './helpers/acceptance-vault';
import { captureThemes } from './helpers/capture-themes';
import { closePicker, openPicker } from './helpers/query-picker';
import { importFrameworks, importRows, nativeRows, root } from './helpers/flagship-vault';

const base = `${root}/AC-2 evidence.base`;
const report = 'Reports/Evidence coverage - nist-800-53.md';

async function coverageReport() {
	await browser.executeObsidianCommand('crosswalker:evidence-coverage-report');
	await browser.waitUntil(() => browser.execute(() => {
		const choice = Array.from(document.querySelectorAll<HTMLElement>('.prompt .suggestion-item'))
			.find(el => el.innerText.trim() === 'nist-800-53 (3 controls)');
		choice?.click();
		return !!choice;
	}), { timeout: 20_000, timeoutMsg: 'No NIST framework with three controls in the coverage chooser' });
	await browser.waitUntil(() => browser.executeObsidian(({ app }, path) => app.workspace.getActiveFile()?.path === path, report),
		{ timeout: 20_000, timeoutMsg: 'Coverage command did not open a fresh report' });
	return browser.executeObsidian(({ app }, path) => app.vault.adapter.read(path), report);
}

describe('What evidence covers AC-2?', () => {
	before(async () => {
		const rows = [
			['Register', 'AC-2', 'full', 'approved'], ['Sample', 'AC-2', 'partial', 'approved'],
			['Draft', 'AC-2', 'full', 'proposed'], ['Expired', 'AC-2', 'full', 'approved'],
			['Missing', 'AC-2', 'full', 'approved'], ['Audit', 'AU-1', 'partial', 'approved'],
		].map(([id, control, extent, decision]) => ({ id, control, extent, decision,
			expiry: id === 'Expired' ? '2000-01-01T00:00:00Z' : '2999-01-01T00:00:00Z' }));
		await browser.executeObsidian(async ({ app }, { root, rows, base, yaml }) => {
			await app.vault.createFolder(root);
			for (const row of rows) {
				if (row.id !== 'Missing') await app.vault.create(`${root}/${row.id}.md`, `# ${row.id}`);
			}
			await app.vault.create(base, yaml);
		}, { root, rows, base, yaml: readFileSync(path.join(__dirname, 'fixtures/ac-2-evidence.base'), 'utf8') });
		// Import links before controls so none has a review baseline. The report
		// then names every counted link, including ones on fully covered controls.
		await importRows('links', rows, {
			subject: `[[${root}/nist-800-53/{control}]]`, subject_curie: 'nist-800-53:{control}', predicate: 'has_evidence',
			object: `[[${root}/{id}]]`, coverage: '{extent}', status: '{decision}', expires_at: '{expiry}',
		});
		await importFrameworks();
	});
	after(async () => removeFixtures(root, report));

	it('offers no evidence query in the built-in picker', async () => {
		await openVaultFile(`${root}/Register.md`);
		const titles = await openPicker(); // Also asserts the exact list of built-in titles.
		await closePicker();
		expect(titles).not.toContainEqual(expect.stringMatching(/evidence/i));
	});

	it('lists the five recorded links, including expired and missing documents still marked approved', async () => {
		await openVaultFile(base);
		const future = '2999-01-01T00:00:00Z';
		expect(await nativeRows(5, ['object', 'coverage', 'status', 'expires_at'])).toEqual([
			[`${root}/Draft`, 'full', 'proposed', future],
			[`${root}/Expired`, 'full', 'approved', '2000-01-01T00:00:00Z'],
			[`${root}/Missing`, 'full', 'approved', future],
			[`${root}/Register`, 'full', 'approved', future],
			[`${root}/Sample`, 'partial', 'approved', future],
		]);
		await captureThemes('evidence');
	});

	it('counts only the valid full and partial links in the separate coverage report', async () => {
		const text = await coverageReport();
		expect(text).toContain('| Fully covered | 1 |');
		expect(text).toContain('| Partially covered | 1 |');
		expect(text).toContain('nist-800-53:AC-1)]] | 0 |');
		expect(text).toContain('nist-800-53:AU-1)]] | 1 |');
		const counted = text.split('## Links with no review baseline\n')[1].split('\n## ')[0];
		const ac2 = counted.split('\n').filter(line => line.includes('| nist-800-53:AC-2 |'));
		expect(ac2).toHaveLength(2);
		expect(ac2.map(line => line.split('|')[1].trim()).sort()).toEqual([
			`[[${root}/links/Register.md]]`, `[[${root}/links/Sample.md]]`,
		]);
		expect(text).toContain('3 evidence links were set aside');
		for (const [link, reason] of [['Draft', 'not-approved'], ['Expired', 'expired'], ['Missing', 'evidence-missing']]) {
			expect(text).toContain(`[[${root}/links/${link}.md]] | \`${reason}\``);
		}
		// Withdraw the full document: AC-2 must now have exactly one qualifying link.
		await removeFixtures(report, `${root}/Register.md`);
		const partial = await coverageReport();
		expect(partial).toContain('| Fully covered | 0 |');
		expect(partial.split('## Partially covered')[1].split('\n## ')[0]).toContain('Green (nist-800-53:AC-2)]] | 1 |');
	});
});
