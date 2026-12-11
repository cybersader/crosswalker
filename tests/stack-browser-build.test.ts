/** @jest-environment node */
import { buildSync } from 'esbuild';
import { dump } from 'js-yaml';
import { strFromU8, unzipSync } from 'fflate';
import { buildStackDownload, resolveStackInputs, type InputChoices, type StackInputFile } from '../src/import/stack/stack-browser-build';
import { planStackBuild, type StackFile, type StackStep } from '../src/import/stack/stack-file-contract';
import { demoGraphJson } from '../src/graph/demo-graph';

const note: StackStep = { kind: 'note', id: 'intro', path: 'Notes/Start.md', frontmatter: { title: 'Start' }, body: 'Welcome.' };
const terms: StackStep = { kind: 'license', id: 'terms', style: 'terms', folder: 'Materials', publisher: 'Example', url: 'https://example.org/terms', file: 'licenses/terms.txt' };
const stack = (steps: StackStep[], requires: string[] = []): StackFile => ({ stack: 'v0', id: 'sample', label: 'Sample', description: 'Synthetic build.', public: true, steps, requires });
const file = (path: string, content = path): StackInputFile => ({ path, text: () => Promise.resolve(content), available: () => true });
const choices = (): InputChoices => ({ folders: {}, files: new Map() });
const none = () => undefined;
const run = (doc: StackFile, inputs = choices(), lookup: (path: string) => StackInputFile | undefined = none, signal = new AbortController().signal) => buildStackDownload(planStackBuild(doc), inputs, lookup, signal, dump);
const contents = async (blob: Blob) => Object.fromEntries(Object.entries(unzipSync(new Uint8Array(await blob.arrayBuffer()))).map(([k, v]) => [k, strFromU8(v)]));

describe('named stack input checklist', () => {
	const doc = stack([{ kind: 'import', id: 'catalog', label: 'Catalog', role: 'framework', source: 'Frameworks/a/data.csv', recipe: 'recipes/custom.json' }, terms], ['Frameworks/b/data.csv']);
	const plan = planStackBuild(doc);
	it('needs an explicitly selected root and matches the full logical path, including recipe and license files', () => {
		const selected = choices();
		const lookup = jest.fn((p: string) => file(p));
		const rows = () => resolveStackInputs(plan, selected, lookup);
		expect(rows().map((r) => [r.input.path, !!r.problem])).toEqual([
			['Frameworks/b/data.csv', true], ['Frameworks/a/data.csv', true], ['recipes/custom.json', true], ['licenses/terms.txt', false],
		]);
		expect(lookup).not.toHaveBeenCalled();
		selected.folders.sources = 'Checkout'; selected.folders.repo = '';
		expect(rows().map((r) => r.file?.path)).toEqual(['Checkout/Frameworks/b/data.csv', 'Checkout/Frameworks/a/data.csv', 'recipes/custom.json', 'licenses/terms.txt']);
	});
	it('never substitutes the same basename or a case-insensitive lookup result; a manual choice binds only its named row', () => {
		const selected = choices(); selected.folders.sources = 'Checkout';
		selected.files.set('Frameworks/a/data.csv', [file('renamed.csv')]);
		const rows = resolveStackInputs(plan, selected, () => file('Checkout/Frameworks/B/data.csv'));
		expect(rows[0].file).toBeUndefined(); expect(rows[0].problem).toBeTruthy();
		expect(rows[1].file?.path).toBe('renamed.csv');
	});
});

