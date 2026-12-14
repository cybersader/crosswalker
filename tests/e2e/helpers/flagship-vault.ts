import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { requireFrontmatterIndexed } from './vault-readiness';

export const root = 'Flagship';

/** Synthetic rows only. Use the real recipe writer for both concepts and evidence links. */
export async function importRows(ontology: string, rows: Record<string, string>[], linkFields?: Record<string, string>) {
	const destination = `${root}/${ontology}`;
	const result = await browser.executeObsidian(async ({ app, obsidian }, { ontology, rows, destination, linkFields }) => {
		// @ts-expect-error Internal registry. The WDIO bridge is injected by the test runner.
		const plugins = app.plugins.plugins;
		const schema = 'https://crosswalker.dev/spec/recipe.schema.json';
		const recipe = {
			$schema: schema, spec_version: schema, recipe: ontology,
			source: { ontology, levels: ['entry'] },
			target: {
				layout: [{ level: 'entry', mechanism: 'file', template: '{id}.md', ...(linkFields && { kind: 'junction-note' }) }],
				also_emit: { frontmatter: { managed: linkFields ?? { id: '{id}', title: '{title}', family: '{family}' } } },
			},
		};
		const imported = await plugins.crosswalker.runImportFromRecipe({
			columns: Object.keys(rows[0]), rows, rowCount: rows.length, source: { type: 'csv' }, headerRow: 0,
		}, recipe, { basePath: destination, sourceFileName: `${ontology}.csv`, createFolders: true,
			overwriteMode: 'replace', strictValidation: true, importSet: 'new' });
		const minimum = plugins.crosswalker.manifest.minAppVersion;
		return { version: obsidian.apiVersion, minimum, supported: obsidian.requireApiVersion(minimum),
			plugins: Object.keys(plugins).filter(id => id !== 'wdio-obsidian-service-plugin'),
			success: imported.success, errors: imported.errors };
	}, { ontology, rows, destination, linkFields });
	console.log(`[flagship] Obsidian ${result.version}, minimum ${result.minimum}`);
	expect(result.supported).toBe(true);
	expect(result).toMatchObject({ plugins: ['crosswalker'], success: true, errors: [] });
	await requireFrontmatterIndexed({ pathPrefixes: destination, expectedCount: rows.length, requireKeys: ['curie', '_crosswalker'] });
	const ids = await browser.executeObsidian(({ app }, folder) => app.vault.getMarkdownFiles()
		.filter(file => file.parent?.path === folder).map(file => app.metadataCache.getFileCache(file)?.frontmatter?.curie), destination);
	expect(ids.sort()).toEqual(rows.map(row => `${ontology}:${row.id}`).sort());
}

export async function importFrameworks() {
	await importRows('nist-800-53', [
		{ id: 'AC-1', family: 'AC', title: 'Blue' }, { id: 'AC-2', family: 'AC', title: 'Green' },
		{ id: 'AU-1', family: 'AU', title: 'Orange' },
	]);
	await importRows('iso-27001', ['15', '16', '17', '18'].map(number => ({
		id: `A.5.${number}`, family: 'A.5', title: `Sample ${number}`,
	})));
}

export const table = '.workspace-leaf.mod-active .bases-view[data-view-type="table"]';

/** These small tables fit in one viewport. Check the result count as well as the rendered cells. */
export async function nativeRows(count: number, properties: string[]) {
	const results = '.workspace-leaf.mod-active .bases-toolbar-result-count .text-button-label';
	// Changing columns leaves the old table visible briefly, with the same result count.
	return browser.waitUntil(() => browser.execute((selector, results, count, props) => {
		if (document.querySelector(results)?.textContent !== `${count} results`) return false;
		const rows = Array.from(document.querySelectorAll(`${selector} .bases-tbody .bases-tr`), row =>
			props.map(prop => row.querySelector<HTMLElement>(`[data-property="note.${prop}"] .bases-table-cell`)?.innerText));
		return rows.length === count && rows.every(row => row.every(Boolean)) ? rows.sort() : false;
	}, table, results, count, properties), { timeout: 10_000, timeoutMsg: `Expected ${count} rendered results with ${properties.join(', ')}` });
}
