import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { createQuery, importMappings, readPivot, removeFixtures } from './helpers/acceptance-vault';
import { requireFrontmatterIndexed } from './helpers/vault-readiness';

const root = 'QueryTest';
const host = `${root}/Review.md`;
const queries = '_crosswalker/queries';

describe('Saved queries in native Bases with only Crosswalker enabled', () => {
	before(async () => {
		const result = await browser.executeObsidian(async ({ app }, root) => {
			// @ts-expect-error Internal registry of loaded community plugins.
			const plugins = app.plugins.plugins;
			const rows = [
				{ id: 'AC-2', family: 'AC', title: 'Accounts' },
				{ id: 'AC-3', family: 'AC', title: 'Enforcement' },
				{ id: 'AU-1', family: 'AU', title: 'Audit' },
			];
			const output = { basePath: `${root}/Controls`, overwriteMode: 'replace', createFolders: true };
			const source = { type: 'csv' };
			const imported = await plugins.crosswalker.runImport({ columns: Object.keys(rows[0]), rows, rowCount: rows.length, source, headerRow: 0 }, {
				name: 'demo-a', version: '1.0', source, transforms: {}, output,
				mapping: {
					hierarchy: [{ column: 'family', level: 1 }],
					frontmatter: Object.keys(rows[0]).map(column => ({ column, key: column })),
					filename: { template: '{id}', sanitize: true }, body: [], links: [],
				},
			}, { ...output, sourceFileName: 'demo-a.csv', configId: 'demo-a' });
			// WDIO injects its automation bridge into every sandbox. No other community plugins.
			return { plugins: Object.keys(plugins).filter(id => id !== 'wdio-obsidian-service-plugin'), success: imported.success, errors: imported.errors };
		}, root);
		expect(result).toEqual({ plugins: ['crosswalker'], success: true, errors: [] });
		await requireFrontmatterIndexed({ pathPrefixes: `${root}/Controls`, expectedCount: 3, requireKeys: ['_crosswalker', 'family', 'id'] });
		await importMappings(`${root}/Mappings`, [
			'demo-a:AC-2\tskos:exactMatch\tdemo-b:X\t1',
			'demo-a:AC-3\tskos:broadMatch\tdemo-b:Y\t0.8',
			'demo-a:AU-1\tskos:relatedMatch\tdemo-b:Z\t0.3',
		]);
		await browser.executeObsidian(async ({ app }, { root, host }) => {
			await app.vault.create(host, '# Review\n');
			for (const [control, evidence] of [['AC-2', 'Register'], ['AC-3', 'Rules'], ['AU-1', 'Audit log']]) {
				await app.vault.create(`${root}/${evidence}.md`, `# ${evidence}`);
				await app.vault.create(`${root}/Link ${control}.md`, `---\nkind: junction-note\npredicate: has_evidence\nsubject: "[[${control}]]"\nobject: "[[${evidence}]]"\ncoverage: full\nstatus: approved\n---\n`);
			}
		}, { root, host });
	});
	after(async () => removeFixtures(root, `${queries}/controls-by-family`, `${queries}/mapping-coverage-matrix`));

	it('lists only the two controls in the selected family', async () => {
		await createQuery(host, 'Controls by family', 'controls-by-family', 'AC');
		const selector = '.workspace-leaf.mod-active .bases-view[data-view-type="list"] .bases-list-item';
		await browser.$(selector).waitForDisplayed({ timeout: 10_000 });
		const rows = await browser.execute(selector => Array.from(document.querySelectorAll(selector), row =>
			Array.from(row.querySelectorAll<HTMLElement>('.bases-rendered-value'), value => value.innerText)), selector);
		expect(rows).toHaveLength(2);
		expect(rows.flat()).not.toContain('AU-1');
		expect(rows.sort()).toEqual([['AC-2', 'AC', 'AC-2'], ['AC-3', 'AC', 'AC-3']]);
	});

	it('shows only qualifying control pairs in the mapping coverage matrix', async () => {
		await createQuery(host, 'Mapping coverage matrix', 'mapping-coverage-matrix');
		const grid = await readPivot();
		// AU-1 to Z is below the shipped 0.7 threshold: neither axis may include it.
		expect(grid.columns).toEqual(['demo-b:X', 'demo-b:Y']);
		expect(grid.rows).toEqual([['demo-a:AC-2', '1', null], ['demo-a:AC-3', null, '1']]);
	});
});
