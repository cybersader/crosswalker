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
import { closeImportWizard, openImportWizard } from './helpers/wizard-modal';
import { requireFrontmatterIndexed } from './helpers/vault-readiness';

const ROOT = 'Frameworks/team-controls';
const EVIDENCE = 'IdentityEvidence';
const REPORT = 'Reports/Evidence coverage - team-controls.md';
const HEADER = 'Control ID,Control Name,Owner';
const TITLES = ['Review access', 'Remove leavers', 'Lock screens', 'Encrypt laptops'];
const list = (titles = TITLES) => [HEADER, ...titles.map((title, i) => `AC-${i + 1},${title},IT`)].join('\n');
const WIZARD = '.crosswalker-wizard-modal';

async function readSource(csv: string) {
	expect(await openImportWizard()).toMatchObject({ opened: true });
	await browser.execute((csv, wizard) => {
		const input = document.querySelector<HTMLInputElement>(`${wizard} input[type=file]`)!;
		const transfer = new DataTransfer();
		transfer.items.add(new File([csv], 'team-controls.csv', { type: 'text/csv' }));
		input.files = transfer.files;
		input.dispatchEvent(new Event('change'));
	}, csv, WIZARD);
	await next('Recognize each control by');
}

async function next(expected: string) {
	await browser.waitUntil(() => browser.execute((wizard) => {
		const button = document.querySelector<HTMLButtonElement>(`${wizard} button.crosswalker-step-continue`);
		if (!button || button.disabled) return false;
		button.click();
		return true;
	}, WIZARD), { timeout: 20_000, timeoutMsg: 'The wizard offered no way forward' });
	await browser.waitUntil(async () => (await wizardText()).includes(expected),
		{ timeout: 30_000, timeoutMsg: `The wizard never showed "${expected}"` });
}

const wizardText = () => browser.execute((wizard) => document.querySelector<HTMLElement>(wizard)?.innerText ?? '', WIZARD);

/** Bring one part of the wizard into view, then photograph both themes. */
async function show(selector: string, name: string) {
	await browser.execute((selector) => document.querySelector(selector)?.scrollIntoView({ block: 'center' }), `${WIZARD} ${selector}`);
	await captureThemes(name);
}

async function choose(setting: string, value: string) {
	await browser.execute((setting, value, wizard) => {
		const item = Array.from(document.querySelectorAll<HTMLElement>(`${wizard} .setting-item`))
			.find((el) => el.querySelector('.setting-item-name')?.textContent === setting);
		const select = item?.querySelector('select');
		if (!select) throw new Error(`No "${setting}" choice in the wizard`);
		select.value = value;
		select.dispatchEvent(new Event('change'));
	}, setting, value, WIZARD);
}

async function generate() {
	await browser.execute((wizard) => {
		const button = Array.from(document.querySelectorAll<HTMLButtonElement>(`${wizard} button`)).find((el) => el.textContent === 'Generate');
		if (!button) throw new Error('No Generate button');
		button.click();
	}, WIZARD);
}

const controls = () => browser.executeObsidian(({ app }, root) => Object.fromEntries(app.vault.getMarkdownFiles()
	.filter((file) => file.path.startsWith(`${root}/`) && app.metadataCache.getFileCache(file)?.frontmatter?.control_id)
	.map((file) => [file.basename, app.metadataCache.getFileCache(file)!.frontmatter!.curie as string])), ROOT);

const link = () => browser.executeObsidian(({ app }) => {
	const file = app.vault.getMarkdownFiles().find((file) => app.metadataCache.getFileCache(file)?.frontmatter?.kind === 'junction-note'
		&& app.metadataCache.getFileCache(file)?.frontmatter?.subject_curie === 'team-controls:AC-1');
	return file ? { path: file.path, fm: app.metadataCache.getFileCache(file)!.frontmatter as Record<string, any> } : null;
});

