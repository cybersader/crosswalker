import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { openVaultFile, removeFixtures } from './helpers/acceptance-vault';
import { captureThemes } from './helpers/capture-themes';
import { openPicker } from './helpers/query-picker';
import { importFrameworks, importRows, nativeRows, root } from './helpers/flagship-vault';
import { observePivot, stopObservingPivot } from './helpers/pivot-observation';
import { requireFrontmatterIndexed } from './helpers/vault-readiness';

const query = '_crosswalker/queries/evidence-for-a-control';
const view = `${query}/view.base`;
const grid = '.workspace-leaf.mod-active .crosswalker-control-evidence';
const host = `${root}/Review.md`;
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
			await app.vault.create(`${root}/Review.md`, '# Review\n');
			await app.vault.create(base, yaml);
		}, { root, rows, base, yaml: readFileSync(path.join(__dirname, 'fixtures/ac-2-evidence.base'), 'utf8') });
		// Import links before controls so none has a review baseline. The report
		// then names every counted link, including ones on fully covered controls.
		await importRows('links', rows, {
			subject: `[[${root}/nist-800-53/{control}]]`, subject_curie: 'nist-800-53:{control}', predicate: 'has_evidence',
			object: `[[${root}/{id}]]`, coverage: '{extent}', status: '{decision}', expires_at: '{expiry}',
			reviewer: 'Review team', review_date: `${new Date().toISOString().slice(0, 10)}T00:00:00Z`,
		});
		await importFrameworks();
	});
	after(async () => removeFixtures(root, report, query));

	it('chooses a control by title and saves the plain identifier and an embed', async () => {
		await openVaultFile(host);
		await openPicker();
		await browser.execute(() => {
			const card = Array.from(document.querySelectorAll('.crosswalker-recipe-card'))
				.find(el => el.querySelector('.crosswalker-card-title')?.textContent === 'Evidence for a control');
			card!.querySelector<HTMLButtonElement>('.crosswalker-card-header button')!.click();
		});
		const apply = browser.$('.crosswalker-recipe-card .crosswalker-insert-row button');
		expect(await apply.isEnabled()).toBe(false);
		const choose = browser.$('.crosswalker-param-editor button');
		await choose.waitForEnabled({ timeout: 20_000 });
		await choose.click();
		const search = browser.$('.prompt input');
		await search.waitForDisplayed();
		await search.setValue('A.5.15');
		await browser.waitUntil(async () => (await browser.$('.prompt').getText()).includes('A.5.15, Sample 15 (iso-27001)'));
		await search.setValue('Green');
		await browser.waitUntil(async () => (await browser.$('.prompt .suggestion-item').getText()).includes('AC-2, Green (nist-800-53)'));
		await browser.keys('Enter');
		await apply.waitForEnabled();
		await apply.click();
		await browser.waitUntil(() => browser.executeObsidian(({ app, obsidian }) =>
			app.workspace.getActiveViewOfType(obsidian.MarkdownView)?.editor.getValue().includes('![[evidence-for-a-control/view.base]]')));
		await requireFrontmatterIndexed({ pathPrefixes: `${query}/index.md`, requireKeys: ['crosswalker_query'] });
		expect(await browser.executeObsidian(({ app }, path) => app.metadataCache.getFileCache(app.vault.getFileByPath(path)!)?.frontmatter?.crosswalker_query.params, `${query}/index.md`))
			.toEqual({ control: 'nist-800-53:AC-2' });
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

	it('counts full and partial first and explains the three exclusions, without showing previous results', async () => {
		await checkView(false);
		await captureThemes('evidence-view', checkTheme);
		await browser.executeObsidian(async ({ app }, path) => {
			await app.workspace.getLeaf(false).openFile(app.vault.getFileByPath(path)!, { state: { mode: 'preview' }, active: true });
		}, host);
		await browser.waitUntil(() => browser.execute(selector => document.querySelector(`.markdown-preview-view ${selector}`)?.textContent?.includes('Fully covered: 2 of 5 links count'), '.crosswalker-control-evidence'),
			{ timeout: 15_000, timeoutMsg: 'No checked evidence in the host note embed' });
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
		await removeFixtures(report);
		await checkView(false);
		await checkView(true);
		const partial = await coverageReport();
		expect(partial).toContain('| Fully covered | 0 |');
		expect(partial.split('## Partially covered')[1].split('\n## ')[0]).toContain('Green (nist-800-53:AC-2)]] | 1 |');
	});

	it('keeps a native table of recorded fields available with Crosswalker disabled', async () => {
		await browser.executeObsidian(async ({ app }) => {
			// @ts-expect-error Host plugin registry in the disposable vault.
			await app.plugins.disablePlugin('crosswalker');
		});
		try {
			await openVaultFile(view);
			const toolbar = '.workspace-leaf.mod-active .bases-toolbar';
			await browser.$(toolbar).waitForDisplayed();
			if (!(await browser.$(toolbar).getText()).includes('Recorded links')) {
				await browser.$(`${toolbar} .bases-toolbar-views-menu`).click();
				await browser.waitUntil(() => browser.execute(() => {
					const option = Array.from(document.querySelectorAll<HTMLElement>('body *')).reverse()
						.find(el => el.textContent?.trim() === 'Recorded links (no counts)' && el.offsetWidth);
					option?.click();
					return !!option;
				}));
			}
			const rows = await nativeRows(5, ['object', 'coverage', 'status']);
			expect(rows).toContainEqual([`${root}/Missing`, 'full', 'approved']);
			expect(await browser.$(grid).isExisting()).toBe(false);
		} finally {
			await browser.executeObsidian(async ({ app }) => {
				// @ts-expect-error Host plugin registry in the disposable vault.
				await app.plugins.enablePlugin('crosswalker');
			});
		}
	});
});

