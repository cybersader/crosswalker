/** @jest-environment node */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseYaml, type App } from 'obsidian';
import { createFsApp } from '../cli/fs-app';
import { classifyArtifact } from '../src/audit/package/classify-artifact';
import { discoverInstalledFrameworks } from '../src/discovery/installed-frameworks';
import { readVaultTree } from '../src/export/vault-reader';
import { MAPPING_TABLE_FORMAT, serializeMappingTable } from '../src/mappings/mapping-table';
import { projectFromTier1 } from '../src/tier2/projector';
import { evidenceStateForEditor, vaultEvidenceResolver } from '../src/tier2/evidence-documents';
import { materializeQuery, matrixMarkdown } from '../src/views/materialize';
import { computePivotGrid, PIVOT_MAX_CELLS } from '../src/views/pivot-grid';
import { scanQueries } from '../src/views/query-scanner';
import { renderPreviousRecipeTemplates, renderRecipeTemplate } from '../src/views/recipe-templates';
import { regenerateAll } from '../src/views/regenerate-query-views';
import { REPO, tempDir } from './cli/helpers';

const slug = 'review';
const folder = `_crosswalker/queries/${slug}`;
const stamp = new Date('2026-12-30T13:14:15.678Z');
const params = { mapping_set: 'iset-demo12', confidence_threshold: 0.7 };
const owner = { import_set: { id: params.mapping_set, scheme: 'endpoint-v1' } };
const matrix = 'nist-csf-coverage-matrix';
let root: string;
beforeEach(() => { root = tempDir('snapshot'); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

function write(path: string, text: string) {
	mkdirSync(join(root, path, '..'), { recursive: true });
	writeFileSync(join(root, path), text);
}
function note(path: string, fm: object) {
	write(path, `---\n${JSON.stringify(fm)}\n---\n`);
}
function query(recipe = matrix, settings: Record<string, unknown> = params, change = (yaml: string) => yaml) {
	note(`${folder}/index.md`, { crosswalker_query: { slug, recipe, params: settings, query_id: 'q-2026-12-30-abc12345', schema_version: 2,
		generated_at: stamp.toISOString(), shape: recipe === matrix ? 'pivot' : 'table', view_file: `${folder}/view.base` } });
	write(`${folder}/view.base`, change(renderRecipeTemplate(recipe, settings)!));
	return createFsApp(root) as unknown as App;
}
function edge(id: string, extra: object = {}) {
	note(`${id}.md`, { kind: 'crosswalk-edge', _crosswalker: owner, subject_id: `left:${id}`, object_id: `right:${id}`,
		predicate_id: 'is_equivalent_to', ...extra });
}
function save(app: App) {
	return materializeQuery(app, slug, async () => { throw new Error('No database needed'); }, { now: stamp });
}
async function snapshot(app: App) {
	const result = await save(app);
	if ('error' in result) throw new Error(result.error);
	return { file: result.file, text: await app.vault.read(result.file) };
}
function cli() {
	return spawnSync('bun', ['--preload', './cli/preload.ts', 'cli/main.ts', 'snapshot', '--vault', root, '--query', slug], { cwd: REPO, encoding: 'utf8', timeout: 15_000 });
}

it('creates two distinct files even within one millisecond and never touches the old settings or stale flag', async () => {
	write(`${folder}/materialized/result.json`, 'old');
	write(`${folder}/materialized/stale.flag`, 'stale');
	edge('A'); edge('B', { match_confidence: 0.7 }); edge('C', { match_confidence: 0.6 }); edge('D', { predicate_modifier: 'NOT' });
	const app = query();
	const first = await snapshot(app);
	expect(first.file.path).toMatch(/^_crosswalker\/queries\/review\/snapshots\/2026-12-30T13-14-15.678Z\/review-.*\.md$/);
	expect(first.text).toContain('4 mappings read, 2 excluded.');
	expect(first.text).toContain('| left:A | 1 | – |');
	expect(first.text).toContain('| left:B | – | 1 |');
	expect(first.text).toMatch(/Saved 2026-12-\d\d \d\d:\d\d:15 \(UTC[+-]\d\d:\d\d\) from review\./);
	// The set has a name a reader knows, not only its id.
	expect(first.text).toMatch(/Mapping set: (?!iset-)\S.* \(iset-[a-z0-9]+\)\. Minimum confidence/);
	const second = await snapshot(app);
	expect(second.file.path).not.toBe(first.file.path);
	expect(second.text).toEqual(first.text);
	expect(await app.vault.read(first.file)).toEqual(first.text);
	expect(readFileSync(join(root, folder, 'materialized/result.json'), 'utf8')).toBe('old');
	expect(readFileSync(join(root, folder, 'materialized/stale.flag'), 'utf8')).toBe('stale');
});

it('keeps the query copy out of discovery, export, evidence resolution and regeneration, but includes it in package inventory', async () => {
	edge('A');
	const app = query();
	const before = discoverInstalledFrameworks(app);
	const { file, text } = await snapshot(app);
	expect(discoverInstalledFrameworks(app)).toEqual(before);
	expect(await scanQueries(app)).toHaveLength(1);
	expect(await regenerateAll(app)).toMatchObject({ scanned: 1, regenerated: 0, legacyDetected: 0, errors: [] });
	expect(await app.vault.read(file)).toBe(text);
	expect(await readVaultTree(app, `${folder}/snapshots`, { ignoreUnmanagedNotes: true })).toEqual({ concepts: [], crosswalkEdges: [], junctionNotes: [], hubs: [], skipped: [] });
	const projection = await projectFromTier1(app, { exec: jest.fn() }, { pathFilter: path => path === file.path });
	expect(projection).toMatchObject({ success: true, counts: { skipped: 1, concepts: 0, mappings: 0, junction_notes: 0 } });
	expect(vaultEvidenceResolver(app)(file.path, 'Link.md')).toBe('missing');
	expect(classifyArtifact(file.path, Buffer.from(text), parseYaml)).toEqual({ role: 'query', media_type: 'text/markdown', path: file.path });
});

it('filters by tactic and preserves an honest empty selection', async () => {
	edge('A', { tactic: 'Monitor' });
	const { text } = await snapshot(query('nist-csf-to-mitre-coverage', { ...params, tactic_filter: 'Check' }));
	expect(text).toContain('Tactic: Check.');
	expect(text).toContain('1 mapping read, 1 excluded.');
	expect(text).toContain('No mappings match this query.');
	expect(text).not.toContain('left:A');
});

it('preserves family order, labels, unresolved endpoints, negations and every page without creating backlinks or raw HTML', async () => {
	for (let i = 101; i >= 1; i--) edge(String(i), { review_status: i === 1 ? 'approved' : '' });
	edge('denied', { predicate_modifier: 'NOT', subject_label: '[[Bad]] | #tag\n<img src=x>' });
	const { text } = await snapshot(query('mappings-by-family', { mapping_set: params.mapping_set, group_side: 'target', family: '' }));
	expect(text).toContain('102 mappings read.');
	expect(text).toContain('101 mappings, 101 source controls, 101 target controls');
	expect(text).toContain('1 negated mapping excluded from totals.');
	expect(text).toContain('Denied relationship');
	expect(text).toContain('left:101 (no note found, or more than one)');
	expect(text).toContain('| Unscored | Not recorded |');
	expect(text.indexOf('left:2 ')).toBeLessThan(text.indexOf('left:10 '));
	expect(text).not.toMatch(/\[\[|#tag|<img/);
	expect(text).toContain('&#124;');
});

it.each(['controls-by-family-list', 'crosswalk-density-by-framework', 'skos-hierarchy-narrower'])('refuses native %s before creating a folder', async recipe => {
	expect(await save(query(recipe, {}))).toEqual({ error: expect.stringContaining('Obsidian calculates this view') });
	expect(existsSync(join(root, folder, 'snapshots'))).toBe(false);
});

it('refuses an incomplete index even when some notes match', async () => {
	edge('A'); edge('B');
	const app = query();
	const original = app.metadataCache.getFileCache;
	app.metadataCache.getFileCache = file => file.path === 'B.md' ? null : original(file);
	expect(await save(app)).toEqual({ error: expect.stringContaining('indexing') });
	expect(existsSync(join(root, folder, 'snapshots'))).toBe(false);
});

it('does not mistake a replacement query in the same folder for the selection', async () => {
	edge('A');
	expect(await materializeQuery(query(), slug, async () => { throw new Error(); }, { queryId: 'q-2026-12-30-00000000' })).toHaveProperty('error');
	expect(existsSync(join(root, folder, 'snapshots'))).toBe(false);
});

it('refuses an unreadable mapping table even when notes could produce a plausible answer', async () => {
	edge('A');
	write('broken.mapping-table.tsv', 'invalid');
	expect(await save(query())).toEqual({ error: expect.stringContaining('table headers') });
	expect(existsSync(join(root, folder, 'snapshots'))).toBe(false);
});

it('refuses a family with a broken endpoint instead of silently omitting the row', async () => {
	edge('A', { object_id: '' });
	expect(await save(query('mappings-by-family', { mapping_set: params.mapping_set, group_side: 'target', family: '' }))).toEqual({ error: expect.stringContaining('no source or target') });
	expect(existsSync(join(root, folder, 'snapshots'))).toBe(false);
});

it('refuses an unreadable note instead of reporting fewer mappings', async () => {
	edge('A');
	write('B.md', '---\nkind: crosswalk-edge\nsubject_id: [\n---\n');
	expect(await save(query())).toEqual({ error: expect.stringContaining('could not read their properties') });
	expect(existsSync(join(root, folder, 'snapshots'))).toBe(false);
});

it('checks the UTF-8 byte limit even below the cell limit', async () => {
	for (let i = 0; i < 100; i++) edge(String(i), { subject_id: `left:${i}${'界'.repeat(600)}` });
	expect(await save(query())).toEqual({ error: expect.stringContaining('too large for one readable Markdown note') });
	expect(existsSync(join(root, folder, 'snapshots'))).toBe(false);
});

it('refuses an oversized matrix before writing any of its panels', async () => {
	for (let i = 0; i <= 500; i++) edge(String(i));
	expect(await save(query())).toEqual({ error: expect.stringContaining('The limit is') });
	expect(existsSync(join(root, folder, 'snapshots'))).toBe(false);
});

it('reads a table from the CLI and refuses its partial rows after a bad edit', async () => {
	const path = 'claims.mapping-table.tsv';
	const tsv = serializeMappingTable({ crosswalker_format: MAPPING_TABLE_FORMAT, crosswalker_provenance: { import_set: { ...owner.import_set, mapping_form: 'table' } } },
		['A', 'B'].map(id => ({ row_id: id, subject_id: `left:${id}`, predicate_id: 'is_equivalent_to', object_id: 'right:X' })));
	write(path, tsv);
	query();
	const result = cli();
	expect(result.stderr).toBe('');
	expect(result.status).toBe(0);
	expect(readFileSync(join(root, result.stdout.trim()), 'utf8')).toContain('| left:A | 1 |');
	write(path, tsv.replace('left:B', ''));
	expect(await save(createFsApp(root) as unknown as App)).toEqual({ error: expect.stringContaining('Incomplete matrix') });
});

it('projects evidence afresh for each CLI call and ignores earlier snapshots', async () => {
	note('Blue.md', { curie: 'sky:A1', title: 'Blue', _crosswalker: {} });
	note('Link.md', { kind: 'junction-note', curie: 'links:1', subject: '[[Blue]]', subject_curie: 'sky:A1', predicate: 'has_evidence', object: '[[Register]]', coverage: 'full', status: 'approved', _crosswalker: {} });
	query('evidence-for-control', { control: 'sky:A1' });
	const before = cli();
	expect(before.stderr).toBe('');
	expect(readFileSync(join(root, before.stdout.trim()), 'utf8')).toContain('0 of 1 link count');
	write('Register.md', '# Register');
	const after = cli();
	expect(after.stderr).toBe('');
	expect(readFileSync(join(root, after.stdout.trim()), 'utf8')).toContain('1 of 1 link counts');
}, 30_000);

it('keeps the source warning in a saved evidence snapshot even when there are no links', () => {
	note('Blue.md', { curie: 'sky:A1', title: 'Blue', _crosswalker: owner });
	write(`_crosswalker/import-sets/${params.mapping_set}/source-columns.json`, JSON.stringify({
		kind: 'source-columns', columns: ['id'], incomplete: { kind: 'refresh', started_at: stamp.toISOString(), set_id: params.mapping_set },
	}));
	query('evidence-for-control', { control: 'sky:A1' });
	const result = cli();
	expect(result.stderr).toBe('');
	expect(readFileSync(join(root, result.stdout.trim()), 'utf8')).toContain('Controls no longer in the source may still be counted.');
}, 30_000);

it('splits wide grids into readable tables without dropping the last column or the last row', () => {
	const entries = Array.from({ length: 500 }, (_, i) => ({ a: `A${1000 + i}`, b: `B${1000 + i}` }));
	const grid = computePivotGrid(entries, { rowsBy: 'a', colsBy: 'b' });
	expect(grid.rowKeys.length * grid.colKeys.length).toBe(PIVOT_MAX_CELLS);
	const text = matrixMarkdown(grid);
	expect(text).toContain('Target columns 497 to 500 of 500');
	expect(text).toContain('| A1499 | – | – | – | 1 |');
});

function evidenceLink(id: string, object: string, extra: object = {}) {
	note('Blue.md', { curie: 'sky:A1', title: 'Blue', _crosswalker: {} });
	note(`Links/${id}.md`, { kind: 'junction-note', curie: `links:${id}`, subject: '[[Blue]]', subject_curie: 'sky:A1', predicate: 'has_evidence', object, coverage: 'full', status: 'approved', _crosswalker: {}, ...extra });
}

// A separate process makes the local calendar deterministic, even under Jest.
function evidenceAt(instant: string, zone: string, ready = true) {
	const run = spawnSync('bun', ['--preload', './cli/preload.ts', '-e', `
		import { createFsApp } from './cli/fs-app';
		import { saveSnapshot } from './cli/snapshot';
		const app = createFsApp(process.env.TEST_VAULT);
		app.workspace = { layoutReady: ${ready} };
		const result = await saveSnapshot(app, 'review', new Date(process.env.TEST_TIME));
		console.log('error' in result ? result.error : await app.vault.read(result.file));
	`], { cwd: REPO, encoding: 'utf8', env: { ...process.env, TZ: zone, TEST_VAULT: root, TEST_TIME: instant }, timeout: 15_000 });
	expect(run.stderr).toBe('');
	expect(run.status).toBe(0);
	return run.stdout;
}

it('refuses unchecked vault documents even if a web link still counts', () => {
	write('Doc.md', 'Evidence');
	evidenceLink('vault', '[[Doc]]');
	evidenceLink('web', 'https://docs.example.test');
	query('evidence-for-control', { control: 'sky:A1' });
	expect(evidenceAt(stamp.toISOString(), 'UTC', false)).toContain('Wait for the vault to finish loading');
	expect(existsSync(join(root, folder, 'snapshots'))).toBe(false);
});

it.each([
	['America/New_York', '2026-12-31T03:00:00.000Z', '2026-12-30 22:00:00 (UTC-05:00)', '1 of 1 link counts'],
	['Asia/Kolkata', '2026-12-30T18:29:59.999Z', '2026-12-30 23:59:59 (UTC+05:30)', '1 of 1 link counts'],
	['Asia/Kolkata', '2026-12-30T18:30:00.000Z', '2026-12-31 00:00:00 (UTC+05:30)', '0 of 1 link count'],
])('judges expiry by the same local day shown in %s at %s', (zone, instant, local, count) => {
	write('Doc.md', 'Evidence');
	evidenceLink('expires', '[[Doc]]', { expires_at: '2026-12-30' });
	query('evidence-for-control', { control: 'sky:A1' });
	const text = evidenceAt(instant, zone);
	expect(text).toContain(count);
	expect(text).toContain(`Saved ${local}`);
	expect(text).toContain(`saved_at: "${instant}"`);
	expect(existsSync(join(root, folder, 'snapshots', instant.replace(/:/g, '-')))).toBe(true);
});

it('identifies documents on paper without printing credentials or a button label', () => {
	for (const year of ['2025', '2026']) {
		write(`Docs/${year}/Same.md`, 'Evidence');
		evidenceLink(year, `[[Docs/${year}/Same|Register]]`);
	}
	write('Policies/Fresh.md', 'Evidence');
	evidenceLink('short', '[[Fresh]]');
	evidenceLink('file', 'file:///audit/archive.pdf');
	evidenceLink('mail', 'mailto:review@example.org');
	evidenceLink('empty', '[[]]');
	evidenceLink('web', 'https://reader:private@example.org/records?key=hidden#secret');
	query('evidence-for-control', { control: 'sky:A1' });
	const text = evidenceAt(stamp.toISOString(), 'UTC').replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
	for (const part of ['Docs/2025/Same.md', 'Docs/2026/Same.md', 'Policies/Fresh.md', 'file:///audit/archive.pdf', 'mailto:review@example.org', 'No document was recorded', 'Links/empty.md', 'Links/file.md', 'Links/mail.md', 'Links/web.md', 'https://example.org']) expect(text).toContain(part);
	expect(text).not.toMatch(/Open link note|reader:|private|hidden|secret|Expected: \[\[\]\]/);
});

it('prints each distinct reason once after the evidence table, including baseline and date details', () => {
	write('Doc.md', 'Evidence');
	for (const id of ['case1', 'case2']) evidenceLink(id, '[[Doc]]', { status: 'Approved' });
	evidenceLink('date', '[[Doc]]', { review_date: '2030-01-01' });
	evidenceLink('old', '[[Doc]]', { reviewed_against: { curie: 'sky:A1', review_cid: 'prior' } });
	evidenceLink('plain', '[[Doc]]');
	query('evidence-for-control', { control: 'sky:A1' });
	const text = evidenceAt(stamp.toISOString(), 'UTC');
	expect(text).toContain('Yes. The control has no content fingerprint.');
	const notes = text.slice(text.lastIndexOf('|') + 1);
	for (const reason of ['It must be in lower case.', 'The control carries no content fingerprint.', 'Re-approve this link to record the baseline.', 'A review date later than tomorrow does not count']) expect(notes.split(reason)).toHaveLength(2);
});

it('keeps a changed secondary evidence tab, but snapshots the unchanged Counts today tab', () => {
	write('Doc.md', 'Evidence');
	evidenceLink('one', '[[Doc]]');
	const app = query('evidence-for-control', { control: 'sky:A1' }, yaml => yaml.replace('      - object\n      - coverage', '      - coverage\n      - object'));
	const before = readFileSync(join(root, folder, 'view.base'), 'utf8');
	expect(evidenceAt(stamp.toISOString(), 'UTC')).toContain('1 of 1 link counts');
	expect(app.vault.getFileByPath(`${folder}/view.base`)).toBeTruthy();
	expect(readFileSync(join(root, folder, 'view.base'), 'utf8')).toBe(before);
});

it.each(['table filter', 'older tactic template', 'unrefreshed settings'])('explains drift for %s and can save after refreshing', async scenario => {
	const old = scenario === 'older tactic template';
	if (scenario === 'table filter') {
		write('set.mapping-table.tsv', serializeMappingTable({ crosswalker_format: MAPPING_TABLE_FORMAT, crosswalker_provenance: { import_set: { ...owner.import_set, mapping_form: 'table' } } },
			[{ row_id: 'A', subject_id: 'left:A', predicate_id: 'is_equivalent_to', object_id: 'right:X' }]));
	} else edge('A');
	const app = query(old ? 'nist-csf-to-mitre-coverage' : matrix, old ? { ...params, illustrative_set: params.mapping_set } : params, yaml => {
		if (old) return yaml.replace('Illustrative CSF to ATT&CK links (not coverage)', 'Mapping coverage matrix by tactic');
		if (scenario === 'table filter') return yaml.replace('  and:', `  and:\n    - 'status == "draft"'`);
		return yaml.replace('>= 0.7', '>= 0.5');
	});
	const result = await save(app);
	expect(result).toEqual({ error: expect.stringContaining('Maintenance: refresh saved query views') });
	expect(result).toEqual({ error: expect.stringMatching(/replaces manual changes.*custom filter/i) });
	expect(existsSync(join(root, folder, 'snapshots'))).toBe(false);
	const file = app.vault.getFileByPath(`${folder}/view.base`)!;
	const copy = await app.vault.create('Custom.base', await app.vault.read(file));
	expect(await regenerateAll(app)).toMatchObject({ regenerated: 1, errors: [] });
	expect(await app.vault.read(copy)).not.toBe(await app.vault.read(file));
	const { text } = await snapshot(app);
	expect(text).toContain('1 mapping read');
	if (old) expect(text).toContain('Illustrative CSF to ATT&CK links (not coverage)');
});

it('directs legacy folder queries to choose a set because refresh alone cannot add one', async () => {
	const app = query(matrix, { confidence_threshold: 0.7 });
	expect(await regenerateAll(app)).toMatchObject({ regenerated: 0 });
	expect(await save(app)).toEqual({ error: expect.stringContaining('choose a mapping set') });
	edge('A');
	expect((await snapshot(query())).text).toContain('1 mapping read');
});

it('resolves a new Markdown note before indexing, without trusting a snapshot path alone', async () => {
	write('Fresh.md', 'Evidence');
	write(`${folder}/snapshots/Other.md`, 'Evidence');
	const app = query();
	const original = app.metadataCache.getFileCache;
	app.metadataCache.getFileCache = file => file.path === 'Fresh.md' ? null : original(file);
	expect(await vaultEvidenceResolver(app)('Fresh', 'Link.md')).toBe('present');
	expect(evidenceStateForEditor(app, 'Fresh', 'Link.md')).toBe('present');
	expect(evidenceStateForEditor(app, `${folder}/snapshots/Other.md`, 'Link.md')).toBe('present');
});

it('recognizes an unindexed snapshot after a move and an ordinary note in the snapshot folder by content', async () => {
	edge('A');
	write(`${folder}/snapshots/Other.md`, 'Ordinary note');
	const app = query();
	const { file } = await snapshot(app);
	await app.vault.rename(file, 'Moved.md');
	app.metadataCache.getFileCache = () => null;
	const resolve = vaultEvidenceResolver(app);
	expect(await resolve('Moved', 'Link.md')).toBe('missing');
	expect(await resolve(`${folder}/snapshots/Other.md`, 'Link.md')).toBe('present');
});

it('cleans up only its own empty folders on failure and preserves concurrent content', async () => {
	edge('A');
	const app = query();
	const create = app.vault.create.bind(app.vault);
	app.vault.create = async () => { throw new Error('ENOSPC'); };
	expect(await save(app)).toHaveProperty('error');
	expect(existsSync(join(root, folder, 'snapshots'))).toBe(false);
	await app.vault.createFolder(`${folder}/snapshots`);
	expect(await save(app)).toHaveProperty('error');
	expect(existsSync(join(root, folder, 'snapshots'))).toBe(true);
	let other = '';
	app.vault.create = async path => {
		other = `${path.slice(0, path.lastIndexOf('/'))}/other.md`;
		await create(other, 'keep');
		throw new Error('ENOSPC');
	};
	expect(await save(app)).toHaveProperty('error');
	expect(readFileSync(join(root, other), 'utf8')).toBe('keep');
});

it('keeps both results when two callers claim the same timestamp asynchronously', async () => {
	edge('A');
	const app = query();
	const create = app.vault.createFolder.bind(app.vault);
	app.vault.createFolder = async path => { await new Promise(resolve => setTimeout(resolve, 10)); return create(path); };
	const [first, second] = await Promise.all([snapshot(app), snapshot(app)]);
	expect(first.file.path).not.toBe(second.file.path);
	expect(first.text).toBe(second.text);
});

it('claims a different name when a second CLI process has an older directory listing', async () => {
	edge('A');
	const first = query();
	const second = createFsApp(root) as unknown as App;
	const a = await snapshot(first);
	const b = await snapshot(second);
	expect(a.file.path).not.toBe(b.file.path);
	expect(await first.vault.read(a.file)).toEqual(b.text);
});

it('does not create autolinks or retain Unicode line separators in labels', async () => {
	edge('A', { subject_label: 'www.example.com WWW.example.test first\u2028line\u2029end' });
	const { text } = await snapshot(query('mappings-by-family', { mapping_set: params.mapping_set, group_side: 'target', family: '' }));
	const rendered = spawnSync('bun', ['-e', 'console.log(Bun.markdown.html(await Bun.stdin.text(), {tables:true, autolinks:true}))'], { input: text, encoding: 'utf8' });
	expect(rendered.stdout).toContain('example.test');
	expect(rendered.stdout).not.toContain('<a ');
	expect(text).not.toMatch(/[\u2028\u2029]/);
});

it.each(['writing', 'verifying', 'retiring'])('shows conversion state on the matrix while %s', async phase => {
	edge('A');
	write('set.mapping-table.tsv', serializeMappingTable({ crosswalker_format: MAPPING_TABLE_FORMAT, crosswalker_provenance: { import_set: { ...owner.import_set, mapping_form: 'table' } } },
		[{ row_id: 'A', subject_id: 'left:A', predicate_id: 'is_equivalent_to', object_id: 'right:X' }]));
	write(`${params.mapping_set}.converting.json`, JSON.stringify({ format: 'crosswalker-conversion-v1', import_set: params.mapping_set, from: 'notes', to: 'table', phase, target_path: 'set.mapping-table.tsv', source_count: 1, started_at: stamp.toISOString(), plugin_version: '1.0.0' }));
	expect((await snapshot(query())).text).toContain('Conversion in progress.');
});

it('applies the threshold to older sssom_confidence notes and accepts an unchanged view saved with the previous filter', async () => {
	edge('High', { sssom_confidence: 0.9 });
	edge('LowText', { sssom_confidence: '0.50' });
	edge('BothLow', { match_confidence: 0.4, sssom_confidence: 0.9 });
	edge('Unscored');
	const previousYaml = renderPreviousRecipeTemplates(matrix, params)[1];
	const app = query(matrix, params, () => previousYaml);
	const { text } = await snapshot(app);
	expect(text).toContain('4 mappings read, 2 excluded.');
	expect(text).toContain('left:High');
	expect(text).toContain('left:Unscored');
	expect(text).not.toContain('left:LowText');
	expect(text).not.toContain('left:BothLow');
	// CLI snapshot produces the same counts on the unchanged previous view.base.
	const run = cli();
	expect(run.stderr).toBe('');
	expect(run.status).toBe(0);
	const cliText = readFileSync(join(root, run.stdout.trim()), 'utf8');
	expect(cliText).toContain('4 mappings read, 2 excluded.');
	expect(cliText).not.toContain('left:LowText');
});

it.each(['0.1.9', '0.1.10'] as const)('accepts real unchanged %s matrix views in snapshots without drift and counts older sssom_confidence notes', async release => {
	const fixture = JSON.parse(
		readFileSync(join(__dirname, 'fixtures/older-query-views', `${release}.json`), 'utf8'),
	) as { files: Record<string, string> };
	const olderSet = { import_set: { id: 'iset-rkwfn4', scheme: 'endpoint-v1' } };
	note('High.md', { kind: 'crosswalk-edge', _crosswalker: olderSet, subject_id: 'acme:AC-1', object_id: 'beta:B-10', predicate_id: 'is_equivalent_to', sssom_confidence: '0.9' });
	note('Low.md', { kind: 'crosswalk-edge', _crosswalker: olderSet, subject_id: 'acme:AC-3', object_id: 'beta:B-30', predicate_id: 'is_equivalent_to', sssom_confidence: '0.50' });
	note('Unscored.md', { kind: 'crosswalk-edge', _crosswalker: olderSet, subject_id: 'acme:AC-2', object_id: 'beta:B-20', predicate_id: 'is_equivalent_to' });
	write('_crosswalker/queries/set-coverage-matrix/index.md', fixture.files['_crosswalker/queries/set-coverage-matrix/index.md']);
	write('_crosswalker/queries/set-coverage-matrix/view.base', fixture.files['_crosswalker/queries/set-coverage-matrix/view.base']);
	const app = createFsApp(root) as unknown as App;
	const saved = await materializeQuery(app, 'set-coverage-matrix', async () => { throw new Error('No database needed'); }, { now: stamp });
	if ('error' in saved) throw new Error(saved.error);
	const text = await app.vault.read(saved.file);
	expect(text).toContain('3 mappings read, 1 excluded.');
	expect(text).toContain('acme:AC-1');
	expect(text).toContain('acme:AC-2');
	expect(text).not.toContain('acme:AC-3');
});

it('keeps the folder-query message for a real 0.1.6 saved matrix view instead of reporting drift', async () => {
	const fixture = JSON.parse(
		readFileSync(join(__dirname, 'fixtures/older-query-views/0.1.6.json'), 'utf8'),
	) as { files: Record<string, string> };
	write('_crosswalker/queries/legacy-coverage-matrix/index.md', fixture.files['_crosswalker/queries/legacy-coverage-matrix/index.md']);
	write('_crosswalker/queries/legacy-coverage-matrix/view.base', fixture.files['_crosswalker/queries/legacy-coverage-matrix/view.base']);
	const app = createFsApp(root) as unknown as App;
	const result = await materializeQuery(app, 'legacy-coverage-matrix', async () => { throw new Error('No database needed'); }, { now: stamp });
	expect(result).toEqual({ error: expect.stringContaining('This older query selects a folder.') });
});
