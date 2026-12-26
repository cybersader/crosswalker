/**
 * Routine upkeep of a person's own list, start to finish in real Obsidian: import
 * it through the wizard, approve evidence for every control, refresh the list with
 * a new owner, a new review date and one changed requirement, and read both the
 * results screen and the coverage report.
 *
 * Invented data only.
 */
import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { removeFixtures } from './helpers/acceptance-vault';
import { captureThemes } from './helpers/capture-themes';
import { choose, coverageReport, generate, linkEvidence, next, readSource, show, WIZARD, wizardText } from './helpers/own-list-journey';
import { closeImportWizard } from './helpers/wizard-modal';
import { requireFrontmatterIndexed } from './helpers/vault-readiness';

const ROOT = 'Frameworks/upkeep-controls';
const EVIDENCE = 'TrackingEvidence';
const SOURCE = 'upkeep-controls.csv';
const TITLES = ['Review access', 'Remove leavers', 'Lock screens', 'Encrypt laptops'];
const row = (n: number, owner = 'IT', date = '2026-01-05', text = `${TITLES[n - 1]} without exception, and keep a record of it for the next audit.`) =>
	`AC-${n},${TITLES[n - 1]},"${text}",${owner},${date},High`;
const list = (rows = [1, 2, 3, 4].map((n) => row(n))) => ['Control ID,Control Name,Description,Owner,Last Reviewed,Priority', ...rows].join('\n');

const chips = () => browser.execute((wizard) => Array.from(document.querySelectorAll(`${wizard} .crosswalker-tracking-chip`)).map((el) => el.textContent), WIZARD);
const press = (selector: string, text?: string) => browser.execute((selector, text) => {
	const button = Array.from(document.querySelectorAll<HTMLElement>(selector)).find((el) => !text || el.textContent === text);
	if (!button) throw new Error(`No ${selector} ${text ?? ''}`);
	button.click();
}, `${WIZARD} ${selector}`, text);
const properties = (title: string) => browser.executeObsidian(({ app }, path) => app.metadataCache.getCache(path)?.frontmatter as Record<string, any> | undefined, `${ROOT}/${title}.md`);

