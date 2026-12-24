/**
 * What an export says it leaves out, in real Obsidian: the replace window before
 * a typed table is written, and the notice after each mapping export. Both
 * storage forms, light and dark. Screenshots go to test-screenshots/.
 *
 * Synthetic data only.
 */
import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { importMappings, removeFixtures } from './helpers/acceptance-vault';

const OUT = path.resolve('test-screenshots');
const TOP = 'ExportOmissions';
const FOLDER = `${TOP}/Maps`;
const TYPED = `${FOLDER}.export.typed-mappings.tsv`;
const CROSSWALK = `${FOLDER}.export.tsv`;
const MODAL = '.crosswalker-typed-table-replace-confirmation';
const LEFT_OUT = 'Not in this file: review decisions on 2 mappings, reviewer names on 1, notes on 1, your own fields on 2 (owner, ticket). '
	+ `These stay in your vault. If the recipient should have them too, share a copy of the folder “${FOLDER}”, which keeps them.`;
// X-3 has no status, and X-4 is negated: the crosswalk file holds it, the typed table does not.
const UNAPPROVED = {
	typed: '2 of the 3 mappings in this file are not approved: 1 deprecated, 1 unset (no review status). The file does not mark which ones. Check them before you send the file.',
	crosswalk: '3 of the 4 mappings in this file are not approved: 1 deprecated, 2 unset (no review status). The file does not mark which ones. Check them before you send the file.',
};
const SKIPPED = '1 skipped (demo-a:X-4 → demo-b:Y-4): A typed mapping table cannot express negation.';

async function shoot(name: string) {
	for (const theme of ['light', 'dark']) {
		await browser.execute(value => {
			document.body.classList.toggle('theme-light', value === 'light');
			document.body.classList.toggle('theme-dark', value === 'dark');
		}, theme);
		await browser.pause(250);
		await browser.saveScreenshot(path.join(OUT, `export-omissions-${name}-${theme}.png`));
	}
}

async function run(command: string) {
	await browser.execute(() => document.querySelectorAll('.notice').forEach(el => el.remove()));
	await browser.executeObsidianCommand(`crosswalker:${command}`);
	await browser.waitUntil(() => browser.execute(folder => {
		const item = Array.from(document.querySelectorAll<HTMLElement>('.prompt .suggestion-item'))
			.find(el => el.getClientRects().length && el.innerText.trim() === folder);
		item?.click();
		return Boolean(item);
	}, FOLDER), { timeout: 10_000, timeoutMsg: 'The folder picker did not offer the mapping folder' });
}

async function notice() {
	let text = '';
	await browser.waitUntil(async () => {
		text = await browser.execute(() => Array.from(document.querySelectorAll('.notice'), el => el.textContent ?? '').find(t => t.startsWith('Exported')) ?? '');
		return text !== '';
	}, { timeout: 15_000, timeoutMsg: 'No export result appeared' });
	return text;
}

const read = (file: string) => browser.executeObsidian(({ app }, file) => app.vault.adapter.read(file), file);

