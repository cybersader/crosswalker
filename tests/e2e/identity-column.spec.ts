/**
 * A person's own list, start to finish in real Obsidian: import it through the
 * wizard, approve evidence, reword a title in the file, refresh, and check that
 * the same control still has its evidence.
 *
 * The coverage report sets the link aside until someone looks at it again,
 * because the control's wording changed after it was approved. That is the
 * ordinary review rule for every import, so this follows its advice too.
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

const ROOT = 'Frameworks/team-controls';
const EVIDENCE = 'IdentityEvidence';
const REPORT = 'Reports/Evidence coverage - team-controls.md';
const HEADER = 'Control ID,Control Name,Owner';
const TITLES = ['Review access', 'Remove leavers', 'Lock screens', 'Encrypt laptops'];
const list = (titles = TITLES) => [HEADER, ...titles.map((title, i) => `AC-${i + 1},${title},IT`)].join('\n');
const SOURCE = 'team-controls.csv';
const LOG = `${EVIDENCE}/Access review log.md`;
const coverage = () => coverageReport('team-controls');

const controls = () => browser.executeObsidian(({ app }, root) => Object.fromEntries(app.vault.getMarkdownFiles()
	.filter((file) => file.path.startsWith(`${root}/`) && app.metadataCache.getFileCache(file)?.frontmatter?.control_id)
	.map((file) => [file.basename, app.metadataCache.getFileCache(file)!.frontmatter!.curie as string])), ROOT);

const link = () => browser.executeObsidian(({ app }) => {
	const file = app.vault.getMarkdownFiles().find((file) => app.metadataCache.getFileCache(file)?.frontmatter?.kind === 'junction-note'
		&& app.metadataCache.getFileCache(file)?.frontmatter?.subject_curie === 'team-controls:AC-1');
	return file ? { path: file.path, fm: app.metadataCache.getFileCache(file)!.frontmatter as Record<string, any> } : null;
});

describe('A list recognized by its ID column', function () {
	this.timeout(240_000);

	before(async () => {
		await browser.executeObsidian(async ({ app }, folder) => {
			// @ts-expect-error internal plugin API
			const plugin = app.plugins.plugins.crosswalker;
			plugin.settings.enableConfigSuggestions = false;
			plugin.settings.enableShapeWorkbench = false;
			plugin.settings.enableDraftSessions = false;
			if (!app.vault.getFolderByPath(folder)) await app.vault.createFolder(folder);
			await app.vault.create(`${folder}/Access review log.md`, '# Access review log\n');
		}, EVIDENCE);
	});
	after(async () => {
		await closeImportWizard();
		await removeFixtures(REPORT, ROOT, EVIDENCE);
	});

	it('names the rows it will refuse before anything is written', async () => {
		const many = Array.from({ length: 24 }, (_, i) => `B-${i + 1},Rule ${i + 1},IT`).join('\n');
		await readSource(`${list()}\n${many}\nAC-1,Approve access,IT\n,Back up files,IT`, SOURCE);
		await next('Preview output');
		await browser.waitUntil(async () => (await wizardText()).includes('2 rows will not become notes'), { timeout: 20_000 });
		const text = await wizardText();
		expect(text).toContain('Row 29, "Approve access", repeats the Control ID "AC-1" from row 1.');
		expect(text).toContain('Row 30, "Back up files", has no Control ID.');
		expect(text).toContain('All 28 previewed rows match');
		expect(text).toContain('24 more notes');
		await show('.crosswalker-refused-rows', 'identity-column-refused');
		await closeImportWizard();
		expect(await controls()).toEqual({});
	});

	it('imports a list, keeps its evidence through a reworded title, and lets the person approve it again', async () => {
		await readSource(list(), SOURCE);
		expect(await browser.execute((wizard) => document.querySelector<HTMLSelectElement>(`${wizard} .crosswalker-identity-column select`)?.value, WIZARD)).toBe('column:Control ID');
		await show('.crosswalker-identity-column', 'identity-column-choose');
		await next('Preview output');
		await show('.crosswalker-identity-column', 'identity-column-review');
		await next('Generate notes');
		await generate();
		await requireFrontmatterIndexed({ pathPrefixes: TITLES.map((title) => `${ROOT}/${title}.md`), expectedCount: 4, requireKeys: ['_crosswalker'] });
		expect(await controls()).toEqual(Object.fromEntries(TITLES.map((title, i) => [title, `team-controls:AC-${i + 1}`])));
		await closeImportWizard();

		// What a person adds: their own words, and evidence they approve.
		await browser.executeObsidian(async ({ app }, path) => {
			const file = app.vault.getFileByPath(path)!;
			await app.vault.append(file, '\nWe review this list with every team lead.\n');
		}, `${ROOT}/Review access.md`);
		await linkEvidence(`${ROOT}/Review access.md`, LOG, false, 'identity-column-evidence-window');
		await browser.waitUntil(async () => (await link()) !== null, { timeout: 20_000, timeoutMsg: 'The evidence link was not created' });
		expect(await coverage()).toMatch(/\| Fully covered \| 1 \| 25%/);

		// The publisher rewords one title. Refresh the same import.
		await readSource(list(['Review access every quarter', ...TITLES.slice(1)]), SOURCE);
		await next('Preview output');
		await next('Generate notes');
		const setId = await browser.executeObsidian(({ app }, path) => app.metadataCache.getCache(path)!.frontmatter!._crosswalker.import_set.id as string, `${ROOT}/Review access.md`);
		await choose('Import set', setId);
		await browser.waitUntil(async () => (await wizardText()).includes('Recognizing each control by: Control ID'), { timeout: 20_000 });
		await choose('If files exist', 'replace');
		await show('.crosswalker-identity-recorded', 'identity-column-refresh');
		await generate();
		await browser.waitUntil(async () => 'Review access every quarter' in await controls(), { timeout: 40_000, timeoutMsg: 'The note was not renamed' });
		// Obsidian asks before it changes links, as it does for any rename.
		await browser.waitUntil(() => browser.execute(() => {
			const button = Array.from(document.querySelectorAll('.modal-container button')).find((el) => el.textContent === 'Always update') as HTMLElement | undefined;
			button?.click();
			return !!button;
		}), { timeout: 20_000, timeoutMsg: 'Obsidian did not ask to update links' });
		await closeImportWizard();

		expect(await controls()).toEqual(Object.fromEntries(['Review access every quarter', ...TITLES.slice(1)].map((title, i) => [title, `team-controls:AC-${i + 1}`])));
		expect(await browser.executeObsidian(({ app }, path) => app.vault.adapter.read(path), `${ROOT}/Review access every quarter.md`)).toContain('We review this list with every team lead.');
		// The link now names the renamed note, and the approval is still recorded.
		await browser.waitUntil(async () => String((await link())?.fm.subject).includes('Review access every quarter'), { timeout: 20_000, timeoutMsg: 'The evidence link still names the old note' });
		expect((await link())!.fm).toMatchObject({ status: 'approved', coverage: 'full', subject_curie: 'team-controls:AC-1' });

		// Still four controls and the evidence is on AC-1, waiting for a second look.
		const changed = await coverage();
		expect(changed).toMatch(/\| \*\*Total\*\* \| \*\*4\*\*/);
		expect(changed).toContain('| [[Frameworks/team-controls/Review access every quarter.md\\|team-controls:AC-1]] | 1 |');
		expect(changed).toContain('The control changed after this link was approved.');
		await browser.executeObsidian(async ({ app }) => {
			await app.workspace.getLeaf(false).openFile(app.workspace.getActiveFile()!, { state: { mode: 'preview' } });
		});
		await browser.$('.workspace-leaf.mod-active .markdown-preview-view table').waitForDisplayed();
		await captureThemes('identity-column-report');

		await linkEvidence(`${ROOT}/Review access every quarter.md`, LOG, true);
		const reviewed = await coverage();
		expect(reviewed).toMatch(/\| Fully covered \| 1 \| 25%/);
		expect(reviewed).toMatch(/\| \*\*Total\*\* \| \*\*4\*\*/);
	});
});
