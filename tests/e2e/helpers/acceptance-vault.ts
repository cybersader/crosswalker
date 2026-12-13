import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { requireFrontmatterIndexed } from './vault-readiness';

/** Use the plugin's importer so provenance, release membership and set ids are real. */
export async function importMappings(folder: string, rows: string[], form: 'notes' | 'table' = 'notes', release = 'urn:example:synthetic') {
	const tsv = [
		`# mapping_set_id: "${release}"`,
		'subject_id\tpredicate_id\tobject_id\tconfidence',
		...rows,
	].join('\n');
	const result = await browser.executeObsidian(async ({ app }, args) => {
		// @ts-expect-error Internal registry, real Crosswalker instance.
		const plugin = app.plugins.plugins.crosswalker;
		const imported = await plugin.runSssomImportForE2E(args.tsv, {
			outputFolder: args.folder, mappingForm: args.form, importSet: 'new-set-qualified', runTier2Projection: false,
		});
		return { success: imported.generation?.success, errors: imported.generation?.errors, skipped: imported.skipped };
	}, { folder, tsv, form });
	expect(result).toMatchObject({ success: true, errors: [] });
	if (form === 'notes') await requireFrontmatterIndexed({ pathPrefixes: folder, expectedCount: rows.length + 1, requireKeys: ['_crosswalker'] });
}

export async function openVaultFile(path: string) {
	await browser.executeObsidian(async ({ app, obsidian }, path) => {
		const file = app.vault.getAbstractFileByPath(path);
		if (!(file instanceof obsidian.TFile)) throw new Error(`Missing file: ${path}`);
		await app.workspace.getLeaf(false).openFile(file, { active: true });
	}, path);
}

/** Only pass paths owned by this spec in the disposable seed copy. */
export async function removeFixtures(...paths: string[]) {
	await browser.executeObsidian(async ({ app }, paths) => {
		for (const path of paths) {
			const item = app.vault.getAbstractFileByPath(path);
			if (item) await app.vault.delete(item, true);
		}
	}, paths);
}

/** Read the live grid only, including header roles and the renderer's explicit gap marker. */
export async function readPivot() {
	const selector = '.workspace-leaf.mod-active .crosswalker-pivot-grid';
	await browser.$(`${selector} .crosswalker-pivot-cell`).waitForDisplayed({ timeout: 10_000 });
	return browser.execute(selector => {
		const grid = document.querySelector(selector)!;
		return {
			columns: Array.from(grid.querySelectorAll('thead th.crosswalker-pivot-col-header'), th => th.textContent),
			rows: Array.from(grid.querySelectorAll('tbody tr'), tr => [
				tr.querySelector('th.crosswalker-pivot-row-header')?.textContent,
				...Array.from(tr.querySelectorAll('td.crosswalker-pivot-cell'), td =>
					td.classList.contains('crosswalker-pivot-cell-empty') && td.textContent === '—' ? null : td.textContent),
			]),
		};
	}, selector);
}