async function linkEvidence(control: string, again: boolean) {
	await browser.executeObsidianCommand('crosswalker:link-evidence-to-control');
	await browser.$('.modal-container .dropdown').waitForDisplayed();
	const item = (name: string) => browser.execute((name) => Array.from(document.querySelectorAll<HTMLElement>('.modal-container .setting-item'))
		.find((el) => el.querySelector('.setting-item-name')?.textContent === name && el.offsetParent !== null)?.innerText ?? '', name);
	await browser.execute((control, evidence) => {
		const items = Array.from(document.querySelectorAll<HTMLElement>('.modal-container .setting-item'));
		const field = (name: string) => items.find((el) => el.querySelector('.setting-item-name')?.textContent === name)!;
		const pick = field('Control').querySelector('select')!;
		pick.value = control;
		pick.dispatchEvent(new Event('change'));
		const input = field('Evidence').querySelector('input')!;
		input.value = evidence;
		input.dispatchEvent(new Event('input'));
		input.dispatchEvent(new Event('blur'));
	}, control, `${EVIDENCE}/Access review log.md`);
	if (again) {
		await browser.waitUntil(async () => (await item('Approve again')) !== '', { timeout: 20_000, timeoutMsg: 'The window did not offer to approve again' });
	}
	await browser.execute((again) => {
		const items = Array.from(document.querySelectorAll<HTMLElement>('.modal-container .setting-item'));
		const field = (name: string) => items.find((el) => el.querySelector('.setting-item-name')?.textContent === name)!;
		if (again) field('Approve again').querySelector<HTMLElement>('.checkbox-container')!.click();
		else for (const [name, value] of [['Coverage', 'full'], ['Status', 'approved']]) {
			const select = field(name).querySelector('select')!;
			select.value = value;
			select.dispatchEvent(new Event('change'));
		}
	}, again);
	if (!again) await captureThemes('identity-column-evidence-window');
	await browser.execute(() => Array.from(document.querySelectorAll('.modal-container button')).find((el) => el.textContent === 'Create link')!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
	await browser.waitUntil(() => browser.execute(() => !document.querySelector('.modal-container')), { timeout: 20_000, timeoutMsg: 'The evidence window did not close' });
}

async function coverage(): Promise<string> {
	await removeFixtures(REPORT);
	await browser.executeObsidianCommand('crosswalker:evidence-coverage-report');
	await browser.waitUntil(() => browser.execute(() => {
		// With one framework in the vault the report opens without asking.
		const option = Array.from(document.querySelectorAll<HTMLElement>('.prompt .suggestion-item')).find((el) => el.innerText.startsWith('team-controls'));
		option?.click();
		return !!option || !document.querySelector('.prompt');
	}), { timeout: 20_000, timeoutMsg: 'The report did not offer this list' });
	await browser.waitUntil(() => browser.executeObsidian(({ app }, path) => app.workspace.getActiveFile()?.path === path, REPORT),
		{ timeout: 30_000, timeoutMsg: 'The coverage report did not open' });
	return browser.executeObsidian(({ app }, path) => app.vault.adapter.read(path), REPORT);
}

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
		await readSource(`${list()}\n${many}\nAC-1,Approve access,IT\n,Back up files,IT`);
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
		await readSource(list());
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
		await linkEvidence(`${ROOT}/Review access.md`, false);
		await browser.waitUntil(async () => (await link()) !== null, { timeout: 20_000, timeoutMsg: 'The evidence link was not created' });
		expect(await coverage()).toMatch(/\| Fully covered \| 1 \| 25%/);

		// The publisher rewords one title. Refresh the same import.
		await readSource(list(['Review access every quarter', ...TITLES.slice(1)]));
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

		await linkEvidence(`${ROOT}/Review access every quarter.md`, true);
		const reviewed = await coverage();
		expect(reviewed).toMatch(/\| Fully covered \| 1 \| 25%/);
		expect(reviewed).toMatch(/\| \*\*Total\*\* \| \*\*4\*\*/);
	});
});
