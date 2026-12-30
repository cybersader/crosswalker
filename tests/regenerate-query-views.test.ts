/**
 * regenerate-query-views.test.ts — Phase 4.6 unit tests (Layout B+).
 * Regenerator now scans `_crosswalker/queries/**\/index.md` and rebuilds
 * the sibling `view.base` from the validated v2 frontmatter.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'js-yaml';
import { loadAllRecipes } from '../src/views/recipe-loader';
import { renderPreviousRecipeTemplates, renderRecipeTemplate } from '../src/views/recipe-templates';
import { regenerateAll, regenerateOne, yamlBodyMatches } from '../src/views/regenerate-query-views';
import { FileManager, TFile, Vault } from 'obsidian';
import type { CrosswalkerQueryFrontmatter } from '../src/views/query-frontmatter-schema';

function makeApp(opts: {
	markdownFiles?: TFile[];
	frontmatter?: Record<string, Record<string, unknown> | undefined>;
	existingBaseFiles?: Record<string, string>;
} = {}) {
	const vault: any = new Vault();
	const written = new Map<string, string>(Object.entries(opts.existingBaseFiles ?? {}));
	const folders = new Set<string>();
	vault.__written = written;
	vault.__folders = folders;

	vault.getAbstractFileByPath = jest.fn((path: string) => {
		if (folders.has(path)) return { path, children: [] };
		if (written.has(path)) {
			const t = new TFile(path);
			(t as any).extension = path.split('.').pop();
			return t;
		}
		return null;
	});
	vault.create = jest.fn(async (path: string, content: string) => {
		written.set(path, content);
		return new TFile(path);
	});
	vault.modify = jest.fn(async (f: TFile, content: string) => {
		written.set(f.path, content);
	});
	vault.createFolder = jest.fn(async (path: string) => {
		folders.add(path);
	});
	vault.read = jest.fn(async (f: TFile) => written.get(f.path) ?? '');
	vault.getMarkdownFiles = jest.fn(() => opts.markdownFiles ?? []);

	return {
		vault,
		fileManager: new FileManager(),
		metadataCache: {
			getFileCache: jest.fn((file: TFile) => {
				const fm = opts.frontmatter?.[file.path];
				return fm ? { frontmatter: fm } : null;
			}),
		},
	};
}

function validFm(slug = 'csf-coverage', queryId = 'q-2026-05-15-deadbeef'): CrosswalkerQueryFrontmatter {
	return {
		query_id: queryId,
		slug,
		recipe: 'nist-csf-coverage-matrix',
		shape: 'pivot',
		params: { confidence_threshold: 0.7 },
		view_file: `_crosswalker/queries/${slug}/view.base`,
		generated_at: '2026-05-15T20:55:00.000Z',
		schema_version: 2,
	};
}

// ---------------------------------------------------------------------------
// yamlBodyMatches — pure helper
// ---------------------------------------------------------------------------

describe('yamlBodyMatches', () => {
	it('treats identical body as match (ignoring header comments)', () => {
		const a = '# Auto-generated 2026-05-15\n# Recipe: r\n\nfilters: []\nviews: []';
		const b = '# Auto-generated 2026-05-16\n# Recipe: r\n\nfilters: []\nviews: []';
		expect(yamlBodyMatches(a, b)).toBe(true);
	});

	it('treats different body as mismatch', () => {
		const a = '# header\n\nfilters: []\nviews: []';
		const b = '# header\n\nfilters: [bar]\nviews: []';
		expect(yamlBodyMatches(a, b)).toBe(false);
	});

	it('handles content with no header comments', () => {
		expect(yamlBodyMatches('filters: []', 'filters: []')).toBe(true);
		expect(yamlBodyMatches('filters: []', 'filters: [bar]')).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// regenerateOne — operates on canonical index.md
// ---------------------------------------------------------------------------

describe('regenerateOne', () => {
	it('returns not-applicable when file has no crosswalker block', async () => {
		const app = makeApp({
			frontmatter: { '_crosswalker/queries/empty/index.md': { title: 'no query here' } },
		});
		const file = new TFile('_crosswalker/queries/empty/index.md');
		const r = await regenerateOne(app as never, file);
		expect(r).toBe('not-applicable');
	});

	it('returns regenerated when view.base is missing', async () => {
		const fm = validFm();
		const app = makeApp({
			frontmatter: { '_crosswalker/queries/csf-coverage/index.md': { crosswalker_query: fm } },
		});
		const file = new TFile('_crosswalker/queries/csf-coverage/index.md');
		const r = await regenerateOne(app as never, file);
		expect(r).toBe('regenerated');
		expect(app.vault.__written.has(fm.view_file)).toBe(true);
	});

	it('returns skipped when view.base content matches (idempotent)', async () => {
		const fm = validFm();
		const app = makeApp({
			frontmatter: { '_crosswalker/queries/csf-coverage/index.md': { crosswalker_query: fm } },
		});
		const file = new TFile('_crosswalker/queries/csf-coverage/index.md');
		await regenerateOne(app as never, file);
		expect(app.vault.__written.has(fm.view_file)).toBe(true);

		const r2 = await regenerateOne(app as never, file);
		expect(r2).toBe('skipped');
	});

	it('returns regenerated when frontmatter params change between runs', async () => {
		const fm = validFm();
		const app = makeApp({
			frontmatter: { '_crosswalker/queries/csf-coverage/index.md': { crosswalker_query: fm } },
		});
		const file = new TFile('_crosswalker/queries/csf-coverage/index.md');
		await regenerateOne(app as never, file);

		(app.metadataCache.getFileCache as jest.Mock).mockImplementation(() => ({
			frontmatter: { crosswalker_query: { ...fm, params: { confidence_threshold: 0.9 } } },
		}));
		const r = await regenerateOne(app as never, file);
		expect(r).toBe('regenerated');
	});

	it('returns error string when frontmatter is malformed', async () => {
		const app = makeApp({
			frontmatter: {
				'_crosswalker/queries/bad/index.md': { crosswalker_query: { recipe: 'incomplete' } },
			},
		});
		const file = new TFile('_crosswalker/queries/bad/index.md');
		const r = await regenerateOne(app as never, file);
		expect(typeof r).toBe('string');
		expect(r).toMatch(/[Mm]alformed|invalid|required/);
	});

	it('returns error string when recipe has no template', async () => {
		const fm: CrosswalkerQueryFrontmatter = {
			...validFm(),
			recipe: 'recipe-with-no-template',
		};
		const app = makeApp({
			frontmatter: { '_crosswalker/queries/csf-coverage/index.md': { crosswalker_query: fm } },
		});
		const file = new TFile('_crosswalker/queries/csf-coverage/index.md');
		const r = await regenerateOne(app as never, file);
		expect(typeof r).toBe('string');
		expect(r).toMatch(/[Nn]o template/);
	});
});

// ---------------------------------------------------------------------------
// regenerateAll — scans canonical query folders + detects legacy
// ---------------------------------------------------------------------------

describe('regenerateAll', () => {
	it('skips every shipped query whose saved view matches its template output', async () => {
		const { recipes } = await loadAllRecipes(makeApp() as never, 'A');
		expect(recipes.length).toBeGreaterThan(0);
		const markdownFiles: TFile[] = [];
		const frontmatter: Record<string, Record<string, unknown>> = {};
		const existingBaseFiles: Record<string, string> = {};
		for (const { id, shape } of recipes) {
			const fm = { ...validFm(id), recipe: id, shape,
				...(id === 'evidence-for-control' && { params: { control: 'nist:AC-2' } }) };
			const file = new TFile(`_crosswalker/queries/${id}/index.md`);
			markdownFiles.push(file);
			frontmatter[file.path] = { crosswalker_query: fm };
			existingBaseFiles[fm.view_file] = renderRecipeTemplate(id, fm.params)!;
			expect(existingBaseFiles[fm.view_file]).toContain('views:');
		}
		const app = makeApp({ markdownFiles, frontmatter, existingBaseFiles });
		expect(await regenerateAll(app as never)).toMatchObject({ scanned: recipes.length, skipped: recipes.length, regenerated: 0, errors: [] });
		expect(app.vault.create).not.toHaveBeenCalled();
		expect(app.vault.modify).not.toHaveBeenCalled();
	});

	it('logs all refresh problems even after the notice limit', async () => {
		const markdownFiles = Array.from({ length: 7 }, (_, i) => new TFile(`_crosswalker/queries/q${i}/index.md`));
		const frontmatter = Object.fromEntries(markdownFiles.map((file, i) => [file.path, {
			crosswalker_query: { ...validFm(`q${i}`), recipe: 'orphan-controls-no-evidence' },
		}]));
		const app = makeApp({ markdownFiles, frontmatter });
		const debug = { info: jest.fn(), warn: jest.fn() };
		const result = await regenerateAll(app as never, debug as never);
		expect(result.errors).toHaveLength(7);
		expect(debug.warn.mock.calls).toEqual(result.errors.map(({ reason, note }) => ['view', 'refresh-query-failed', reason, { note }]));
	});

	it('directs withdrawn queries to coverage and leaves their files untouched', async () => {
		const fm = { ...validFm('audit-gaps'), recipe: 'orphan-controls-no-evidence', shape: 'list' };
		const file = new TFile('_crosswalker/queries/audit-gaps/index.md');
		const app = makeApp({
			markdownFiles: [file], frontmatter: { [file.path]: { crosswalker_query: fm } },
			existingBaseFiles: { [fm.view_file]: 'keep this view' },
		});
		const result = await regenerateAll(app as never);
		expect(result.errors).toEqual([{ note: file.path, reason: expect.stringMatching(/audit-gaps.*withdrawn.*Evidence: create coverage report/i) }]);
		expect(app.vault.modify).not.toHaveBeenCalled();
		expect(app.vault.create).not.toHaveBeenCalled();
		expect(app.vault.__written.get(fm.view_file)).toBe('keep this view');
	});

	it('scans canonical query folders only; counts legacy separately', async () => {
		const fmA = validFm('coverage-a', 'q-2026-05-15-aaaaaaaa');
		const fmB = validFm('coverage-b', 'q-2026-05-15-bbbbbbbb');
		const app = makeApp({
			markdownFiles: [
				new TFile('_crosswalker/queries/coverage-a/index.md'),
				new TFile('_crosswalker/queries/coverage-b/index.md'),
				new TFile('My Host Note.md'), // user-authored note, not a canonical query
			],
			frontmatter: {
				'_crosswalker/queries/coverage-a/index.md': { crosswalker_query: fmA },
				'_crosswalker/queries/coverage-b/index.md': { crosswalker_query: fmB },
			},
		});
		const result = await regenerateAll(app as never);
		expect(result.scanned).toBe(2); // only canonical index.mds
		expect(result.regenerated).toBe(2);
		expect(result.skipped).toBe(0);
		expect(result.legacyDetected).toBe(0);
		expect(result.errors).toEqual([]);
	});

	it('detects legacy Phase 4.5 host-note frontmatter', async () => {
		const legacyFm = {
			query_id: 'q-2026-05-15-aaaaaaaa',
			recipe: 'nist-csf-coverage-matrix',
			shape: 'pivot',
			params: {},
			view_file: '_crosswalker/views/q-2026-05-15-aaaaaaaa.base',
			generated_at: '2026-05-15T20:55:00.000Z',
			schema_version: 1, // v1!
		};
		const app = makeApp({
			markdownFiles: [new TFile('My Legacy Note.md')],
			frontmatter: { 'My Legacy Note.md': { crosswalker_query: legacyFm } },
		});
		const result = await regenerateAll(app as never);
		expect(result.scanned).toBe(0); // legacy doesn't count as canonical
		// legacyDetected counts notes whose v1 frontmatter validates as v2 - actually
		// our reader is using v2 schema, so v1 frontmatter will fail validation and
		// counts as "present but malformed" — but readQueryFrontmatter.present is true.
		expect(result.legacyDetected).toBe(1);
	});

	it('counts errors when frontmatter is malformed at canonical location', async () => {
		const app = makeApp({
			markdownFiles: [new TFile('_crosswalker/queries/bad/index.md')],
			frontmatter: {
				'_crosswalker/queries/bad/index.md': { crosswalker_query: { recipe: 'incomplete' } },
			},
		});
		const result = await regenerateAll(app as never);
		expect(result.errors.length).toBe(1);
		expect(result.errors[0].note).toBe('_crosswalker/queries/bad/index.md');
	});

	it('returns zero counts on a vault with no queries', async () => {
		const app = makeApp({
			markdownFiles: [new TFile('a.md'), new TFile('b.md')],
			frontmatter: {},
		});
		const result = await regenerateAll(app as never);
		expect(result.scanned).toBe(0);
		expect(result.legacyDetected).toBe(0);
		expect(result.errors).toEqual([]);
	});

	it('rebuilds a saved query whose definition note is on disk but not in the metadata cache yet', async () => {
		const fm = validFm('cold-cache');
		const indexPath = '_crosswalker/queries/cold-cache/index.md';
		const noteContent = `---\n${JSON.stringify({ crosswalker_query: fm }, null, 2)}\n---\n# Cold cache query\n`;
		const app = makeApp({
			markdownFiles: [new TFile(indexPath)],
			frontmatter: {}, // metadataCache returns null (not indexed yet)
			existingBaseFiles: { [indexPath]: noteContent },
		});
		const result = await regenerateAll(app as never);
		expect(result.scanned).toBe(1);
		expect(result.regenerated).toBe(1);
		expect(result.errors).toEqual([]);
		expect(app.vault.__written.has(fm.view_file)).toBe(true);
	});

	it('reports an error instead of skipping when an unindexed query file cannot be read', async () => {
		const indexPath = '_crosswalker/queries/unreadable/index.md';
		const app = makeApp({
			markdownFiles: [new TFile(indexPath)],
			frontmatter: {},
		});
		app.vault.read = jest.fn(async () => { throw new Error('disk read error'); });
		const result = await regenerateAll(app as never);
		expect(result.scanned).toBe(1);
		expect(result.regenerated).toBe(0);
		expect(result.errors).toEqual([{
			note: indexPath,
			reason: expect.stringContaining(`Could not read ${indexPath}.`),
		}]);
	});

	it('startup refresh (onlyUnchanged) upgrades an unchanged previous matrix view, even after Bases quote reformatting, and never overwrites a user-edited view', async () => {
		const unchangedFm: CrosswalkerQueryFrontmatter = {
			...validFm('unchanged-matrix', 'q-2026-12-30-11111111'),
			params: { mapping_set: 'iset-demo12', confidence_threshold: 0.7 },
		};
		const reformattedFm: CrosswalkerQueryFrontmatter = {
			...validFm('reformatted-matrix', 'q-2026-12-30-22222222'),
			params: { mapping_set: 'iset-demo12', confidence_threshold: 0.7 },
		};
		const editedFm: CrosswalkerQueryFrontmatter = {
			...validFm('edited-matrix', 'q-2026-12-30-33333333'),
			params: { mapping_set: 'iset-demo12', confidence_threshold: 0.7 },
		};
		const previousYaml = renderPreviousRecipeTemplates('nist-csf-coverage-matrix', unchangedFm.params)[1];
		const reformattedYaml = previousYaml.replace(/'match_confidence >= 0\.7'/g, '"match_confidence >= 0.7"');
		const editedYaml = previousYaml.replace('  and:', '  and:\n    - \'review_status == "approved"\'');
		const app = makeApp({
			markdownFiles: [
				new TFile('_crosswalker/queries/unchanged-matrix/index.md'),
				new TFile('_crosswalker/queries/reformatted-matrix/index.md'),
				new TFile('_crosswalker/queries/edited-matrix/index.md'),
			],
			frontmatter: {
				'_crosswalker/queries/unchanged-matrix/index.md': { crosswalker_query: unchangedFm },
				'_crosswalker/queries/reformatted-matrix/index.md': { crosswalker_query: reformattedFm },
				'_crosswalker/queries/edited-matrix/index.md': { crosswalker_query: editedFm },
			},
			existingBaseFiles: {
				[unchangedFm.view_file]: `# Auto-generated earlier\n\n${previousYaml}\n`,
				[reformattedFm.view_file]: reformattedYaml,
				[editedFm.view_file]: editedYaml,
			},
		});
		const startup = await regenerateAll(app as never, undefined, { onlyUnchanged: true });
		expect(startup).toMatchObject({ scanned: 3, regenerated: 2, skipped: 1, errors: [] });
		expect(app.vault.__written.get(unchangedFm.view_file)).toContain('sssom_confidence');
		expect(app.vault.__written.get(reformattedFm.view_file)).toContain('sssom_confidence');
		// The hand-edited view was preserved intact on startup.
		expect(app.vault.__written.get(editedFm.view_file)).toBe(editedYaml);

		// A second startup run is a no-op for all three.
		const second = await regenerateAll(app as never, undefined, { onlyUnchanged: true });
		expect(second).toMatchObject({ scanned: 3, regenerated: 0, skipped: 3, errors: [] });

		// Explicit Maintenance: refresh saved query views still rebuilds the edited view from index.md.
		const manual = await regenerateAll(app as never);
		expect(manual).toMatchObject({ scanned: 3, regenerated: 1, skipped: 2, errors: [] });
		expect(app.vault.__written.get(editedFm.view_file)).toContain('sssom_confidence');
		expect(app.vault.__written.get(editedFm.view_file)).not.toContain('review_status');
	});

	it.each([
		['0.1.6', 4, 2],
		['0.1.9', 4, 4],
		['0.1.10', 4, 4],
		['0.1.11', 1, 7],
	] as const)('startup refresh (onlyUnchanged) upgrades every changed view written by real %s code while preserving hand edits', async (release, expectedUpgraded, expectedAlreadyCurrent) => {
		const fixture = JSON.parse(
			readFileSync(join(__dirname, 'fixtures/older-query-views', `${release}.json`), 'utf8'),
		) as {
			queries: Array<{ slug: string; recipe: string; params: Record<string, unknown>; indexPath: string; viewPath: string }>;
			files: Record<string, string>;
		};
		const markdownFiles: TFile[] = [];
		const frontmatter: Record<string, Record<string, unknown>> = {};
		const existingBaseFiles: Record<string, string> = {};
		for (const q of fixture.queries) {
			markdownFiles.push(new TFile(q.indexPath));
			const match = /^---\n([\s\S]*?)\n---/.exec(fixture.files[q.indexPath]);
			frontmatter[q.indexPath] = load(match![1]) as Record<string, unknown>;
			existingBaseFiles[q.indexPath] = fixture.files[q.indexPath];
			existingBaseFiles[q.viewPath] = fixture.files[q.viewPath];
		}
		const app = makeApp({ markdownFiles, frontmatter, existingBaseFiles });
		const first = await regenerateAll(app as never, undefined, { onlyUnchanged: true });
		expect(first).toEqual({
			scanned: fixture.queries.length,
			regenerated: expectedUpgraded,
			skipped: expectedAlreadyCurrent,
			legacyDetected: 0,
			errors: [],
		});
		for (const q of fixture.queries) {
			expect(app.vault.__written.get(q.indexPath)).toBe(fixture.files[q.indexPath]);
			const expected = renderRecipeTemplate(q.recipe, q.params)!;
			expect(yamlBodyMatches(app.vault.__written.get(q.viewPath)!, expected)).toBe(true);
		}
		// A second startup pass is a no-op.
		expect(await regenerateAll(app as never, undefined, { onlyUnchanged: true })).toMatchObject({
			scanned: fixture.queries.length,
			regenerated: 0,
			skipped: fixture.queries.length,
			errors: [],
		});

		// Hand-edited matrices and family lists from that release stay untouched on startup.
		const family = fixture.queries.find(q => q.recipe === 'controls-by-family-list')!;
		for (const q of [fixture.queries[0], family]) {
			const edited = fixture.files[q.viewPath].replace('  and:', '  and:\n    - \'review_status == "approved"\'');
			expect(edited).not.toBe(fixture.files[q.viewPath]);
			app.vault.__written.set(q.viewPath, edited);
			expect(await regenerateAll(app as never, undefined, { onlyUnchanged: true })).toMatchObject({
				regenerated: 0,
				skipped: fixture.queries.length,
				errors: [],
			});
			expect(app.vault.__written.get(q.viewPath)).toBe(edited);
			expect(app.vault.__written.get(q.indexPath)).toBe(fixture.files[q.indexPath]);
		}
	});

	it('leaves view.base alone on startup when index.md params were edited, and applies them on explicit refresh', async () => {
		const fm: CrosswalkerQueryFrontmatter = {
			...validFm('edited-params', 'q-2026-12-30-44444444'),
			params: { mapping_set: 'iset-demo12', confidence_threshold: 0.7 },
		};
		const generated07 = renderRecipeTemplate(fm.recipe, fm.params)!;
		const app = makeApp({
			markdownFiles: [new TFile('_crosswalker/queries/edited-params/index.md')],
			frontmatter: {
				'_crosswalker/queries/edited-params/index.md': {
					crosswalker_query: { ...fm, params: { mapping_set: 'iset-demo12', confidence_threshold: 0.9 } },
				},
			},
			existingBaseFiles: { [fm.view_file]: generated07 },
		});
		// Startup cannot distinguish an edited index.md from a hand-edited view.base, so it skips.
		expect(await regenerateAll(app as never, undefined, { onlyUnchanged: true })).toMatchObject({
			scanned: 1,
			regenerated: 0,
			skipped: 1,
			errors: [],
		});
		expect(app.vault.__written.get(fm.view_file)).toBe(generated07);
		// Explicit Maintenance: refresh saved query views applies the edited index.md params.
		expect(await regenerateAll(app as never)).toMatchObject({
			scanned: 1,
			regenerated: 1,
			skipped: 0,
			errors: [],
		});
		expect(app.vault.__written.get(fm.view_file)).toContain('>= 0.9');
	});
});
