/** An invented list loses a control while a different row fails. */
import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { removeFixtures } from './helpers/acceptance-vault';
import { captureThemes } from './helpers/capture-themes';
import { choose, coverageReport, generate, next, readSource, wizardText } from './helpers/own-list-journey';
import { closeImportWizard } from './helpers/wizard-modal';
import { requireFrontmatterIndexed } from './helpers/vault-readiness';

const framework = 'weekly-checks';
const root = `Frameworks/${framework}`;
const second = 'Frameworks/Other team';
const titles = ['Review access', 'Remove leavers', 'Lock screens', 'Encrypt laptops'];
const note = (title: string) => `${root}/${title}.md`;
const warning = 'Controls no longer in the source may still be counted.';

async function run(numbers: number[], set?: string, brokenQuote = false) {
	const rows = numbers.map(n => `AC-${n},${titles[n - 1]},${titles[n - 1]} each week and keep a record for the next audit.`);
	if (brokenQuote) rows[1] = rows[1].replace(',Lock screens each', ',"Lock screens each');
	await readSource(['Control ID,Control Name,Description', ...rows].join('\n'), `${framework}.csv`);
	await next('Preview output');
	await next('Generate notes');
	if (set) {
		await choose('Import set', set);
		await choose('If files exist', 'replace');
	}
	await generate();
	if (set) await browser.waitUntil(async () => (await wizardText()).includes('Generation results'), { timeout: 40_000 });
	else await requireFrontmatterIndexed({ pathPrefixes: titles.map(note), expectedCount: 4, requireKeys: ['_crosswalker'] });
	const result = await wizardText();
	if (result.includes('could not save the source check')) await captureThemes('coverage-refresh-save');
	await closeImportWizard();
	return result;
}

async function showReport(name: string, expected: string) {
	await browser.executeObsidian(async ({ app }) => {
		await app.workspace.getLeaf(false).openFile(app.workspace.getActiveFile()!, { state: { mode: 'preview' } });
	});
	await browser.waitUntil(() => browser.execute(text => {
		const view = document.querySelector<HTMLElement>('.workspace-leaf.mod-active .markdown-preview-view');
		// Keep the warning and the total together, clear of the status bar.
		view?.querySelector('h1')?.scrollIntoView({ block: 'start' });
		view?.querySelector('.callout[data-callout=warning]')?.scrollIntoView({ block: 'start' });
		return view?.innerText.includes(text);
	}, expected), { timeout: 15_000, timeoutMsg: `The report did not show ${expected}` });
	await captureThemes(`coverage-refresh-${name}`);
}

describe('What the coverage total includes', function () {
	this.timeout(180_000);
	after(async () => {
		await closeImportWizard();
		await removeFixtures(`Reports/Evidence coverage - ${framework}.md`, root, second);
	});

	it('warns until the same set completes a refresh and explains a combined total', async () => {
		await browser.executeObsidian(({ app }) => {
			// @ts-expect-error Internal registry in the disposable test vault.
			Object.assign(app.plugins.plugins.crosswalker.settings, { enableConfigSuggestions: false, enableShapeWorkbench: false, enableDraftSessions: false });
		});
		await run([1, 2, 3, 4]);
		const set = await browser.executeObsidian(({ app }, path) => app.metadataCache.getCache(path)?.frontmatter?._crosswalker.import_set.id, note(titles[0]));
		expect(await run([2, 3, 4, 4], set)).toContain('Missing controls were not checked');
		const partial = await coverageReport(framework);
		expect(partial.split('## Summary')[0]).toContain(warning);
		expect(partial).toContain('| **Total** | **4** |');
		await showReport('incomplete', warning);

		// Even an otherwise clean refresh must keep the wizard open if the old warning could not be cleared.
		await browser.executeObsidian(({ app }) => {
			const adapter = app.vault.adapter as typeof app.vault.adapter & { originalWrite: typeof app.vault.adapter.write };
			adapter.originalWrite = adapter.write;
			adapter.write = (path, ...args) => path.endsWith('/source-columns.json')
				? Promise.reject(new Error('disk full')) : adapter.originalWrite(path, ...args);
		});
		try {
			expect(await run([1, 2, 3, 4], set)).toContain('could not save the source check');
		} finally {
			await browser.executeObsidian(({ app }) => {
				const adapter = app.vault.adapter as typeof app.vault.adapter & { originalWrite?: typeof app.vault.adapter.write };
				adapter.write = adapter.originalWrite!;
				delete adapter.originalWrite;
			});
		}

		// The wizard needs a sample row to map columns. Supply the empty table to the native recipe entry.
		const empty = await browser.executeObsidian(({ app }, { framework, root, set }) => {
			// @ts-expect-error Internal registry in the disposable test vault.
			return app.plugins.plugins.crosswalker.runImportFromRecipe({ columns: ['Control ID', 'Control Name', 'Description'], rows: [], rowCount: 0 }, {
				recipe: framework, source: { ontology: framework, levels: ['control'] },
				target: { layout: [{ level: 'control', mechanism: 'file', template: '{Control Name}.md' }] },
			}, { basePath: root, sourceFileName: `${framework}.csv`, importSet: { id: set }, overwriteMode: 'replace' });
		}, { framework, root, set });
		expect(empty).toMatchObject({ orphansChecked: true, errors: [] });
		expect(await coverageReport(framework)).toContain('4 controls still counted');
		await showReport('empty', '4 controls still counted');

		await run([2, 3, 4], set, true);
		const unreadable = await coverageReport(framework);
		expect(unreadable).toContain('could not read the whole source');
		expect(unreadable).toContain('| **Total** | **4** |');
		await showReport('unreadable', 'could not read the whole source');

		await run([2, 3, 4], set);
		await browser.waitUntil(() => browser.executeObsidian(({ app }, path) => app.metadataCache.getCache(path)?.frontmatter?._crosswalker.removed_from_source === true, note(titles[0])), { timeout: 20_000 });
		const complete = await coverageReport(framework);
		expect(complete).not.toContain('The control total may be inaccurate');
		expect(complete).toContain('| **Total** | **3** |');
		await showReport('complete', 'Summary');

		const result = await browser.executeObsidian(({ app }, { framework, second }) => {
			// @ts-expect-error Internal registry in the disposable test vault.
			return app.plugins.plugins.crosswalker.runImportFromRecipe({ columns: ['id'], rows: [{ id: 'ZZ-1' }], rowCount: 1 }, {
				recipe: framework, source: { ontology: framework, levels: ['control'] },
				target: { layout: [{ level: 'control', mechanism: 'file', template: '{id}.md' }] },
			}, { basePath: second, sourceFileName: `${framework}.csv`, importSet: 'new', overwriteMode: 'replace' });
		}, { framework, second });
		expect(result).toMatchObject({ errors: [] });
		await requireFrontmatterIndexed({ pathPrefixes: second, expectedCount: 1, requireKeys: ['_crosswalker'] });
		const both = await coverageReport(framework);
		expect(both).toContain('| **Total** | **4** |');
		expect(both).toContain('weekly-checks: 3 controls');
		expect(both).toContain('Other team: 1 control');
		await showReport('combined', 'This report combines 2 import sets.');
	});
});
