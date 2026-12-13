import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { importMappings, removeFixtures } from './helpers/acceptance-vault';

const fixture = (name: string) => readFileSync(path.resolve('tests/fixtures/oscal-1.2.3', name), 'utf8');
const validate = addFormats(new Ajv({ strict: false })).compile(JSON.parse(fixture('oscal_mapping_schema.json')));
const folder = 'OscalTest/Maps';
const destination = 'OscalTest/Maps.export.oscal.json';

async function choose(path: string) {
	await browser.waitUntil(() => browser.execute((path) => {
		const item = Array.from(document.querySelectorAll<HTMLElement>('.prompt .suggestion-item'))
			.find(el => el.getClientRects().length && el.innerText.trim() === path);
		item?.click();
		return Boolean(item);
	}, path), { timeout: 10_000, timeoutMsg: `Picker did not offer ${path}` });
}

async function exportCollection() {
	await browser.executeObsidianCommand('crosswalker:export-oscal-mapping-collection');
	await choose(folder);
	await choose('bindings.json');
}

describe('OSCAL Mapping Collection export', () => {
	before(async () => {
		const catalogs = ['source.json', 'target.json', 'bindings.json'].map(name => ({ name, content: fixture(name) }));
		await browser.executeObsidian(async ({ app }, files) => {
			for (const file of files) await app.vault.create(file.name, file.content);
		}, catalogs);
	});
	afterEach(async () => removeFixtures('OscalTest'));
	after(async () => removeFixtures('source.json', 'target.json', 'bindings.json'));

	it('writes a schema-valid sibling with both mappings from the selected release', async () => {
		await importMappings(folder, [
			'demo-a:s\tskos:exactMatch\tdemo-b:t\t1',
			'demo-a:s-stmt\tskos:broadMatch\tdemo-b:t-stmt\t0.9',
		], 'table');
		await exportCollection();
		await browser.waitUntil(() => browser.execute(path => Array.from(document.querySelectorAll('.notice'))
			.some(el => el.textContent?.includes(`Exported 2 control mappings to ${path}.`)), destination),
		{ timeout: 15_000, timeoutMsg: `No successful export reported at ${destination}` });
		const bytes = await browser.executeObsidian(({ app }, path) => app.vault.adapter.read(path), destination);
		const doc = JSON.parse(bytes);
		expect(validate(doc) ? [] : validate.errors).toEqual([]);
		const mappings = doc['mapping-collection'].mappings;
		expect(mappings).toHaveLength(1);
		expect(mappings[0].maps).toHaveLength(2);
		expect(mappings[0].maps).toEqual(expect.arrayContaining([
			expect.objectContaining({ relationship: 'equivalent-to', sources: [{ type: 'control', 'id-ref': 's' }], targets: [{ type: 'control', 'id-ref': 't' }] }),
			expect.objectContaining({ relationship: 'subset-of', sources: [{ type: 'statement', 'id-ref': 's-stmt' }], targets: [{ type: 'statement', 'id-ref': 't-stmt' }] }),
		]));
	});

	it('refuses an approximate match with a corrective action and no output file', async () => {
		await importMappings(folder, ['demo-a:s\tskos:closeMatch\tdemo-b:t\t0.8'], 'table');
		await exportCollection();
		// Wait for the terminal refusal, not a transient absence while export is still running.
		await browser.waitUntil(() => browser.execute(() => Array.from(document.querySelectorAll('.notice'))
			.some(el => /Cannot represent is_approximate_to .*for demo-a:s and demo-b:t\. Check the assertion or use a crosswalk mapping file instead\./.test(el.textContent ?? ''))),
		{ timeout: 10_000, timeoutMsg: 'Missing actionable refusal for the approximate mapping' });
		expect(await browser.executeObsidian(({ app }, path) => app.vault.adapter.exists(path), destination)).toBe(false);
	});
});
