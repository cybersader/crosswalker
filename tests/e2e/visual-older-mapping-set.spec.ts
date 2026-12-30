/**
 * Issue 210 in real Obsidian: a mapping set written by an older release's own
 * code refreshes from the mapping import window and converts, with a review, a
 * personal field, body text, its file name and an inbound link kept. A set that
 * cannot be verified is refused in plain words and stays as it was.
 *
 * Fixtures and how they were made: tests/fixtures/older-mapping-sets/README.md.
 * Invented data only. Light and dark screenshots go to `test-screenshots/`.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { removeFixtures } from './helpers/acceptance-vault';
import { captureThemes } from './helpers/capture-themes';
import { requireFrontmatterIndexed } from './helpers/vault-readiness';

const SET = 'iset-rkwfn4';
const FOLDER = '_crosswalker/mappings/acme-to-beta';
const NOTE = `${FOLDER}/cw-acme-ac-1-ba7576e3bd-beta-b-10-6c289a188f.md`;
const LINKING = 'older-set-plan.md';
const OWN_TEXT = '\nMy own paragraph.\n';

interface Fixture { source: string; files: Record<string, string> }
const fixture = (name: string): Fixture =>
	JSON.parse(readFileSync(path.resolve('tests/fixtures/older-mapping-sets', `${name}.json`), 'utf8')) as Fixture;

const clean = () => removeFixtures(FOLDER, 'Frameworks/Acme', 'Frameworks/Beta', LINKING, `_crosswalker/import-sets/${SET}`);
const read = (file: string) => browser.executeObsidian(({ app }, target) => app.vault.adapter.read(target), file);
const readSet = () => browser.executeObsidian(async ({ app }, folder) => {
	const out: Record<string, string> = {};
	for (const file of app.vault.getFiles()) if (file.path.startsWith(`${folder}/`)) out[file.path] = await app.vault.read(file);
	return out;
}, FOLDER);

async function writeFiles(files: Record<string, string>): Promise<void> {
	await browser.executeObsidian(async ({ app }, entries) => {
		for (const [file, text] of Object.entries(entries)) {
			const parts = file.split('/').slice(0, -1);
			for (let i = 1; i <= parts.length; i++) {
				const folder = parts.slice(0, i).join('/');
				if (!app.vault.getFolderByPath(folder)) await app.vault.createFolder(folder);
			}
			await app.vault.create(file, text);
		}
	}, files);
	await requireFrontmatterIndexed({ pathPrefixes: FOLDER, expectedCount: 3, requireKeys: ['_crosswalker'] });
}

async function clickButton(label: string): Promise<void> {
	await browser.waitUntil(() => browser.execute((text) => {
		const button = Array.from(document.querySelectorAll<HTMLButtonElement>('.modal button')).find((item) => item.textContent?.trim() === text);
		if (!button || button.disabled) return false;
		button.click();
		return true;
	}, label), { timeout: 15_000, timeoutMsg: `Button "${label}" was not ready` });
}

/** The steps a person takes: paste the file, choose the set, import, read the results. */
async function refreshFromWindow(source: string): Promise<string> {
	await browser.executeObsidianCommand('crosswalker:import-sssom');
	await clickButton('Paste TSV');
	await browser.$('.modal textarea').waitForExist({ timeout: 10_000 });
	await browser.execute((text) => {
		const area = document.querySelector<HTMLTextAreaElement>('.modal textarea')!;
		area.value = text;
		area.dispatchEvent(new Event('input', { bubbles: true }));
	}, source);
	await clickButton('Use this TSV');
	await browser.waitUntil(() => browser.execute((id) => {
		const select = document.querySelector<HTMLSelectElement>('.crosswalker-import-set-review select');
		if (!select || !Array.from(select.options).some((option) => option.value === id)) return false;
		select.value = id;
		select.dispatchEvent(new Event('change'));
		return true;
	}, SET), { timeout: 30_000, timeoutMsg: 'The older set was not offered for refresh' });
	await browser.waitUntil(async () => (await browser.$('#crosswalker-sssom-preview').getText()).includes(`Refreshing ${SET}`), { timeout: 15_000 });
	await clickButton('Import');
	await browser.waitUntil(() => browser.execute(() => Array.from(document.querySelectorAll('.modal h2')).some((h) => h.textContent === 'SSSOM import results')),
		{ timeout: 60_000, timeoutMsg: 'The results did not open' });
	return browser.execute(() => document.querySelector('.modal .crosswalker-results-summary')!.parentElement!.textContent ?? '');
}

/** Every note of the set: the properties outside Crosswalker's record, the body, and the recorded digest. */
const parsedSet = () => browser.executeObsidian(async ({ app, obsidian }, folder) => {
	const out: Record<string, { own: Record<string, unknown>; body: string; digest?: string }> = {};
	for (const file of app.vault.getMarkdownFiles()) {
		if (!file.path.startsWith(`${folder}/`)) continue;
		const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(await app.vault.read(file))!;
		const { _crosswalker: record, ...own } = obsidian.parseYaml(match[1]) as Record<string, any>;
		out[file.path] = { own, body: match[2], digest: record?.recipe?.recipe_document_digest as string | undefined };
	}
	return out;
}, FOLDER);

/** Review one mapping through Obsidian's own property writer, which reformats the whole block. */
async function review(): Promise<void> {
	await browser.executeObsidian(async ({ app }, file) => {
		await app.fileManager.processFrontMatter(app.vault.getFileByPath(file)!, (fm: Record<string, unknown>) => {
			Object.assign(fm, { review_status: 'approved', reviewer: 'Sam Example', ticket: 'SEC-42' });
		});
	}, NOTE);
	await browser.waitUntil(() => browser.executeObsidian(({ app }, file) =>
		app.metadataCache.getFileCache(app.vault.getFileByPath(file)!)?.frontmatter?.reviewer === 'Sam Example', NOTE),
	{ timeout: 10_000, timeoutMsg: 'The review was not indexed' });
}

