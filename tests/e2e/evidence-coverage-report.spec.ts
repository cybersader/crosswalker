import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { removeFixtures } from './helpers/acceptance-vault';
import { captureThemes } from './helpers/capture-themes';
import { requireFrontmatterIndexed } from './helpers/vault-readiness';

const root = 'EvidenceTest';
const report = 'Reports/Evidence coverage - alpha.md';
const choice = '.prompt .suggestion-item';

async function chooseFramework(refresh: boolean) {
	// Require a new write: an old report in an open tab must not satisfy this check.
	expect(await browser.executeObsidian(({ app }, path) => app.vault.adapter.exists(path), report)).toBe(false);
	await browser.executeObsidianCommand('crosswalker:evidence-coverage-report');
	await browser.waitUntil(() => browser.execute(selector => document.querySelectorAll(selector).length === 2, choice),
		{ timeout: 20_000, timeoutMsg: 'Expected the two-framework coverage chooser' });
	if (refresh) {
		const result = await browser.executeObsidian(async ({ app }) => {
			// @ts-expect-error Internal registry. Use the ordinary index pass, not the report pass.
			const plugin = app.plugins.plugins.crosswalker;
			const stamp = async () => (await plugin.tier2Handle.db.exec({
				sql: "SELECT value FROM schema_meta WHERE key = 'last_projected_at'", rowMode: 'array', returnValue: 'resultRows',
			}))[0][0];
			const before = await stamp();
			const pass = await plugin.runProjection();
			return { before, after: await stamp(), success: pass.success, aborted: Boolean(pass.aborted) };
		});
		expect(result).toMatchObject({ success: true, aborted: false });
		expect(result.after).not.toBe(result.before);
	}
	await browser.execute(selector => {
		const alpha = Array.from(document.querySelectorAll<HTMLElement>(selector)).find(el => el.innerText.trim() === 'alpha (4 controls)');
		if (!alpha) throw new Error('The coverage chooser did not offer alpha with all four controls');
		alpha.click();
	}, choice);
	await browser.waitUntil(() => browser.executeObsidian(({ app }, path) => app.workspace.getActiveFile()?.path === path, report),
		{ timeout: 20_000, timeoutMsg: 'Coverage command did not create and open the report' });
	return browser.executeObsidian(({ app }, path) => app.vault.adapter.read(path), report);
}

function section(markdown: string, heading: string) {
	return markdown.split(`\n## ${heading}\n`)[1]?.split('\n## ')[0].trim();
}

function expectCoverage(text: string) {
	const summary = section(text, 'Summary');
	expect(summary).toContain('| Fully covered | 2 | 50% |');
	expect(summary).toContain('| Partially covered | 0 | 0% |');
	expect(summary).toContain('| No valid evidence | 2 | 50% |');
	const gaps = section(text, 'Controls with no valid evidence');
	expect(gaps?.split('\n').slice(2).sort()).toEqual([
		`| [[${root}/Damaged.md\\|alpha:AC-3]] | 0 |`,
		`| [[${root}/Pending.md\\|alpha:AC-2]] | 1 |`,
	]);
}

