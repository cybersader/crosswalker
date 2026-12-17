/**
 * sssom-importer.test.ts — Phase 2 v0.1.6 integration tests for the SSSOM importer
 *
 * Per Ch 35. Uses a mock vault (existing pattern from generation-modules.test.ts)
 * to verify that importSssom() orchestrates parser + generation correctly without
 * needing a live Obsidian harness.
 *
 * Coverage:
 *   - Real fixture import → 11 junction-edge notes created
 *   - Source/target ontology detection from header
 *   - Parse-error path (returns SssomImportResult with skipped='parse-error')
 *   - Empty file path
 *   - Synthetic recipe construction works against existing crosswalk-edge generation
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseYaml, type App } from 'obsidian';

import { seedStampedSssomSet } from './helpers/stamped-sssom-set';
import { importSssom, sssomEdgeCurie } from '../src/import/sssom-importer';

const FIXTURE_PATH = join(__dirname, '..', 'tools', 'fixtures', 'synthetic', 'nist-csf-to-iso27001.sssom.tsv');

/** Minimal mock vault that records writes + reads. Mirrors the pattern from generation-modules.test.ts. */
function makeMockApp(): { app: App; written: Map<string, string>; folders: Set<string> } {
	const written = new Map<string, string>();
	const folders = new Set<string>();
	const retained = new Map<string, string>();
	const app = {
		vault: {
			getFiles: () => [...written.keys()].map(path => ({ path })),
			getMarkdownFiles: () => [...written.keys()]
				.filter((path) => path.endsWith('.md'))
				.map((path) => ({
					path,
					basename: path.split('/').pop()?.replace(/\.md$/, '') ?? path,
					extension: 'md',
				})),
			adapter: {
				exists: async (p: string) => written.has(p) || retained.has(p) || folders.has(p),
				read: async (p: string) => retained.get(p) ?? written.get(p)!,
				write: async (p: string, text: string) => { retained.set(p, text); },
				mkdir: async (p: string) => {
					folders.add(p);
				},
			},
			getAbstractFileByPath: (p: string) => {
				if (folders.has(p)) return { path: p, children: [] } as any;
				if (written.has(p)) {
					return { path: p, basename: p.split('/').pop()?.replace('.md', '') ?? p, extension: 'md' } as any;
				}
				return null;
			},
			create: async (p: string, content: string) => {
				written.set(p, content);
				return { path: p } as any;
			},
			modify: async (file: any, content: string) => {
				written.set(file.path, content);
			},
			read: async (file: any) => written.get(file.path) ?? '',
			cachedRead: async (file: any) => written.get(file.path) ?? '',
			createFolder: async (p: string) => {
				folders.add(p);
			},
		},
		metadataCache: {
			getFileCache: (file: { path: string }) => {
				const content = written.get(file.path) ?? '';
				const match = content.match(/^---\n([\s\S]*?)\n---/);
				return { frontmatter: match ? parseYaml(match[1]) : undefined };
			},
		},
		fileManager: {
			processFrontMatter: async (file: any, fn: (fm: Record<string, unknown>) => void) => {
				const content = written.get(file.path) ?? '';
				const fmMatch = content.match(/^---\n([\s\S]*?)\n---/);
				const fm: Record<string, unknown> = {};
				if (fmMatch) {
					try {
						const lines = fmMatch[1].split('\n');
						for (const ln of lines) {
							const m = ln.match(/^([^:]+):\s*(.*)$/);
							if (m) fm[m[1].trim()] = m[2].trim();
						}
					} catch {
						// best-effort
					}
				}
				fn(fm);
				const fmYaml = Object.entries(fm)
					.map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
					.join('\n');
				const body = content.replace(/^---\n[\s\S]*?\n---/, '').trimStart();
				written.set(file.path, `---\n${fmYaml}\n---\n${body}`);
			},
		},
	} as unknown as App;
	return { app, written, folders };
}

/**
 * Whether `path` holds the set's release record (Tier 1 `kind: mapping-set`,
 * added 2026-10-03). Path and count assertions below are about mapping notes,
 * so they leave the one record note out; mapping-set.test.ts asserts the record.
 */
