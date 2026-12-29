import { FileManager, TFile } from 'obsidian';
import type { App } from 'obsidian';
import { migrateQueriesToFolderLayout } from '../src/views/migrate-query-layout';

const host = 'Review.md';
const legacy = {
	query_id: 'q-2026-05-15-a1b2c3d4',
	recipe: 'controls-by-family-list',
	shape: 'list',
	params: { framework_set: 'iset-demo12', family_filter: 'AC' },
	view_file: '_crosswalker/views/q-2026-05-15-a1b2c3d4.base',
	generated_at: '2026-05-15T20:55:00.000Z',
	schema_version: 1,
};
it('leaves a withdrawn legacy query in place and points to the coverage report', async () => {
	const vault = { getMarkdownFiles: () => [new TFile(host)], getAbstractFileByPath: () => null, create: jest.fn() };
	const query = { ...legacy, recipe: 'orphan-controls-no-evidence' };
	const metadataCache = { getFileCache: () => ({ frontmatter: { crosswalker_query: query } }) };
	const debug = { info: jest.fn(), warn: jest.fn() };
	const result = await migrateQueriesToFolderLayout({ app: { vault, metadataCache } as unknown as App, debug: debug as never });
	expect(debug.warn).toHaveBeenCalledWith('view', 'migrate-query-failed', result.errors[0].reason, { note: host });
	expect(result.errors).toEqual([{ note: host, reason: expect.stringMatching(/withdrawn.*Evidence: create coverage report/i) }]);
	expect(vault.create).not.toHaveBeenCalled();
});

const folder = '_crosswalker/queries/controls-by-family-list';
const index = `${folder}/index.md`;
const view = `${folder}/view.base`;

it('moves a v1 query once, preserving user settings, unrelated files and subsequent edits', async () => {
	const bodies = new Map([
		[host, `Review notes\n![[${legacy.view_file}#List]]\n![[Other.base]]`],
		[legacy.view_file, '# User-edited old view'],
		['Other.base', 'views: []'],
		['Other.md', `Unmanaged example ![[${legacy.view_file}]]`],
	]);
	const originals = new Map(bodies);
	const folders = new Set<string>();
	const fileManager = new FileManager();
	const metadata = fileManager.__frontmatter;
	metadata.set(host, { title: 'Keep my title', crosswalker_query: legacy });
	const writes: string[] = [];
	const vault = {
		getMarkdownFiles: () => [...bodies.keys()].filter(path => path.endsWith('.md')).map(path => new TFile(path)),
		getAbstractFileByPath: (path: string) => folders.has(path) ? { path } : bodies.has(path) ? new TFile(path) : null,
		read: async (file: TFile) => bodies.get(file.path),
		createFolder: async (path: string) => { folders.add(path); },
		create: async (path: string, body: string) => {
			if (bodies.has(path)) throw new Error(`Already exists: ${path}`);
			writes.push(path);
			bodies.set(path, body);
			return new TFile(path);
		},
		modify: async (file: TFile, body: string) => {
			writes.push(file.path);
			bodies.set(file.path, body);
		},
	};
	const app = {
		vault, fileManager,
		metadataCache: { getFileCache: (file: TFile) => ({ frontmatter: metadata.get(file.path) }) },
	} as unknown as App;

	expect(await migrateQueriesToFolderLayout({ app })).toEqual({ scanned: 1, migrated: 1, skipped: 0, errors: [] });
	expect(folders).toEqual(new Set([folder]));
	expect(writes.sort()).toEqual([host, index, view].sort());
	expect(fileManager.processFrontMatter.mock.calls.map(([file]) => file.path).sort()).toEqual([host, index].sort());
	expect(bodies.get(host)).toBe('Review notes\n![[controls-by-family-list/view.base]]\n![[Other.base]]');
	expect(metadata.get(host)).toEqual({ title: 'Keep my title', crosswalker_query_legacy: legacy });
	expect(metadata.get(index)?.crosswalker_query).toMatchObject({
		query_id: legacy.query_id, recipe: legacy.recipe, shape: 'list', params: legacy.params,
		schema_version: 2, slug: 'controls-by-family-list', view_file: view,
	});
	expect(bodies.get(index)).toContain('![[controls-by-family-list/view.base]]');
	expect(bodies.get(view)).toContain('note._crosswalker.import_set.id == "iset-demo12"');
	expect(bodies.get(view)).toContain('family.toString() == "AC"');
	expect(bodies.get(view)).toContain('family.toString().startsWith("AC-")');
	for (const [path, original] of originals) if (path !== host) expect(bodies.get(path)).toBe(original);

	// The index, not the old host or generated view, now owns the definition.
	const definition = metadata.get(index)!.crosswalker_query as Record<string, unknown>;
	definition.params = { ...legacy.params, family_filter: 'AU' };
	bodies.set(view, '# Hand-edited view');
	writes.length = 0;
	fileManager.processFrontMatter.mockClear();
	expect(await migrateQueriesToFolderLayout({ app })).toEqual({ scanned: 0, migrated: 0, skipped: 0, errors: [] });

	// Even if the old block is still visible, matching query identity protects the edited index.
	metadata.set(host, { crosswalker_query: legacy });
	expect(await migrateQueriesToFolderLayout({ app })).toEqual({ scanned: 1, migrated: 0, skipped: 1, errors: [] });
	expect(writes).toEqual([]);
	expect(fileManager.processFrontMatter).not.toHaveBeenCalled();
	expect(folders).toEqual(new Set([folder]));
	expect(metadata.get(index)?.crosswalker_query).toMatchObject({ params: { family_filter: 'AU' } });
	expect(bodies.get(view)).toBe('# Hand-edited view');
});
