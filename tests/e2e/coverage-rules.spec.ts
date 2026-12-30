/**
 * The three coverage rules, from import to report in real Obsidian. A vault holds
 * a framework imported before recipes could say which controls are withdrawn, with
 * approved evidence. The person refreshes it with the built-in recipe, mistypes one
 * expiry date, and reads the report, the evidence window and the evidence view.
 *
 * Invented rows in the shape of the NIST CSF 2.0 workbook.
 */
import { browser } from '@wdio/globals';
import { expect } from 'expect';
import recipe from '../../recipes/import/nist-csf-2-linked.json';
import { removeFixtures } from './helpers/acceptance-vault';
import { captureThemes } from './helpers/capture-themes';
import { choose, coverageReport, generate, linkEvidence, next, WIZARD, wizardText } from './helpers/own-list-journey';
import { closeImportWizard, openImportWizard } from './helpers/wizard-modal';
import { requireFrontmatterIndexed } from './helpers/vault-readiness';

const ROOT = 'Frameworks/Coverage-rules';
const EVIDENCE = 'RulesEvidence';
const VIEW = `${EVIDENCE}/One control.base`;
const REPORT = 'Reports/Evidence coverage - nist-csf-2.md';
const ROWS = [
	['ZZ.AA-01: Invented access outcome', 'Ex1: Invented example'],
	['ZZ.AA-02: [Withdrawn: Incorporated into ZZ.AA-01]', ''],
	['ZZ.AA-03: Withdrawn consent is honored within a day', 'Ex1: Invented example'],
	['ZZ.AA-04: Invented logging outcome', 'Ex1: Invented example'],
];
const COLUMNS = ['Subcategory', 'Implementation Examples'];
const note = (id: string) => `${ROOT}/ZZ/ZZ.AA/${id}.md`;
const properties = (path: string) => browser.executeObsidian(({ app }, path) => app.metadataCache.getCache(path)?.frontmatter as Record<string, any> | undefined, path);
const junctionOf = (curie: string) => browser.executeObsidian(({ app }, curie) => app.vault.getMarkdownFiles()
	.find((file) => { const fm = app.metadataCache.getFileCache(file)?.frontmatter; return fm?.kind === 'junction-note' && fm.subject_curie === curie; })?.path ?? '', curie);