describe('Approvals and tracking details', function () {
	this.timeout(240_000);

	before(async () => {
		await browser.executeObsidian(async ({ app }, folder) => {
			// @ts-expect-error internal plugin API
			const plugin = app.plugins.plugins.crosswalker;
			plugin.settings.enableConfigSuggestions = false;
			plugin.settings.enableShapeWorkbench = false;
			plugin.settings.enableDraftSessions = false;
			if (!app.vault.getFolderByPath(folder)) await app.vault.createFolder(folder);
			await app.vault.create(`${folder}/Audit log.md`, '# Audit log\n');
		}, EVIDENCE);
	});
	after(async () => {
		await closeImportWizard();
		await removeFixtures('Reports/Evidence coverage - upkeep-controls.md', ROOT, EVIDENCE);
	});

	it('keeps approvals through upkeep and says which one a changed requirement affects', async () => {
		await readSource(list(), SOURCE);
		expect(await chips()).toEqual(['Owner', 'Last Reviewed']);
		await show('.crosswalker-tracking-columns', 'tracking-columns-choose');

		// Take one off, then find it again in the searchable list.
		await press('.crosswalker-tracking-chip[aria-label="Remove Owner"]');
		expect(await chips()).toEqual(['Last Reviewed']);
		await press('.crosswalker-tracking-columns button', 'Add a column');
		await browser.$('.prompt .suggestion-item').waitForDisplayed();
		expect(await browser.execute(() => Array.from(document.querySelectorAll('.prompt .suggestion-item')).map((el) => el.textContent))).toEqual(['Owner', 'Priority']);
		await captureThemes('tracking-columns-add');
		await browser.$('.prompt-input').setValue('own');
		await browser.keys('Enter');
		await browser.waitUntil(async () => (await chips()).length === 2, { timeout: 10_000, timeoutMsg: 'The column was not added' });
		await next('Preview output');
		expect(await chips()).toEqual(['Last Reviewed', 'Owner']);
		await show('.crosswalker-tracking-columns', 'tracking-columns-review');
		await next('Generate notes');
		await generate();
		await requireFrontmatterIndexed({ pathPrefixes: TITLES.map((title) => `${ROOT}/${title}.md`), expectedCount: 4, requireKeys: ['_crosswalker'] });
		await closeImportWizard();
		expect((await properties(TITLES[0]))!._crosswalker.import_set.tracking_columns).toEqual(['Last Reviewed', 'Owner']);

		for (const title of TITLES) await linkEvidence(`${ROOT}/${title}.md`, `${EVIDENCE}/Audit log.md`, false);
		expect(await coverageReport('upkeep-controls')).toMatch(/\| Fully covered \| 4 \| 100%/);

		await readSource(list([row(1, 'Facilities'), row(2, 'IT', '2026-06-01'), row(3, 'IT', '2026-01-05', 'Screens lock after five minutes, and nobody is excepted from this rule.'), row(4)]), SOURCE);
		await next('Preview output');
		await next('Generate notes');
		await choose('Import set', (await properties(TITLES[0]))!._crosswalker.import_set.id as string);
		await browser.waitUntil(async () => (await wizardText()).includes('Changes to these columns do not affect approvals: Last Reviewed, Owner, as chosen when this was first imported.'), { timeout: 20_000 });
		expect(await chips()).toEqual([]);
		await choose('If files exist', 'replace');
		await show('.crosswalker-tracking-recorded', 'tracking-columns-refresh');
		await generate();
		await browser.waitUntil(async () => (await wizardText()).includes('Generation results'), { timeout: 40_000, timeoutMsg: 'The results did not open' });
		const results = await wizardText();
		expect(results).toContain('Only tracking details changed on 2 controls');
		expect(results).toContain('1 approved evidence link needs another look because the requirement changed on 1 control.');
		expect(await browser.execute((wizard) => Array.from(document.querySelectorAll(`${wizard} .crosswalker-affected-controls strong`)).map((el) => el.textContent), WIZARD)).toEqual(['upkeep-controls:AC-3']);
		await captureThemes('tracking-columns-results');
		await press('.crosswalker-affected-controls button', 'Open note');
		await browser.waitUntil(() => browser.executeObsidian(({ app }, path) => app.workspace.getActiveFile()?.path === path, `${ROOT}/Lock screens.md`), { timeout: 10_000, timeoutMsg: 'The note did not open' });
		await closeImportWizard();

		// The notes follow the file, and only the changed requirement lost its evidence.
		await browser.waitUntil(async () => (await properties(TITLES[0]))?.owner === 'Facilities' && String((await properties(TITLES[1]))?.last_reviewed) === '2026-06-01', { timeout: 20_000, timeoutMsg: 'The notes did not follow the file' });
		const report = await coverageReport('upkeep-controls');
		expect(report).toMatch(/\| Fully covered \| 3 \| 75%/);
		expect(report).toContain('upkeep-controls:AC-3]] | 1 |');
		expect(report).toContain('The control changed after this link was approved.');
		await browser.executeObsidian(async ({ app }) => {
			await app.workspace.getLeaf(false).openFile(app.workspace.getActiveFile()!, { state: { mode: 'preview' } });
		});
		await browser.$('.workspace-leaf.mod-active .markdown-preview-view table').waitForDisplayed();
		await captureThemes('tracking-columns-report');

		await linkEvidence(`${ROOT}/Lock screens.md`, `${EVIDENCE}/Audit log.md`, true);
		expect(await coverageReport('upkeep-controls')).toMatch(/\| Fully covered \| 4 \| 100%/);
	});

	it('offers the same choice in the live mapping workbench', async () => {
		await removeFixtures(ROOT);
		await browser.executeObsidian(({ app }) => {
			// @ts-expect-error internal plugin API
			app.plugins.plugins.crosswalker.settings.enableShapeWorkbench = true;
		});
		await readSource(list(), SOURCE);
		expect(await chips()).toEqual(['Owner', 'Last Reviewed']);
		await show('.crosswalker-tracking-columns', 'tracking-columns-workbench');
		await press('.crosswalker-tracking-chip[aria-label="Remove Owner"]');
		await next('Review and confirm');
		expect(await chips()).toEqual(['Last Reviewed']);
		await next('Generate notes');
		await generate();
		const recorded = () => browser.executeObsidian(({ app }, root) => app.vault.getMarkdownFiles()
			.filter((file) => file.path.startsWith(`${root}/`) && app.metadataCache.getFileCache(file)?.frontmatter?.source_order)
			.map((file) => app.metadataCache.getFileCache(file)!.frontmatter!._crosswalker.import_set.tracking_columns as string[]), ROOT);
		await browser.waitUntil(async () => (await recorded()).length === 4, { timeout: 40_000, timeoutMsg: 'The workbench import did not finish' });
		expect(await recorded()).toEqual(Array(4).fill(['Last Reviewed']));
	});
});