describe('Mapping sets made by older versions', function () {
	this.timeout(240_000);
	before(clean);
	after(async () => {
		await clean();
		await browser.executeObsidian(({ app }) => {
			// @ts-expect-error internal plugin API
			Object.assign(app.plugins.plugins.crosswalker.settings, { stacks: [], stackRuns: [] });
		});
	});

	it('refreshes a set from 0.1.3 and keeps everything a person added', async () => {
		const { source, files } = fixture('0.1.3-notes');
		files[NOTE] += OWN_TEXT;
		await writeFiles({ ...files, [LINKING]: `See [[${NOTE.replace(/\.md$/, '')}]].\n` });
		await review();
		const before = await parsedSet();

		const results = await refreshFromWindow(source);
		expect(results).toContain('This mapping set was made by an older version of Crosswalker, so it was upgraded first. The upgrade did not change its reviews, notes or links.');
		expect(results).toContain('Errors: 0');
		await captureThemes('visual-older-mapping-set-refreshed');
		await clickButton('Close');

		const after = await parsedSet();
		expect(before[NOTE].own).toMatchObject({ review_status: 'approved', reviewer: 'Sam Example', ticket: 'SEC-42' });
		for (const [file, note] of Object.entries(before)) {
			expect(after[file]).toMatchObject({ own: note.own, body: note.body });
			expect(note.digest ?? null).toBeNull();
			expect(after[file].digest).toMatch(/^sha256-/);
		}
		expect(await read(LINKING)).toContain(NOTE.replace(/\.md$/, ''));
		await browser.waitUntil(() => browser.executeObsidian(({ app }, [from, to]) =>
			app.metadataCache.resolvedLinks[from]?.[to] === 1, [LINKING, NOTE]), { timeout: 10_000, timeoutMsg: 'The inbound link no longer resolves' });
	});

	it('converts a set from 0.1.6 to a table from the workspace', async () => {
		await clean();
		const { files } = fixture('0.1.6-notes');
		await writeFiles(files);
		await review();
		// The stack run an older version recorded for this set, so its row and Convert button appear.
		await browser.executeObsidian(async ({ app }, id) => {
			// @ts-expect-error internal plugin API
			const plugin = app.plugins.plugins.crosswalker;
			const slot = { presetId: 'csf-80053', from: 'nist-csf-2', to: 'nist-800-53', kind: 'built-in' };
			plugin.settings.stacks = [{ id: 'stack-older1', label: 'Older stack', createdAt: '2026-10-01T12:00:00.000Z', slots: [], mappings: [slot], detail: 'everything' }];
			plugin.settings.stackRuns = [{ stackId: 'stack-older1', finishedAt: '2026-10-01T12:00:00.000Z', detail: 'everything', slotSets: {},
				mappingSets: { [`${slot.from}->${slot.to}:${slot.presetId}`]: { importSetId: id, sourceDigest: '', recipeDigest: '', sourceName: 'Older file' } } }];
		}, SET);
		await browser.executeObsidianCommand('crosswalker:open-crosswalker-workspace');
		const convertButton = browser.$(`.crosswalker-mapping-set-row[data-import-set="${SET}"]`).$('button=Convert to table');
		await convertButton.waitForExist({ timeout: 30_000 });
		await browser.execute((id) => {
			Array.from(document.querySelectorAll<HTMLButtonElement>(`.crosswalker-mapping-set-row[data-import-set="${id}"] button`))
				.find((button) => button.textContent?.trim() === 'Convert to table')?.click();
		}, SET);
		await clickButton('Convert to table');
		await browser.waitUntil(() => browser.execute(() => /^Conversion (finished|stopped)$/.test(document.querySelector('.crosswalker-conversion-modal .modal-title')?.textContent ?? '')),
			{ timeout: 60_000, timeoutMsg: 'The conversion did not end' });
		const text = await browser.$('.crosswalker-conversion-modal').getText();
		expect(text).toContain('Conversion finished');
		expect(text).toContain('3 mappings. 1 review carried over.');
		expect(text).toContain('so it was upgraded first');
		await captureThemes('visual-older-mapping-set-converted');
		await clickButton('Done');
		expect(await read(`${FOLDER}/acme-to-beta.mapping-table.tsv`)).toContain('Sam Example');
	});

	it('names every note that was edited by hand, each with what to put back', async () => {
		await clean();
		const { source, files } = fixture('0.1.6-notes');
		for (const file of Object.keys(files)) if (file.startsWith(FOLDER)) files[file] = files[file].replace(/^title: .*$/m, 'title: My own title');
		await writeFiles(files);
		const before = await readSet();
		const results = await refreshFromWindow(source);
		expect(results).toContain('3 files need attention before that. The upgrade changed nothing.');
		expect(results).toContain(`${NOTE}: Change its title property back to "acme:AC-1 -> beta:B-10".`);
		await captureThemes('visual-older-mapping-set-edited');
		await clickButton('Close');
		expect(await readSet()).toEqual(before);
	});

	it('refuses a set from 0.1.0 in plain words and leaves it alone', async () => {
		await clean();
		const { source, files } = fixture('0.1.0-notes');
		await writeFiles(files);
		const before = await readSet();
		const results = await refreshFromWindow(source);
		expect(results).toContain('did not save enough information to refresh or convert it safely. Nothing was changed');
		expect(results).toContain('import it as a new set');
		await captureThemes('visual-older-mapping-set-refused');
		await clickButton('Close');
		expect(await readSet()).toEqual(before);
	});
});