function isReleaseRecord(written: Map<string, string>, path: string): boolean {
	return /^kind: mapping-set$/m.test(written.get(path) ?? '');
}

describe('importSssom — happy path with real fixture', () => {
	it('imports 11 junction-edge notes from the NIST CSF → ISO 27001 fixture', async () => {
		const tsv = readFileSync(FIXTURE_PATH, 'utf-8');
		const { app, written } = makeMockApp();

		const result = await importSssom(app, tsv, null, null, {
			runTier2Projection: false,
			overwriteMode: 'replace',
		});

		expect(result.skipped).toBeUndefined();
		expect(result.parse.errors).toEqual([]);
		expect(result.parse.rows.length).toBe(11);
		expect(result.source).toBe('csf');
		expect(result.target).toBe('iso27001');
		expect(result.folder).toBe('_crosswalker/mappings/csf-to-iso27001');
		expect(result.generation?.success).toBe(true);
		expect(result.generation?.created.length).toBe(11);

		// Verify files were written under the expected folder
		const writtenPaths = Array.from(written.keys());
		const inFolder = writtenPaths.filter((p) => p.startsWith('_crosswalker/mappings/csf-to-iso27001/') && !isReleaseRecord(written, p));
		expect(writtenPaths.filter((p) => isReleaseRecord(written, p))).toHaveLength(1);
		expect(inFolder.length).toBe(11);

		// One deterministic assertion note should contain the first row's endpoints.
		const firstFile = writtenPaths.find((p) =>
			(written.get(p) ?? '').includes('csf:GV.OC-01'),
		);
		expect(firstFile).toBeDefined();
		const content = written.get(firstFile!) ?? '';
		// YAML emitter quotes values containing colons — accept either form.
		expect(content).toMatch(/subject_id: ["']?csf:GV\.OC-01["']?/);
		expect(content).toMatch(/object_id: ["']?iso27001:A\.5\.1["']?/);
		// SKOS predicate normalized to STRM `is_approximate_to` (skos:closeMatch → close);
		// original SSSOM predicate preserved as `sssom_predicate`.
		expect(content).toContain('predicate_id: is_approximate_to');
		expect(content).toMatch(/sssom_predicate: ["']?skos:closeMatch["']?/);
	});
});

describe('importSssom — publisher ID-only mapping rows', () => {
	it('renders a row without optional labels or confidence, including endpoint identity', async () => {
		const { app, written } = makeMockApp();
		const result = await importSssom(app,
			'subject_id\tpredicate_id\tobject_id\tmapping_justification\nfoo:Alpha\tskos:relatedMatch\tbar:Beta\tsynthetic',
			null, null, { runTier2Projection: false, importSet: 'new-set-qualified' });
		expect(result.generation?.success).toBe(true);
		expect(result.generation?.created).toHaveLength(1);
		expect([...written.values()][0]).toContain('foo:Alpha');
	});
});

describe('importSssom — confidence', () => {
	// Tier 1 types match_confidence as a number from 0 to 1. The queries and the
	// query database read that field, so a text copy under another key left every
	// imported edge unrated. Blank is unknown and must not become 0.
	it('writes match_confidence as a number and leaves it out when the row has none', async () => {
		const tsv = `subject_id\tpredicate_id\tobject_id\tmapping_justification\tconfidence
foo:A\tskos:exactMatch\tbar:A\tsynthetic\t0.85
foo:B\tskos:exactMatch\tbar:B\tsynthetic\t`;
		const { app, written } = makeMockApp();
		const result = await importSssom(app, tsv, null, null, { runTier2Projection: false, importSet: 'new-set-qualified' });
		expect(result.generation?.success).toBe(true);
		const edges = [...written.values()]
			.filter((text) => !/^kind: mapping-set$/m.test(text))
			.map((text) => parseYaml(/^---\n([\s\S]*?)\n---/.exec(text)![1]) as Record<string, unknown>);
		const rated = edges.find((fm) => fm.subject_id === 'foo:A')!;
		const unrated = edges.find((fm) => fm.subject_id === 'foo:B')!;
		expect(rated.match_confidence).toBe(0.85);
		expect(unrated).not.toHaveProperty('match_confidence');
		for (const fm of edges) expect(fm).not.toHaveProperty('sssom_confidence');
	});
});

describe('importSssom — SKOS→STRM direction convention', () => {
	// Pins the direction semantics (fixed 2026-06-12 — the original map inverted SKOS).
	// Per the SKOS spec, `A skos:broadMatch B` states B is the BROADER concept (A ⊂ B),
	// so the STRM edge must read `A is_narrower_than B`. If this test fails, someone
	// re-inverted the map — see SKOS_TO_STRM in src/import/sssom-importer.ts AND its
	// mirror in tools/crosswalk-from-olir.ts (keep both in sync).
	it('broadMatch → is_narrower_than, narrowMatch → is_broader_than', async () => {
		// Optional labels and confidence now fall back for publisher ID-only rows.
		const tsv = `subject_id\tsubject_label\tpredicate_id\tobject_id\tobject_label\tmapping_justification\tconfidence
nist:AC-1\tPolicy\tskos:broadMatch\tiso:A.1\tGovernance\tsemapv:ManualMappingCuration\t0.9
nist:AC-2\tAccounts\tskos:narrowMatch\tiso:A.2\tIdentity\tsemapv:ManualMappingCuration\t0.9`;
		const { app, written } = makeMockApp();
		const result = await importSssom(app, tsv, null, null, { runTier2Projection: false });
		expect(result.generation?.created.length).toBe(2);

		const contents = Array.from(written.values());
		const broad = contents.find((c) => c.includes('skos:broadMatch'));
		const narrow = contents.find((c) => c.includes('skos:narrowMatch'));
		expect(broad).toContain('predicate_id: is_narrower_than');
		expect(narrow).toContain('predicate_id: is_broader_than');
	});
});

describe('importSssom — error paths', () => {
	it('refuses a matching unowned note on a default import even before indexing finishes', async () => {
		const { app, written } = makeMockApp();
		const path = 'Archive/old link.md';
		const original = `---
kind: crosswalk-edge
curie: xwalk:old
subject_id: foo:A
object_id: bar:B
predicate_id: is_equivalent_to
_crosswalker:
  recipe:
    id: old-recipe
---
My review notes.\n`;
		written.set(path, original);
		jest.spyOn(app.metadataCache, 'getFileCache').mockReturnValue(null);
		const result = await importSssom(app,
			'subject_id\tpredicate_id\tobject_id\tmapping_justification\nfoo:A\tskos:exactMatch\tbar:B\tsynthetic',
			null, null, { runTier2Projection: false });

		expect(result.generation?.errors).toEqual([{ row: 1, message: expect.stringContaining(path) }]);
		expect(result.generation?.success).toBe(false);
		expect([...written]).toEqual([[path, original]]);
	});

	it('returns parse-error skip when TSV is missing required column', async () => {
		const { app } = makeMockApp();
		const result = await importSssom(app, 'subject_id\tobject_id\nfoo:1\tbar:1', null, null, {
			runTier2Projection: false,
		});
		expect(result.skipped).toBe('parse-error');
		expect(result.parse.errors[0]).toMatch(/predicate_id/);
		expect(result.generation).toBeNull();
	});

	it('returns no-rows skip when TSV is data-empty', async () => {
		const { app } = makeMockApp();
		const result = await importSssom(app, 'subject_id\tpredicate_id\tobject_id\n', null, null, {
			runTier2Projection: false,
		});
		expect(result.skipped).toBe('no-rows');
		expect(result.generation).toBeNull();
	});

	it('returns parse-error when ontology pair cannot be detected', async () => {
		// Rows have CURIEs without a prefix (no colon)
		const { app } = makeMockApp();
		const result = await importSssom(
			app,
			'subject_id\tpredicate_id\tobject_id\nfoo\tbar\tbaz',
			null,
			null,
			{ runTier2Projection: false },
		);
		expect(result.skipped).toBe('parse-error');
		expect(result.parse.errors.some((e) => /ontology pair/i.test(e))).toBe(true);
	});
});

describe('importSssom — option overrides', () => {
	it('respects sourceOntology + targetOntology overrides', async () => {
		const tsv = `subject_id\tpredicate_id\tobject_id
nist:AC-1\tskos:closeMatch\tiso:A.1`;
		const { app } = makeMockApp();
		const result = await importSssom(app, tsv, null, null, {
			runTier2Projection: false,
			sourceOntology: 'custom-nist',
			targetOntology: 'custom-iso',
		});
		expect(result.source).toBe('custom-nist');
		expect(result.target).toBe('custom-iso');
		expect(result.folder).toBe('_crosswalker/mappings/custom-nist-to-custom-iso');
	});

	it('respects custom outputFolder', async () => {
		const tsv = `subject_id\tpredicate_id\tobject_id
nist:AC-1\tskos:closeMatch\tiso:A.1`;
		const { app } = makeMockApp();
		const result = await importSssom(app, tsv, null, null, {
			runTier2Projection: false,
			outputFolder: 'custom/folder/path',
		});
		expect(result.folder).toBe('custom/folder/path');
	});
});


describe('importSssom — mapping-set isolation and occurrences', () => {
	const mixed = `# subject_source: "x"
# object_source: "y"
subject_id\tpredicate_id\tobject_id\tmapping_set_id\tsubject_label\tobject_label\tmapping_justification\tconfidence
x:A\tskos:exactMatch\ty:B\tset:one\tA\tB\tsemapv:ManualMappingCuration\t1
x:A\tskos:exactMatch\ty:B\tset:one\tA\tB\tsemapv:ManualMappingCuration\t1
x:C\tskos:exactMatch\ty:D\tset:two\tC\tD\tsemapv:ManualMappingCuration\t1`;

	/**
	 * Release isolation is deliberately HELD (2026-08-21). Assertion identity stays
	 * endpoint-derived, so a note keeps the identity it already had and reconciliation
	 * can still follow it. The cost, restored from pre-P3 behavior and asserted here
	 * so it is visible rather than discovered: two assertions sharing endpoints
	 * resolve to one identity, and every mapping set shares the pair root.
	 *
	 * mapping_set_id is still recorded on the note as provenance. It simply does not
	 * participate in identity, which is what makes it migration-free.
	 *
	 * AM-27 (2026-08-31) changed two things here, both deliberately. This import
	 * names no set, so it MINTS one, and a new set derives identities injectively:
	 * the endpoint token `x:A` can no longer be written as `x-A`, because `x-A` is
	 * a different endpoint that used to answer to the same name. The readable head
	 * is unchanged and a digest of the exact endpoint is appended. And the second
	 * row sharing a pair is now a NAMED REFUSAL rather than a silent overwrite.
	 * A set that already exists keeps its old form - see the endpoint-v1
	 * byte-identity test below.
	 */
	it('writes endpoint-identified notes in one shared folder, refusing a duplicate pair', async () => {
		const { app, written } = makeMockApp();
		const result = await importSssom(app, mixed, null, null, { runTier2Projection: false });
		expect(result.skipped).toBeUndefined();

		const paths = [...written.keys()].filter((path) => path.endsWith('.md') && !isReleaseRecord(written, path));
		// Three source rows, two distinct endpoint pairs -> two notes.
		expect(new Set(paths).size).toBe(2);
		// One shared destination folder, not one per mapping set.
		expect(new Set(paths.map((path) => path.split('/').slice(0, -1).join('/'))).size).toBe(1);
		// New sets use readable endpoint stems plus a stable per-identity suffix.
		// Legacy-set fixtures below explicitly retain their original template.
		expect(paths.every((path) => /\/[A-D] · [A-D] \([a-f0-9]{8}\)\.md$/.test(path))).toBe(true);
		const curies = [...written.values()]
			// The emitter quotes a value containing a colon, and every curie has one.
			.map((text) => /^curie: (.*)$/m.exec(text.replace(/^---\n/, ''))?.[1]?.trim().replace(/^["']|["']$/g, ''))
			.filter((value): value is string => typeof value === 'string');
		expect(curies).toHaveLength(2);
		expect(curies.every((curie) => /^sssom:cw-x-[A-D]--[0-9a-f]{10}-y-[A-D]--[0-9a-f]{10}$/.test(curie))).toBe(true);

		// The third row of the pair is reported, not silently merged into the first.
		expect(result.generation!.errors).toHaveLength(1);
		expect(result.generation!.errors[0].message).toContain('Duplicate identity in this import');

		// Provenance is still carried, it just is not part of identity.
		const bodies = [...written.values()].join('\n');
		expect(bodies).toContain('mapping_set_id');
	});

	/**
	 * Endpoint-derived identity is order-independent by construction: the same rows in
	 * any order produce the same note paths. Note what this does NOT claim — two rows
	 * that differ only in metadata share endpoints, so they resolve to one identity;
	 * AM-27 (2026-08-31) makes the second one a named refusal rather than the silent
	 * overwrite it used to be. set-qualified-v1 isolates releases from each other; it
	 * does not turn metadata-distinct duplicates inside one release into separate
	 * assertions.
	 *
	 * The header carries every column the bundled crosswalk recipe renders. It used
	 * to carry the minimum, which made render() fail on every row and left this test
	 * comparing two empty path lists — green about nothing.
	 */
	it('produces the same note paths regardless of source row order', async () => {
		const header = `# subject_source: "x"
# object_source: "y"
subject_id\tpredicate_id\tobject_id\tmapping_set_id\tsubject_label\tobject_label\tmapping_justification\tconfidence`;
		const first = 'x:A\tskos:exactMatch\ty:B\tset:one\tA\tB\tsemapv:ManualMappingCuration\t1';
		const second = 'x:A\tskos:exactMatch\ty:B\tset:one\tA\tB\tsemapv:LexicalMatching\t1';
		const a = makeMockApp();
		const b = makeMockApp();
		await importSssom(a.app, `${header}\n${first}\n${second}`, null, null, { runTier2Projection: false });
		await importSssom(b.app, `${header}\n${second}\n${first}`, null, null, { runTier2Projection: false });
		const paths = (written: Map<string, string>) => [...written.keys()].filter((path) => path.endsWith('.md') && !isReleaseRecord(written, path)).sort();
		expect(paths(a.written)).toEqual(paths(b.written));
		// Not vacuously equal: both runs actually wrote the one note the pair resolves to.
		expect(paths(a.written)).toHaveLength(1);
	});

	const releaseHeader = `# subject_source: "x"
# object_source: "y"
subject_id	predicate_id	object_id	mapping_set_id	subject_label	object_label	mapping_justification	confidence`;
	const releaseRows = [
		'x:A\tskos:exactMatch\ty:B\trelease:one\tA\tB\tsemapv:ManualMappingCuration\t1',
		'x:C\tskos:closeMatch\ty:D\trelease:one\tC\tD\tsemapv:ManualMappingCuration\t0.8',
	];

	it('keeps endpoint-v1 identities byte-identical when refreshing an existing set', async () => {
		expect(sssomEdgeCurie(
			{ subject_id: 'x:A', object_id: 'y:B' },
			{ id: 'iset-old111', scheme: 'endpoint-v1' },
		)).toBe('cw-x-A-y-B');

		const { app, written } = makeMockApp();
		const options = {
			runTier2Projection: false,
			importSet: { id: 'iset-old111', scheme: 'endpoint-v1' } as const,
		};
		await seedStampedSssomSet(app, 'iset-old111', 'endpoint-v1');
		const first = await importSssom(app, `${releaseHeader}\n${releaseRows.join('\n')}`, null, null, options);
		expect(first.generation?.success).toBe(true);
		const before = [...written.keys()].filter((path) => path.endsWith('.md') && !isReleaseRecord(written, path)).sort();

		await importSssom(app, `${releaseHeader}\n${[...releaseRows].reverse().join('\n')}`, null, null, {
			runTier2Projection: false,
			importSet: { id: 'iset-old111' },
		});
		const after = [...written.keys()].filter((path) => path.endsWith('.md') && !isReleaseRecord(written, path)).sort();

		expect(after).toEqual(before);
		expect(after).toEqual([
			'_crosswalker/mappings/x-to-y/cw-x-a-y-b.md',
			'_crosswalker/mappings/x-to-y/cw-x-c-y-d.md',
		]);
		expect(after.some((path) => path.includes('/cwset-'))).toBe(false);
	});

	it('lets two releases coexist as separate sets without changing the first set notes', async () => {
		const { app, written } = makeMockApp();
		await seedStampedSssomSet(app, 'iset-old111', 'endpoint-v1');
		const firstTsv = `${releaseHeader}\n${releaseRows.join('\n')}`;
		const first = await importSssom(app, firstTsv, null, null, {
			runTier2Projection: false,
			importSet: { id: 'iset-old111', scheme: 'endpoint-v1' },
		});
		expect(first.generation?.success).toBe(true);
		const firstSetBefore = new Map(
			[...written].filter(([path]) => /\/cw-x-[ac]-y-[bd]\.md$/.test(path)),
		);

		expect(firstSetBefore.size).toBe(2);

		await seedStampedSssomSet(app, 'iset-new222', 'set-qualified-v1');
		const secondRows = releaseRows.map((row) => row.replace('release:one', 'release:two'));
		const second = await importSssom(app, `${releaseHeader}\n${secondRows.join('\n')}`, null, null, {
			runTier2Projection: false,
			importSet: { id: 'iset-new222', scheme: 'set-qualified-v1' },
		});
		expect(second.generation?.success).toBe(true);

		for (const [path, content] of firstSetBefore) expect(written.get(path)).toBe(content);
		const allPaths = [...written.keys()].filter((path) => path.endsWith('.md') && !isReleaseRecord(written, path)).sort();
		expect(allPaths).toHaveLength(4);
		expect(allPaths.filter((path) => path.includes('/cwset-iset-new222-'))).toHaveLength(2);
		const secondSetBodies = allPaths
			.filter((path) => path.includes('/cwset-iset-new222-'))
			.map((path) => written.get(path) ?? '')
			.join('\n');
		expect(secondSetBodies).toContain('id: iset-new222');
		expect(secondSetBodies).toContain('scheme: set-qualified-v1');
	});

	it('keeps set-qualified identities stable under source row reordering', async () => {
		const a = makeMockApp();
		const b = makeMockApp();
		const options = {
			runTier2Projection: false,
			importSet: { id: 'iset-new222', scheme: 'set-qualified-v1' } as const,
		};
		await seedStampedSssomSet(a.app, 'iset-new222', 'set-qualified-v1');
		await seedStampedSssomSet(b.app, 'iset-new222', 'set-qualified-v1');
		await importSssom(a.app, `${releaseHeader}\n${releaseRows.join('\n')}`, null, null, options);
		await importSssom(b.app, `${releaseHeader}\n${[...releaseRows].reverse().join('\n')}`, null, null, options);
		const paths = (written: Map<string, string>) => [...written.keys()].filter((path) => path.endsWith('.md') && !isReleaseRecord(written, path)).sort();

		expect(paths(a.written)).toEqual(paths(b.written));
		expect(paths(a.written)).toEqual([
			'_crosswalker/mappings/x-to-y/cwset-iset-new222-x-a-y-b.md',
			'_crosswalker/mappings/x-to-y/cwset-iset-new222-x-c-y-d.md',
		]);
	});
});

// ---------------------------------------------------------------------------
// AM-26 sweep (2026-08-31): NOT COVERED HERE, and the reason is worth recording.
//
// `preflightMappingSetDestinations` is meant to refuse an import into a folder
// already holding another mapping set's edges, and pass 10 gave it a
// raw-frontmatter fallback so a cache-cold crosswalk note could no longer slip
// past it. No test asserts that fallback because the guard CANNOT FIRE: the
// `destinationSets` map it iterates is constructed empty at
// `sssom-importer.ts:173` and nothing ever writes to it. `git log -S` puts it in
// that state since `b74bb17a` (release isolation held), which removed the
// per-mapping-set subfolder that used to populate it — so the guard has never
// run in any shipped build, and every import already lands in the shared pair
// root regardless of what is there.
//
// Any test written here would pass for the wrong reason (an empty loop refuses
// nothing), so this is left as a written gap rather than a green assertion.
// Reopening it is a product decision, not a test one.
// ---------------------------------------------------------------------------

describe('P2 SSSOM endpoint link projection', () => {
	const tsv = 'subject_id\tsubject_label\tpredicate_id\tobject_id\tobject_label\tmapping_justification\tconfidence\nalpha:A\tAlpha\tskos:exactMatch\tbeta:B\tBeta\tSynthetic\t1';
	it('links both concept identities regardless of their filenames', async () => {
		const { app, written } = makeMockApp();
		const seed = (path: string, curie: string) => written.set(path,
			`---\ncurie: ${curie}\n_crosswalker:\n  import_set:\n    id: iset-abcdef\n---\n`);
		seed('One/First.md', 'alpha:A');
		seed('Two/Nested/Second.md', 'beta:B');
		const result = await importSssom(app, tsv, null, null, { runTier2Projection: false });
		expect(result.summary).toEqual([]);
		expect(result.generation?.created).toHaveLength(1);
		const edge = [...written.entries()].find(([path]) => path.startsWith('_crosswalker/mappings/'))![1];
		expect(edge).toContain('[[One/First|First]] is_equivalent_to [[Two/Nested/Second|Second]]');
		expect(edge).toContain('subject_note:');
		expect(edge).toContain('object_note:');
	});
	it('keeps the edge when one end is absent, then a chosen refresh fills it without orphans', async () => {
		const { app, written } = makeMockApp();
		written.set('One/First.md', '---\ncurie: alpha:A\n_crosswalker:\n  import_set:\n    id: iset-abcdef\n---\n');
		const first = await importSssom(app, tsv, null, null, { runTier2Projection: false });
		expect(first.generation?.created).toHaveLength(1);
		expect(first.summary.join(' ')).toMatch(/Import beta concepts/);
		const edgePath = first.generation!.created[0];
		expect(written.get(edgePath)).toContain('[[One/First|First]] is_equivalent_to `beta:B`');
		expect(written.get(edgePath)).not.toContain('object_note:');
		written.set('Two/Second.md', '---\ncurie: beta:B\n_crosswalker:\n  import_set:\n    id: iset-abcdef\n---\n');
		const fm = parseYaml(written.get(edgePath)!.match(/^---\n([\s\S]*?)\n---/)![1]) as any;
		const refreshed = await importSssom(app, tsv, null, null, {
			runTier2Projection: false, importSet: fm._crosswalker.import_set, overwriteMode: 'replace',
		});
		expect(refreshed.generation?.created).toEqual([edgePath]);
		expect(refreshed.summary).toEqual([]);
		expect(refreshed.generation?.orphans).toBeUndefined();
		expect(written.get(edgePath)).toContain('[[One/First|First]] is_equivalent_to [[Two/Second|Second]]');
	});
});

describe('mapping projection indexing barrier', () => {
	const tsv = 'subject_id\tsubject_label\tpredicate_id\tobject_id\tobject_label\tmapping_justification\tconfidence\nalpha:A\tAlpha\tskos:exactMatch\tbeta:B\tBeta\tSynthetic\t1';
	it('waits for newly written notes to index before projecting and precomputing', async () => {
		const { app } = makeMockApp();
		const cache = app.metadataCache.getFileCache.bind(app.metadataCache);
		let indexed = false;
		app.metadataCache.getFileCache = (file) => indexed ? cache(file) : null;
		const projected = jest.fn(async () => ({ success: true }));
		const closure = jest.fn(async () => 1);
		setTimeout(() => { indexed = true; }, 50);
		const result = await importSssom(app, tsv, projected, closure);
		expect(result.generation?.success).toBe(true);
		expect(projected).toHaveBeenCalledTimes(1);
		expect(closure).toHaveBeenCalledTimes(1);
		expect(indexed).toBe(true);
	});
	it('does not precompute mapping chains when projection reports a partial pass', async () => {
		const { app } = makeMockApp();
		const closure = jest.fn(async () => 1);
		const result = await importSssom(app, tsv, async () => ({ success: false, errors: ['cache lag'] }), closure);
		expect(result.generation?.success).toBe(true);
		expect(result.summary.join(' ')).toMatch(/projection was incomplete.*Refresh the query database/);
		expect(closure).not.toHaveBeenCalled();
	});
});