describe('isolated stack download', () => {
	it('builds a fresh archive in plan order; marker, field edits and graph settings cannot target active vault files', async () => {
		const marker: StackStep = { kind: 'start-here', id: 'start', path: 'Start.md', lines: ['Welcome', '{{frameworks}}', '{{graph-colors}}'] };
		const doc = { ...stack([marker, note, { kind: 'set-fields', id: 'fields', folder: 'Notes', files: ['Start.md'], fields: { cost: '$&' } }, terms,
			{ kind: 'query', id: 'query', path: 'Queries/Hierarchy.base', template: 'skos-hierarchy-narrower', params: {} },
			{ kind: 'graph', id: 'graph', path: '.obsidian/graph.json' }]), guard: { emptyOrMarker: 'Start.md' } };
		const live = new Map(['Start.md', 'Notes/Start.md', '.obsidian/graph.json'].map((p) => [p, 'Keep me.']));
		const lookup = jest.fn((p: string) => live.has(p) ? file(p, live.get(p)) : undefined);
		const blob = await run(doc, choices(), lookup);
		const out = await contents(blob);
		expect(Object.keys(out)).toHaveLength(5);
		expect(out['Vault-sample/Notes/Start.md']).toBe('---\ncost: $&\ntitle: Start\n---\n\nWelcome.\n');
		expect(out['Vault-sample/.obsidian/graph.json']).toBe(demoGraphJson([]));
		expect(out['Vault-sample/Start.md']).toMatch(/^Welcome\n- \*\*/);
		expect(out['Vault-sample/Queries/Hierarchy.base']).toContain('views:');
		expect(out['Vault-sample/Materials/LICENSE.md']).toContain('[Official terms]');
		expect(lookup).not.toHaveBeenCalled();
		expect([...live.values()]).toEqual(['Keep me.', 'Keep me.', 'Keep me.']);
	});
	it('requires a wrapped license and copies the chosen input, not a same-named file', async () => {
		const wrapped: StackStep = { ...terms, style: 'wrapped-md', name: 'Example', shortName: 'Ex', license: 'Example terms' };
		await expect(run(stack([wrapped]))).rejects.toThrow(/licenses\/terms.txt: Choose/);
		const selected = choices(); selected.files.set(terms.file, [file('selected.txt', 'Text\r\n')]);
		const out = await contents(await run(stack([wrapped]), selected));
		expect(out['Vault-sample/Materials/LICENSE.txt']).toBe('Text\r\n');
		expect(out['Vault-sample/Materials/LICENSE.md']).toContain('Text\r');
	});
	it('refuses missing, conflicting (even optional), stale, or cancelled choices without publishing anything', async () => {
		const selected = choices(); const doc = stack([note, terms], ['source.txt']);
		const output = jest.fn();
		const build = (signal?: AbortSignal) => run(doc, selected, none, signal).then(output);
		await expect(build()).rejects.toThrow('source.txt');
		selected.files.set('source.txt', [file('source.txt')]);
		selected.files.set(terms.file, [file('a/terms.txt'), file('b/terms.txt')]);
		await expect(build()).rejects.toThrow('Choose just one');
		selected.files.set(terms.file, [{ ...file('gone.txt'), available: () => false }]);
		await expect(build()).rejects.toThrow('unavailable');
		const abort = new AbortController();
		selected.files.set(terms.file, [{ ...file('terms.txt'), text: () => { abort.abort(); return Promise.resolve(''); } }]);
		await expect(build(abort.signal)).rejects.toThrow('cancelled');
		await expect(build(abort.signal)).rejects.toThrow('cancelled');
		expect(output).not.toHaveBeenCalled();
	});
	it('checks the actual selected device/vault source, not just the logical public name', async () => {
		const doc = stack([terms]); const selected = choices();
		selected.files.set(terms.file, [file('ISO-27001.txt')]);
		await expect(run(doc, selected)).rejects.toThrow('licensed content');
		selected.files.clear(); selected.folders.repo = '_licensed';
		await expect(run(doc, selected, file)).rejects.toThrow('licensed content');
		expect(await contents(await run({ ...doc, public: false }, selected, file))).toHaveProperty(['Vault-sample/Materials/LICENSE.txt']);
		expect(() => planStackBuild(stack([{ ...note, path: 'ISO/Note.md' }]))).toThrow('licensed content');
	});
	it.each(['.obsidian/graph.json', '.obsidian/plugins/example/main.js', '../outside', 'Notes/start.md', 'Notes', 'Notes/Start.md/child'])('refuses unsafe or conflicting path %s', async (path) => {
		await expect(async () => run(stack([note, { ...note, id: 'second', path }]))).rejects.toThrow();
	});
	it('does not patch a live note that is missing from the archive', async () => {
		const lookup = jest.fn(file);
		await expect(run(stack([{ kind: 'set-fields', id: 'x', folder: 'Notes', files: ['Start.md'], fields: { tagged: true } }]), choices(), lookup)).rejects.toThrow('note is missing');
		expect(lookup).not.toHaveBeenCalled();
	});
	it('names every unsupported step and refuses the entire plan', async () => {
		await expect(run(stack([note, { kind: 'import', id: 'first', label: 'First', role: 'framework', source: 'data.csv' },
			{ kind: 'derived-mappings', id: 'map', reader: 'ctid-json', label: 'Links', destination: 'Links', provider: 'Example', from: 'a', to: 'b', release: 'v1', inputs: { bundle: 'map.json' } },
			{ kind: 'report', id: 'last' }]))).rejects.toThrow('first (import), map (derived-mappings), last (report)');
	});
	it('bundles the download dialog and its execution path for a browser with only Obsidian external', () => {
		const result = buildSync({ entryPoints: ['src/import/stack/stack-download-modal.ts'], platform: 'browser', bundle: true, write: false, external: ['obsidian'], metafile: true });
		const deps = Object.values(result.metafile!.outputs).flatMap((o) => o.imports.map((i) => i.path));
		expect(new Set(deps)).toEqual(new Set(['obsidian']));
	});
});
