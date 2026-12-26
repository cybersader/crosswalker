/**
 * A control that the publisher removed, start to finish in real Obsidian: import a
 * list through the wizard, approve evidence for every control, refresh with a list
 * that lacks one, read the results and the coverage report, then put it back.
 *
 * Invented data only.
 */
import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { removeFixtures } from './helpers/acceptance-vault';
import { captureThemes } from './helpers/capture-themes';
import { choose, coverageReport, generate, linkEvidence, next, readSource, WIZARD, wizardText } from './helpers/own-list-journey';
import { closeImportWizard } from './helpers/wizard-modal';
import { requireFrontmatterIndexed } from './helpers/vault-readiness';

const ROOT = 'Frameworks/shrinking-controls';
const EVIDENCE = 'RemovedEvidence';
const SOURCE = 'shrinking-controls.csv';
const TITLES = ['Review access', 'Remove leavers', 'Lock screens', 'Encrypt laptops'];
const note = (title: string) => `${ROOT}/${title}.md`;
const list = (numbers: number[]) => ['Control ID,Control Name,Description',
	...numbers.map((n) => `AC-${n},${TITLES[n - 1]},"${TITLES[n - 1]} without exception, and keep a record of it for the next audit."`)].join('\n');
const properties = (title: string) => browser.executeObsidian(({ app }, path) => app.metadataCache.getCache(path)?.frontmatter as Record<string, any> | undefined, note(title));
const read = (path: string) => browser.executeObsidian(({ app }, path) => app.vault.adapter.read(path), path);

async function refresh(numbers: number[]) {
	const set = (await properties(TITLES[1]))!._crosswalker.import_set.id as string;
	await readSource(list(numbers), SOURCE);
	await next('Preview output');
	await next('Generate notes');
	await choose('Import set', set);
	await choose('If files exist', 'replace');
	await generate();
}

describe('A control the publisher removed', function () {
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
		await removeFixtures('Reports/Evidence coverage - shrinking-controls.md', ROOT, EVIDENCE);
	});

	it('leaves the total, is listed apart with its evidence, and counts again when it returns', async () => {
		await readSource(list([1, 2, 3, 4]), SOURCE);
		await next('Preview output');
		await next('Generate notes');
		await generate();
		await requireFrontmatterIndexed({ pathPrefixes: TITLES.map(note), expectedCount: 4, requireKeys: ['_crosswalker'] });
		await closeImportWizard();
		for (const title of TITLES) await linkEvidence(note(title), `${EVIDENCE}/Audit log.md`, false);
		expect(await coverageReport('shrinking-controls')).toMatch(/\| Fully covered \| 4 \| 100%/);
		const before = await read(note(TITLES[0]));

		await refresh([2, 3, 4]);
		await browser.waitUntil(async () => (await wizardText()).includes('Generation results'), { timeout: 40_000, timeoutMsg: 'The results did not open' });
		const results = await wizardText();
		expect(results).toContain('Controls no longer in the source');
		expect(results).toContain('shrinking-controls:AC-1');
		expect(results).toContain('Nothing was moved or deleted');
		await browser.execute((wizard) => document.querySelector(`${wizard} .crosswalker-left-controls-list`)?.scrollIntoView({ block: 'center' }), WIZARD);
		await captureThemes('removed-controls-results');
		await closeImportWizard();
		expect((await read(note(TITLES[0]))).replace('  removed_from_source: true\n', '')).toBe(before);

		await browser.waitUntil(async () => (await properties(TITLES[0]))?._crosswalker.removed_from_source === true, { timeout: 20_000, timeoutMsg: 'Obsidian did not index the mark' });
		const report = await coverageReport('shrinking-controls');
		expect(report).toMatch(/\| Fully covered \| 3 \| 100%/);
		expect(report).toMatch(/\| \*\*Total\*\* \| \*\*3\*\* \|/);
		expect(report).toMatch(/## Controls no longer in the source[\s\S]*Review access\.md\\\|[^\n]*AC-1[^\n]*\[\[Evidence\/Junctions\/[^\n]*\[\[RemovedEvidence\/Audit log/);
		await browser.executeObsidian(async ({ app }) => {
			await app.workspace.getLeaf(false).openFile(app.workspace.getActiveFile()!, { state: { mode: 'preview' } });
		});
		await browser.$('.workspace-leaf.mod-active .markdown-preview-view table').waitForDisplayed();
		await browser.execute(() => Array.from(document.querySelectorAll('.workspace-leaf.mod-active .markdown-preview-view h2')).find((el) => el.textContent === 'Summary')?.scrollIntoView({ block: 'start' }));
		await captureThemes('removed-controls-report');
		// The links in the report open the real notes.
		await browser.waitUntil(() => browser.execute(() => {
			const link = Array.from(document.querySelectorAll<HTMLAnchorElement>('.workspace-leaf.mod-active .markdown-preview-view a.internal-link')).find((el) => el.textContent?.includes('AC-1'));
			link?.scrollIntoView({ block: 'center' });
			return !!link && !link.classList.contains('is-unresolved');
		}), { timeout: 10_000, timeoutMsg: 'The removed control is not linked' });
		await captureThemes('removed-controls-report-list');

		// Evidence for it would not count, so the window does not take any.
		await browser.executeObsidian(async ({ app }, path) => { await app.workspace.getLeaf(false).openFile(app.vault.getFileByPath(path)!); }, note(TITLES[0]));
		await browser.executeObsidianCommand('crosswalker:link-evidence-to-control');
		await browser.waitUntil(() => browser.execute(() => document.querySelector<HTMLElement>('.modal-container')?.innerText.includes('is no longer in its source') ?? false), { timeout: 10_000, timeoutMsg: 'The evidence window did not say why' });
		await captureThemes('removed-controls-evidence-window');
		await browser.keys('Escape');

		await refresh([1, 2, 3, 4]);
		await browser.waitUntil(async () => (await properties(TITLES[0]))?._crosswalker.removed_from_source === undefined, { timeout: 40_000, timeoutMsg: 'The mark did not come off' });
		await closeImportWizard();
		const back = await coverageReport('shrinking-controls');
		expect(back).toMatch(/\| Fully covered \| 4 \| 100%/);
		expect(back).not.toContain('Controls no longer in the source');
	});
});