const today = () => browser.execute(() => { const d = new Date(); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-'); });

async function showReport(heading: string, screenshot: string) {
	await browser.executeObsidian(async ({ app }, { path, heading }) => {
		await app.workspace.getLeaf(false).openFile(app.vault.getFileByPath(path)!, { state: { mode: 'preview' }, eState: { subpath: `#${heading}` } });
	}, { path: REPORT, heading });
	await browser.waitUntil(() => browser.execute((heading) => {
		const el = Array.from(document.querySelectorAll('.workspace-leaf.mod-active .markdown-preview-view h2, .workspace-leaf.mod-active .markdown-preview-view h3')).find((item) => item.textContent === heading);
		el?.scrollIntoView({ block: 'start' });
		return !!el;
	}, heading), { timeout: 15_000, timeoutMsg: `The report does not show "${heading}"` });
	await captureThemes(screenshot);
}

describe('The three coverage rules', function () {
	this.timeout(240_000);

	before(async () => {
		const before = structuredClone(recipe) as any;
		delete before.source.withdrawn;
		const result = await browser.executeObsidian(async ({ app }, args) => {
			// @ts-expect-error internal plugin API
			const plugin = app.plugins.plugins.crosswalker;
			Object.assign(plugin.settings, { enableConfigSuggestions: false, enableDraftSessions: false, autoApplyExactMatch: false, enableShapeWorkbench: true });
			await app.vault.createFolder(args.evidence);
			await app.vault.create(`${args.evidence}/Audit log.md`, '# Audit log\n');
			const rows = args.rows.map((row) => Object.fromEntries(args.columns.map((column, i) => [column, row[i]])));
			return plugin.runImport({ columns: args.columns, rows, rowCount: rows.length, source: { type: 'csv' } },
				{ name: 'shape-workbench', mapping: { hierarchy: [], frontmatter: [], links: [], body: [], filename: { template: '{Subcategory|split(:,0)|fs-safe}.md', sanitize: true } } },
				{ basePath: args.root, overwriteMode: 'replace', createFolders: true, strictValidation: true, sourceFileName: 'invented.csv', recipeOverride: args.recipe });
		}, { rows: ROWS, columns: COLUMNS, root: ROOT, evidence: EVIDENCE, recipe: before });
		expect(result).toMatchObject({ success: true, errors: [] });
		await requireFrontmatterIndexed({ pathPrefixes: ['ZZ.AA-01', 'ZZ.AA-02', 'ZZ.AA-03', 'ZZ.AA-04'].map(note), expectedCount: 4, requireKeys: ['_crosswalker'] });
	});
	after(async () => {
		await closeImportWizard();
		await removeFixtures(REPORT, ROOT, EVIDENCE);
	});

	it('leaves the vault as it was until a refresh with a recipe that names withdrawn controls', async () => {
		for (const id of ['ZZ.AA-01', 'ZZ.AA-02', 'ZZ.AA-03']) await linkEvidence(note(id), `${EVIDENCE}/Audit log.md`, false);
		const report = await coverageReport('nist-csf-2');
		expect(report).toMatch(/\| Fully covered \| 3 \| 75% \|/);
		expect(report).not.toContain('Withdrawn controls');
	});

	it('takes the withdrawn control out on a refresh through the wizard, keeps the other approvals, and says so', async () => {
		const set = (await properties(note('ZZ.AA-01')))!._crosswalker.import_set.id as string;
		const approved = (await properties(note('ZZ.AA-01')))!._crosswalker.review_cid as string;
		expect(await openImportWizard()).toMatchObject({ opened: true });
		await browser.execute((csv, wizard) => {
			const input = document.querySelector<HTMLInputElement>(`${wizard} input[type=file]`)!;
			const transfer = new DataTransfer();
			transfer.items.add(new File([csv], 'invented.csv', { type: 'text/csv' }));
			input.files = transfer.files;
			input.dispatchEvent(new Event('change'));
		}, [COLUMNS, ...ROWS].map((row) => row.map((cell) => `"${cell}"`).join(',')).join('\n'), WIZARD);
		await browser.waitUntil(() => browser.execute((wizard) => {
			const button = document.querySelector<HTMLButtonElement>(`${wizard} button.crosswalker-step-continue`);
			if (!button || button.disabled) return false;
			button.click();
			return true;
		}, WIZARD), { timeout: 20_000, timeoutMsg: 'The wizard did not read the file' });
		await browser.$(`${WIZARD} .crosswalker-recognized-card`).waitForDisplayed({ timeout: 20_000 });
		await browser.$(`${WIZARD} .crosswalker-recognized-actions button.mod-cta`).click();
		await browser.waitUntil(() => browser.execute((wizard) => Array.from(document.querySelectorAll(`${wizard} .setting-item-name`)).some((el) => el.textContent === 'Import set'), WIZARD), { timeout: 30_000, timeoutMsg: 'The review step did not open' });
		await choose('Import set', set);
		await next('If files exist');
		await choose('If files exist', 'replace');
		await generate();
		await browser.waitUntil(async () => (await wizardText()).includes('Generation results'), { timeout: 40_000, timeoutMsg: 'The results did not open' });
		const results = await wizardText();
		expect(results).toContain('The publisher marks 1 control in this file as withdrawn.');
		expect(results).toContain('1 approved evidence link no longer counts because the publisher withdrew its control');
		expect(results).toContain('Withdrawn controls with approved evidence');
		expect(results).not.toContain('Evidence that needs another look');
		await captureThemes('coverage-rules-results');
		await closeImportWizard();

		await browser.waitUntil(async () => (await properties(note('ZZ.AA-02')))?._crosswalker.withdrawn_in_source === true, { timeout: 20_000, timeoutMsg: 'Obsidian did not index the mark' });
		expect((await properties(note('ZZ.AA-01')))!._crosswalker.review_cid).toBe(approved);
		expect((await properties(note('ZZ.AA-03')))!._crosswalker.withdrawn_in_source).toBeUndefined();
		expect(await coverageReport('nist-csf-2')).toMatch(/\| Fully covered \| 2 \| 66\.7% \|[\s\S]*\| \*\*Total\*\* \| \*\*3\*\* \|/);
	});

	it('counts evidence through its last day, and not at all while a date cannot be read', async () => {
		const dates: Array<[string, string]> = [['nist-csf-2:ZZ.AA-01', await today()], ['nist-csf-2:ZZ.AA-03', '31 Dec 2099']];
		for (const [curie, date] of dates) {
			const link = await junctionOf(curie);
			await browser.executeObsidian(async ({ app }, { link, date }) => { await app.fileManager.processFrontMatter(app.vault.getFileByPath(link)!, (fm) => { fm.expires_at = date; }); }, { link, date });
			await browser.waitUntil(async () => (await properties(link))?.expires_at === date, { timeout: 20_000, timeoutMsg: 'The date was not indexed' });
		}
		const report = await coverageReport('nist-csf-2');
		expect(report).toMatch(/\| Fully covered \| 1 \| 33\.3% \|/);
		expect(report).toContain('1 link does not count because of a date Crosswalker cannot use');
		expect(report).toMatch(/### Dates to fix[\s\S]*\| nist-csf-2:ZZ\.AA-03 \| expiry date “31 Dec 2099” \|/);
		expect(report).toMatch(/## Withdrawn controls[\s\S]*ZZ\.AA-02\.md[^\n]*\[\[Evidence\/Junctions\/[^\n]*\[\[RulesEvidence\/Audit log/);
		await showReport('Summary', 'coverage-rules-summary');
		await showReport('Dates to fix', 'coverage-rules-dates');
		await showReport('Withdrawn controls', 'coverage-rules-withdrawn');
	});

	it('says the same in the evidence window and in the evidence view', async () => {
		await browser.executeObsidian(async ({ app }, path) => { await app.workspace.getLeaf(false).openFile(app.vault.getFileByPath(path)!); }, note('ZZ.AA-02'));
		await browser.executeObsidianCommand('crosswalker:link-evidence-to-control');
		await browser.waitUntil(() => browser.execute(() => document.querySelector<HTMLElement>('.modal-container')?.innerText.includes('is marked as withdrawn by its publisher') ?? false), { timeout: 10_000, timeoutMsg: 'The evidence window did not say why' });
		await captureThemes('coverage-rules-evidence-window');
		await browser.keys('Escape');

		const grid = '.workspace-leaf.mod-active .crosswalker-control-evidence';
		for (const [id, expected, screenshot] of [
			['ZZ.AA-01', 'Fully covered: 1 of 1 link counts.', ''],
			['ZZ.AA-02', 'nist-csf-2:ZZ.AA-02 is marked as withdrawn by its publisher, so it has no coverage.', ''],
			['ZZ.AA-03', 'No. Fix the expiry date “31 Dec 2099”.', 'coverage-rules-evidence-view'],
		]) {
			await removeFixtures(VIEW);
			await browser.executeObsidian(async ({ app }, { path, id }) => {
				const file = await app.vault.create(path, `filters:\n  and:\n    - 'kind == "junction-note"'\n    - 'subject_curie == "nist-csf-2:${id}"'\nviews:\n  - type: crosswalker-evidence\n    name: Counts today\n`);
				await app.workspace.getLeaf(false).openFile(file);
			}, { path: VIEW, id });
			await browser.waitUntil(() => browser.execute((grid, expected) => document.querySelector(grid)?.textContent?.includes(expected) ?? false, grid, expected),
				{ timeout: 30_000, timeoutMsg: `The evidence view never said "${expected}"` });
			if (screenshot) await captureThemes(screenshot);
		}
	});
});
