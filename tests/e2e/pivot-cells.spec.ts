import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { importMappings, openVaultFile, readPivot, removeFixtures } from './helpers/acceptance-vault';

const root = 'PivotTest';
const path = `${root}/Controls by framework.base`;

describe('Crosswalker pivot in Bases', () => {
	after(async () => removeFixtures(root));

	it('counts mappings by control and target framework and distinguishes gaps from zero', async () => {
		await importMappings(`${root}/First`, [
			'demo-a:AC-2\tskos:exactMatch\tdemo-b:X\t1',
			'demo-a:AC-2\tskos:broadMatch\tdemo-b:Y\t0.8',
			'demo-a:AC-3\tskos:exactMatch\tdemo-b:Z\t1',
		]);
		await importMappings(`${root}/Second`, [
			'demo-a:AC-3\tskos:exactMatch\tdemo-c:W\t1',
		], 'notes', 'urn:example:second');
		// Unlike the shipped pair matrix, this custom view rolls up target controls by framework.
		await browser.executeObsidian(async ({ app }, path) => {
			await app.vault.create(path, `filters:
  and:
    - 'kind == "crosswalk-edge"'
views:
  - type: crosswalker-pivot
    name: Control by framework
    config:
      rowsBy: subject_id
      colsBy: target_framework
      cellOp: count
      empty: gap
`);
		}, path);
		await openVaultFile(path);
		const grid = await readPivot();
		expect(grid.columns).toEqual(['demo-b', 'demo-c']);
		expect(grid.rows).toEqual([['demo-a:AC-2', '2', null], ['demo-a:AC-3', '1', '1']]);
	});
});