describe('Exports say what they leave out', function () {
	this.timeout(240_000);
	let restore = false;
	before(async () => {
		mkdirSync(OUT, { recursive: true });
		restore = await browser.executeObsidian(({ app }) => {
			// @ts-expect-error Internal registry, real Crosswalker instance.
			const { settings } = app.plugins.plugins.crosswalker;
			const prior = settings.enableSssomExport;
			settings.enableSssomExport = true;
			return prior;
		});
	});
	afterEach(async () => removeFixtures(TOP));
	after(async () => browser.executeObsidian(({ app }, prior) => {
		// @ts-expect-error Internal registry, real Crosswalker instance.
		app.plugins.plugins.crosswalker.settings.enableSssomExport = prior;
	}, restore));

	for (const form of ['notes', 'table'] as const) {
		it(`names left-out fields and skipped mappings, ${form}`, async () => {
			await importMappings(FOLDER, [
				'demo-a:X-1\tskos:exactMatch\tdemo-b:Y-1\t1\t',
				'demo-a:X-2\tskos:broadMatch\tdemo-b:Y-2\t0.8\t',
				'demo-a:X-3\tskos:relatedMatch\tdemo-b:Y-3\t0.5\t',
				'demo-a:X-4\tskos:exactMatch\tdemo-b:Y-4\t1\tNOT',
			], form, 'urn:example:synthetic', ['predicate_modifier']);
			await browser.executeObsidian(async ({ app }, args) => {
				const local: Record<string, Record<string, string>> = {
					'demo-a:X-1': { review_status: 'approved', reviewer: 'Example reviewer', review_notes: 'Checked the scope', owner: 'Example team' },
					'demo-a:X-2': { review_status: 'deprecated', ticket: 'T-1' },
				};
				const files = app.vault.getFiles().filter(file => file.path.startsWith(`${args.folder}/`));
				if (args.form === 'notes') {
					for (const file of files) await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => { Object.assign(fm, local[String(fm.subject_id)]); });
					return;
				}
				await app.vault.process(files.find(file => file.path.endsWith('.mapping-table.tsv'))!, text => {
					const lines = text.split('\n');
					const start = lines.findIndex(line => !line.startsWith('#'));
					const columns = lines[start].split('\t');
					return lines.map((line, i) => {
						const cells = line.split('\t');
						const fields = i > start ? local[cells[columns.indexOf('subject_id')]] : undefined;
						if (!fields) return line;
						const { review_status, reviewer, review_notes, ...extra } = fields;
						const put = (column: string, value?: string) => { if (value) cells[columns.indexOf(column)] = value; };
						const json = (value: object) => `"${JSON.stringify(value).replace(/"/g, '""')}"`;
						put('review_status', review_status);
						put('reviewer', reviewer);
						if (review_notes) put('crosswalker_notes', json({ review_notes }));
						put('crosswalker_extra', json(extra));
						return cells.join('\t');
					}).join('\n');
				});
			}, { folder: FOLDER, form });
			if (form === 'notes') await browser.waitUntil(() => browser.executeObsidian(({ app }, folder) => app.vault.getMarkdownFiles()
				.filter(file => file.path.startsWith(`${folder}/`) && app.metadataCache.getFileCache(file)?.frontmatter?.review_status).length === 2, FOLDER),
			{ timeout: 10_000, timeoutMsg: 'Obsidian did not index the review fields' });

			await run('export-folder-as-typed-mapping-table');
			const typed = await notice();
			expect(typed).toContain(LEFT_OUT);
			expect(typed).toContain(SKIPPED);
			expect(typed).toContain(UNAPPROVED.typed);
			await shoot(`${form}-typed-notice`);
			const bytes = await read(TYPED);
			expect(bytes).not.toMatch(/approved|deprecated|Example|Checked|T-1|owner|ticket/);

			// The file exists now, so the next export asks before writing, and says it there.
			await run('export-folder-as-typed-mapping-table');
			await browser.$(MODAL).waitForDisplayed({ timeout: 10_000 });
			const asked = await browser.$(MODAL).getText();
			expect(asked).toContain(LEFT_OUT);
			expect(asked).toContain(SKIPPED);
			expect(asked).toContain(UNAPPROVED.typed);
			await shoot(`${form}-replace-window`);
			await browser.keys('Escape');
			await browser.$(MODAL).waitForExist({ reverse: true, timeout: 5_000 });
			expect(await read(TYPED)).toBe(bytes);

			await run('export-folder-as-crosswalk-mapping-file');
			const crosswalk = await notice();
			expect(crosswalk).toContain(LEFT_OUT);
			expect(crosswalk).toContain(UNAPPROVED.crosswalk);
			expect(crosswalk).not.toContain('skipped');
			await shoot(`${form}-crosswalk-notice`);
			expect(await read(CROSSWALK)).not.toMatch(/approved|deprecated|Example|Checked|T-1|owner|ticket/);
		});
	}
});