async function checkView(withdrawn: boolean) {
	const summary = withdrawn ? 'Partly covered: 1 of 5 links counts. Checked at ' : 'Fully covered: 2 of 5 links count. Checked at ';
	const previous = await browser.execute(selector => document.querySelector(selector)?.textContent?.trim(), grid);
	await observePivot(grid);
	try {
		if (withdrawn) {
			await removeFixtures(`${root}/Register.md`);
		} else await openVaultFile(view);
		await browser.waitUntil(() => browser.execute((selector, summary) => document.querySelector(selector)?.textContent?.includes(summary), grid, summary),
			{ timeout: 20_000, timeoutMsg: `Expected ${summary}` });
	} finally {
		const changes = await stopObservingPivot();
		const settled = await browser.execute(selector => document.querySelector(selector)?.textContent?.trim(), grid);
		expect(changes.length).toBeGreaterThan(0);
		expect(settled).toMatch(/Checked at \d\d:\d\d/);
		expect(settled).toContain(withdrawn ? '1 counted link has no approval baseline' : '2 counted links have no approval baseline');
		const allowed = withdrawn ? [previous, settled] : ['Checking evidence and indexing notes…', settled];
		for (const { text } of changes) expect(allowed).toContain(text.replace(' Checking again…', ''));
	}
	const rows = await browser.execute(selector => Array.from(document.querySelectorAll(`${selector} tbody tr`), row =>
		Array.from(row.querySelectorAll('td'), cell => cell.textContent)), grid);
	const missing = (name: string) => `No. The evidence document this link points at is not in the vault. Expected: ${root}/${name}.`;
	const counted = 'Yes. No approval baseline recorded.';
	const full = ['Register', withdrawn ? missing('Register') : counted, 'Full', 'approved'];
	const partial = ['Sample', counted, 'Partial', 'approved'];
	const excluded = [
		['Draft', 'No. The status is not approved.', 'Full', 'proposed'],
		['Expired', 'No. The evidence is past its expiry date.', 'Full', 'approved'],
		['Missing', missing('Missing'), 'Full', 'approved'],
	];
	expect(rows.map(cells => cells.slice(0, 4))).toEqual(withdrawn ? [partial, ...excluded, full] : [full, partial, ...excluded]);
	expect(rows.find(row => row[0] === 'Expired')?.slice(4)).toEqual(['Review team', expect.stringMatching(/^\d{4}-\d{2}-\d{2}/), '2000-01-01T00:00:00Z']);
}

async function checkTheme(theme: string) {
	const check = await browser.execute(selector => {
		const root = document.querySelector<HTMLElement>(selector)!;
		const luminance = (color: string) => {
			const [r, g, b] = color.match(/\d+/g)!.map(value => {
				const channel = Number(value) / 255;
				return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
			});
			return 0.2126 * r + 0.7152 * g + 0.0722 * b;
		};
		const bg = luminance(getComputedStyle(root).backgroundColor);
		const contrast = Math.min(...Array.from(root.querySelectorAll('th, td, a, strong'), cell => {
			const fg = luminance(getComputedStyle(cell).color);
			return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
		}));
		const status = root.querySelector('tbody td:nth-child(4) a')!;
		return { contrast, overflow: root.scrollWidth - root.clientWidth, statusLines: status.getClientRects().length };
	}, grid);
	console.log(`[evidence] ${theme}`, check);
	expect(check.contrast).toBeGreaterThanOrEqual(4.5);
	expect(check.overflow).toBe(0);
	expect(check.statusLines).toBe(1);
}