describe('Evidence coverage in a two-framework vault', () => {
	before(async () => {
		await browser.executeObsidian(async ({ app }, root) => {
			await app.vault.createFolder(root);
			await app.vault.create(`${root}/Policy.md`, '# Policy');
			for (const [name, curie] of [['Local', 'alpha:AC-1'], ['Pending', 'alpha:AC-2'], ['Damaged', 'alpha:AC-3'],
				['Web', 'alpha:AC-4'], ['Outside', 'beta:B-1']]) {
				await app.vault.create(`${root}/${name}.md`, `---\ncurie: ${curie}\n_crosswalker: {}\n---\n`);
				const object = name === 'Web' ? 'https://example.org/policy' : `[[${root}/Policy]]`;
				const fields = [
					'kind: junction-note', `curie: cwk:${name}`, `subject: "[[${root}/${name}]]"`, `subject_curie: ${curie}`,
					'predicate: has_evidence', `object: "${object}"`, 'status: approved', 'coverage: full', '_crosswalker: {}',
				].filter(line => !(name === 'Pending' && line.startsWith('status:')) && !(name === 'Damaged' && line.startsWith('object:')));
				await app.vault.create(`${root}/${name} link.md`, `---\n${fields.join('\n')}\n---\n`);
			}
		}, root);
		await requireFrontmatterIndexed({ pathPrefixes: ['Local', 'Pending', 'Damaged', 'Web', 'Outside']
			.flatMap(name => [`${root}/${name}.md`, `${root}/${name} link.md`]), expectedCount: 10, requireKeys: ['_crosswalker'] });
	});
	after(async () => removeFixtures(report, root));

	it('counts valid evidence, names exclusions and limits the incomplete warning to the affected control', async () => {
		const text = await chooseFramework(false);
		const warning = text.split('## Summary')[0];
		expect(warning).toContain('[!warning] Incomplete coverage report');
		expect(warning.match(/^> Coverage may be understated for: .*$/gm)).toEqual(['> Coverage may be understated for: alpha:AC-3.']);
		expect(warning).not.toContain('beta:');
		expectCoverage(text);
		expect(section(text, 'Links with no review baseline')).toContain(`[[${root}/Local link.md]] | alpha:AC-1`);
		expect(section(text, 'Links that did not count')).toContain(`[[${root}/Pending link.md]] | \`no-review-decision\` | No review decision`);
		expect(section(text, 'Links that could not be read')).toContain(`[[${root}/Damaged link.md]] | alpha:AC-3`);
		expect(section(text, 'Links that could not be read')).toContain('Restore the `object` property.');
		expect(section(text, 'Controls covered only by web links')).toMatch(/alpha:AC-4.*Web link\.md.*example\.org/);
		expect(section(text, 'Outside this framework')).toBe('- 1 link counts toward beta.');
		// Nobody recorded what these two controls said when they were approved.
		expect(section(text, 'Summary')).toContain('2 controls rely on approvals Crosswalker cannot check');
		expect(section(text, 'Summary')).toContain('| Fully covered | 2 | 50% | 0 |');
		expect(section(text, 'Coverage that cannot be checked')?.match(/Fully covered \| No valid evidence/g)).toHaveLength(2);
		await browser.executeObsidian(async ({ app }) => {
			await app.workspace.getLeaf(false).openFile(app.workspace.getActiveFile()!, { state: { mode: 'preview' } });
		});
		await browser.$('.workspace-leaf.mod-active .markdown-preview-view .callout[data-callout="warning"]').waitForDisplayed();
		await captureThemes('coverage-report');
	});

	it('still writes a fresh report after an unrelated index refresh while choosing a framework', async () => {
		// Ordinary indexing is strict about damaged links. Remove the broken fixture
		// so the intervening full pass is demonstrably successful.
		await removeFixtures(report, `${root}/Damaged link.md`);
		const text = await chooseFramework(true);
		expect(text).not.toContain('Incomplete coverage report');
		expectCoverage(text);
		expect(section(text, 'Outside this framework')).toBe('- 1 link counts toward beta.');
	});

	it('stops counting an approved link once someone points it at a control nobody reviewed', async () => {
		const link = `${root}/Local link.md`;
		const cid = `sha256-${'a'.repeat(64)}`;
		// Approve the link for AC-1, the way the link command records it.
		await browser.executeObsidian(async ({ app }, { root, link, cid }) => {
			await app.fileManager.processFrontMatter(app.vault.getFileByPath(`${root}/Local.md`)!, fm => { fm._crosswalker = { review_cid: cid }; });
			await app.fileManager.processFrontMatter(app.vault.getFileByPath(`${root}/Pending.md`)!, fm => { fm._crosswalker = { review_cid: `sha256-${'b'.repeat(64)}` }; });
			await app.vault.delete(app.vault.getFileByPath(`${root}/Pending link.md`)!);
			await app.fileManager.processFrontMatter(app.vault.getFileByPath(link)!, fm => { fm.reviewed_against = { curie: 'alpha:AC-1', review_cid: cid }; });
		}, { root, link, cid });
		await requireFrontmatterIndexed({ pathPrefixes: [link], expectedCount: 1, requireKeys: ['reviewed_against'] });
		await removeFixtures(report);
		const approved = await chooseFramework(true);
		expect(section(approved, 'Summary')).toContain('| Fully covered | 2 | 50% |');
		expect(approved).not.toContain('different-control-reviewed');

		// Point it at AC-2 without approving it again.
		await browser.executeObsidian(async ({ app }, { root, link }) => {
			await app.fileManager.processFrontMatter(app.vault.getFileByPath(link)!, fm => { fm.subject = `[[${root}/Pending]]`; fm.subject_curie = 'alpha:AC-2'; });
		}, { root, link });
		await browser.waitUntil(() => browser.executeObsidian(({ app }, link) =>
			app.metadataCache.getCache(link)?.frontmatter?.subject_curie === 'alpha:AC-2', link), { timeout: 20_000, timeoutMsg: 'The edited link was not indexed' });
		await removeFixtures(report);
		const text = await chooseFramework(true);
		expect(section(text, 'Summary')).toContain('| Fully covered | 1 | 25% |');
		expect(section(text, 'Links that did not count')).toContain(`[[${link}]] | \`different-control-reviewed\` | This link was approved for a different control`);
		await browser.executeObsidian(async ({ app }) => {
			// Obsidian draws only the visible part of a long note, so open it at the section.
			await app.workspace.getLeaf(false).openFile(app.workspace.getActiveFile()!, { state: { mode: 'preview' }, eState: { subpath: '#Links that did not count' } });
		});
		await browser.waitUntil(() => browser.execute(() => {
			const cell = Array.from(document.querySelectorAll<HTMLElement>('.workspace-leaf.mod-active .markdown-preview-view td')).find(el => el.innerText.includes('approved for a different control'));
			cell?.scrollIntoView({ block: 'center' });
			return !!cell;
		}), { timeout: 15_000, timeoutMsg: 'The report did not show why the link does not count' });
		await captureThemes('coverage-different-control');

		// Follow the report's advice in the link window. Saving alone must not renew the approval.
		await browser.executeObsidianCommand('crosswalker:link-evidence-to-control');
		await browser.$('.modal-container .dropdown').waitForDisplayed();
		await browser.execute(control => {
			const modal = document.querySelector('.modal-container')!;
			const pick = modal.querySelector<HTMLSelectElement>('select')!;
			pick.value = control;
			pick.dispatchEvent(new Event('change'));
			const evidence = modal.querySelector<HTMLInputElement>('input[placeholder="Evidence/MFA policy.md"]')!;
			evidence.value = 'EvidenceTest/Policy.md';
			evidence.dispatchEvent(new Event('input'));
			evidence.dispatchEvent(new Event('blur'));
		}, `${root}/Pending.md`);
		const again = () => browser.execute(() => Array.from(document.querySelectorAll<HTMLElement>('.modal-container .setting-item'))
			.find(el => el.querySelector('.setting-item-name')?.textContent === 'Approve again' && el.offsetParent !== null)?.innerText ?? '');
		await browser.waitUntil(async () => (await again()).includes('approved for alpha:AC-1, not for this control'),
			{ timeout: 20_000, timeoutMsg: 'The window did not offer to approve the link again' });
		await captureThemes('evidence-approve-again');
		await browser.execute(() => {
			const items = Array.from(document.querySelectorAll<HTMLElement>('.modal-container .setting-item'));
			items.find(el => el.querySelector('.setting-item-name')?.textContent === 'Approve again')!.querySelector<HTMLElement>('.checkbox-container')!.click();
			items.flatMap(el => Array.from(el.querySelectorAll('button'))).find(el => el.textContent === 'Create link')!.click();
		});
		await browser.waitUntil(() => browser.executeObsidian(({ app }, path) => {
			return app.vault.getMarkdownFiles().some(file => {
				const fm = app.metadataCache.getFileCache(file)?.frontmatter;
				return file.path.startsWith(path) && fm?.kind === 'junction-note' && fm.reviewed_against?.curie === 'alpha:AC-2';
			});
		}, root), { timeout: 20_000, timeoutMsg: 'Approve again did not record the new control' });
		await removeFixtures(report);
		expect(section(await chooseFramework(true), 'Summary')).toContain('| Fully covered | 2 | 50% |');
	});
});
