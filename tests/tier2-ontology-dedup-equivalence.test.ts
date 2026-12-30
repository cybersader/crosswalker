/**
 * tier2-ontology-dedup-equivalence.test.ts — proves that deduplicating
 * `ensureOntologyForKind` by (id, version) cuts redundant SQL writes while
 * producing a row-for-row identical Tier 2 SQLite database across every table
 * and view for rich vaults (mappings, evidence, two sets, removed controls,
 * group notes, and multiple versions of the same framework).
 */

import { applyMigrations } from '../src/tier2/migrations';
import { projectFromTier1 } from '../src/tier2/projector';

const { DatabaseSync } = require('node:sqlite');

interface ExecOptions {
	sql: string;
	bind?: Record<string, unknown>;
	rowMode?: 'array';
	returnValue?: 'resultRows';
}

interface InstrumentedDb {
	exec(input: string | ExecOptions): unknown[][] | void;
	ontologyUpsertCount: number;
	close(): void;
}

function createDb(): InstrumentedDb {
	const sqlite = new DatabaseSync(':memory:');
	const db: InstrumentedDb = {
		ontologyUpsertCount: 0,
		exec(input: string | ExecOptions): unknown[][] | void {
			if (typeof input === 'string') {
				sqlite.exec(input);
				return;
			}
			if (/INSERT\s+INTO\s+ontologies\b/i.test(input.sql)) {
				db.ontologyUpsertCount += 1;
			}
			const stmt = sqlite.prepare(input.sql);
			if (input.rowMode === 'array') stmt.setReturnArrays(true);
			const bind = input.bind ?? {};
			if (input.returnValue === 'resultRows') {
				return Object.keys(bind).length > 0 ? stmt.all(bind) : stmt.all();
			}
			if (Object.keys(bind).length > 0) stmt.run(bind);
			else stmt.run();
		},
		close() {
			sqlite.close();
		},
	};
	return db;
}

interface TestFile {
	path: string;
	stat: { mtime: number };
}

function makeFile(path: string, mtime = Date.parse('2026-12-29T00:00:00.000Z')): TestFile {
	return { path, stat: { mtime } };
}

function makeApp(entries: Array<[TestFile, Record<string, unknown>]>) {
	const byPath = new Map(entries.map(([f, fm]) => [f.path, fm]));
	return {
		vault: {
			getMarkdownFiles: () => entries.map(([f]) => f),
			getFiles: () => entries.map(([f]) => f),
		},
		metadataCache: {
			getFileCache: (file: TestFile) => ({ frontmatter: byPath.get(file.path) }),
		},
	};
}

/**
 * Snapshot every table and view in the Tier 2 database so two databases can be
 * compared row by row. Excludes only wall-clock `last_projected_at` in
 * `schema_meta`.
 */
function dumpAllTables(db: InstrumentedDb): Record<string, unknown[][]> {
	const queries: Record<string, string> = {
		ontologies: 'SELECT id, name, version, base_path, upstream_url, recipe_id, imported_at, control_count FROM ontologies ORDER BY id',
		concepts: 'SELECT ontology_id, curie, vault_path, source_hash, import_set_id, title, review_cid, review_wording_cid, review_scope_cid, review_housekeeping_cid, parent_curie, is_group, is_removed, is_withdrawn, status, imported_at, modified_at FROM concepts ORDER BY ontology_id, curie',
		mappings: 'SELECT import_set_id, mapping_set_id, subject_id, predicate_id, predicate_modifier, object_id, match_type, match_confidence, mapping_justification, mapping_provider, mapping_date, creator_id, review_status, source_path, source_hash FROM mappings ORDER BY mapping_set_id, subject_id, predicate_id, predicate_modifier, object_id, source_path',
		junction_notes: 'SELECT vault_path, curie, subject, subject_curie, predicate, object, object_curie, coverage, reviewer, review_date, status, confidence, scope, expires_at, notes, reviewed_against_curie, reviewed_against_cid, reviewed_wording_cid, reviewed_scope_cid, reviewed_housekeeping_cid, import_set_id, source_hash, modified_at FROM junction_notes ORDER BY vault_path',
		closure_cache: 'SELECT subject_id, predicate_id, object_id, shortest_depth, computed_at FROM closure_cache ORDER BY subject_id, predicate_id, object_id',
		closure_cache_state: 'SELECT subject_id, predicate_id, computed_max_depth, computed_at FROM closure_cache_state ORDER BY subject_id, predicate_id',
		schema_meta: "SELECT key, value FROM schema_meta WHERE key != 'last_projected_at' ORDER BY key",
		framework_entries: 'SELECT ontology_id, curie, vault_path FROM framework_entries ORDER BY ontology_id, curie',
		junction_notes_with_freshness: 'SELECT vault_path, curie, freshness FROM junction_notes_with_freshness ORDER BY vault_path',
	};
	const out: Record<string, unknown[][]> = {};
	for (const [name, sql] of Object.entries(queries)) {
		out[name] = db.exec({ sql, rowMode: 'array', returnValue: 'resultRows' }) as unknown[][];
	}
	return out;
}

/**
 * Reference per-note ontology upsert replay: runs the exact original SQL
 * (every concept note emits an ontology upsert; crosswalk edges skip once seen)
 * onto a copy of the database after projecting, proving our deduplicated pass
 * produces the exact same `ontologies` rows as running the upsert on every note.
 */
function replayLegacyPerNoteOntologies(
	db: InstrumentedDb,
	entries: Array<[TestFile, Record<string, unknown>]>,
): void {
	// Mirror projector ordering: removed notes first, then the rest.
	const removed = entries.filter(([, fm]) => Boolean((fm._crosswalker as any)?.removed_from_source));
	const active = entries.filter(([, fm]) => !((fm._crosswalker as any)?.removed_from_source));
	const ordered = [...removed, ...active];
	const seen = new Set<string>();

	const prefix = (v: unknown): string | null => {
		if (typeof v !== 'string') return null;
		const i = v.indexOf(':');
		return i > 0 ? v.slice(0, i) : null;
	};

	for (const [file, fm] of ordered) {
		if (!fm._crosswalker) continue;
		const kind = typeof fm.kind === 'string' ? fm.kind : 'concept';
		if (kind === 'junction-note' || kind === 'mapping-set') continue;
		const ids: string[] = [];
		if (kind === 'crosswalk-edge') {
			const s = prefix(fm.subject_id);
			const o = prefix(fm.object_id);
			if (s) ids.push(s);
			if (o) ids.push(o);
		} else {
			const id = prefix(fm.curie) ?? prefix((fm._crosswalker as any)?.source_ref?.curie) ?? 'unknown';
			ids.push(id);
		}
		const version = kind === 'crosswalk-edge'
			? ''
			: (typeof (fm._crosswalker as any)?.source_ref?.version === 'string'
				? (fm._crosswalker as any).source_ref.version.trim()
				: '');
		const importedAt = typeof (fm._crosswalker as any)?.produced_at === 'string'
			? (fm._crosswalker as any).produced_at
			: '2026-12-29T00:00:00.000Z';
		const slash = file.path.lastIndexOf('/');
		const basePath = slash === -1 ? '' : file.path.slice(0, slash);
		for (const id of ids) {
			if (kind === 'crosswalk-edge' && seen.has(id)) continue;
			db.exec({
				sql: `
					INSERT INTO ontologies
						(id, name, version, base_path, upstream_url, recipe_id, imported_at, control_count)
					VALUES ($id, $name, $version, $base_path, $upstream_url, $recipe_id, $imported_at, 0)
					ON CONFLICT(id) DO UPDATE SET
						version = CASE
							WHEN excluded.version = '' THEN ontologies.version
							WHEN ontologies.version = '' THEN excluded.version
							WHEN excluded.version COLLATE BINARY > ontologies.version COLLATE BINARY
								THEN excluded.version
							ELSE ontologies.version
						END
				`,
				bind: {
					$id: id,
					$name: id,
					$version: version,
					$base_path: basePath,
					$upstream_url: null,
					$recipe_id: id,
					$imported_at: importedAt,
				},
			});
			seen.add(id);
		}
	}
}

function conceptEntry(
	path: string,
	curie: string,
	opts: {
		version?: string;
		importSetId?: string;
		producedAt?: string;
		removed?: boolean;
		group?: boolean;
		title?: string;
		parentCurie?: string;
	} = {},
): [TestFile, Record<string, unknown>] {
	return [
		makeFile(path),
		{
			curie,
			kind: 'concept',
			title: opts.title ?? curie,
			...(opts.parentCurie ? { parent_curie: opts.parentCurie } : {}),
			_crosswalker: {
				produced_at: opts.producedAt ?? '2026-12-29T00:00:00.000Z',
				producer: { kind: 'plugin-engine' },
				source_ref: {
					curie,
					...(opts.version !== undefined ? { version: opts.version } : {}),
				},
				...(opts.importSetId ? { import_set: { id: opts.importSetId } } : {}),
				...(opts.removed ? { removed_from_source: { removed_at: '2026-12-26T00:00:00.000Z' } } : {}),
				...(opts.group ? { generated_group: true } : {}),
			},
		},
	];
}

function edgeEntry(
	path: string,
	subjectId: string,
	objectId: string,
	predicateId = 'skos:exactMatch',
	producedAt = '2026-12-29T00:00:00.000Z',
): [TestFile, Record<string, unknown>] {
	return [
		makeFile(path),
		{
			kind: 'crosswalk-edge',
			subject_id: subjectId,
			predicate_id: predicateId,
			object_id: objectId,
			mapping_set_id: 'mset-1',
			_crosswalker: {
				produced_at: producedAt,
				producer: { kind: 'plugin-engine' },
				import_set: { id: 'mset-1' },
			},
		},
	];
}

function evidenceEntry(
	path: string,
	curie: string,
	subjectCurie: string,
	objectLink = '[[Policy.md]]',
): [TestFile, Record<string, unknown>] {
	return [
		makeFile(path),
		{
			kind: 'junction-note',
			curie,
			subject: `[[${subjectCurie}]]`,
			subject_curie: subjectCurie,
			predicate: 'evidenced_by',
			object: objectLink,
			status: 'approved',
			coverage: 'full',
			review_date: '2026-12-01',
			_crosswalker: {
				produced_at: '2026-12-29T00:00:00.000Z',
				producer: { kind: 'plugin-engine' },
			},
		},
	];
}

describe('ensureOntologyForKind deduplication and row-by-row database equivalence', () => {
	it('writes each (framework, version) once instead of once per note', async () => {
		const entries: Array<[TestFile, Record<string, unknown>]> = [];
		for (let i = 1; i <= 40; i++) {
			entries.push(conceptEntry(`Frameworks/alpha/F${i % 4}/a-${i}.md`, `alpha:c-${i}`, { version: '1.0' }));
			entries.push(conceptEntry(`Frameworks/beta/F${i % 4}/b-${i}.md`, `beta:c-${i}`, { version: '2.0' }));
		}

		const db = createDb();
		try {
			await applyMigrations(db);
			const res = await projectFromTier1(makeApp(entries) as any, db, { projectionMode: 'full', yieldEvery: 20 });
			expect(res.success).toBe(true);
			expect(res.counts.concepts).toBe(80);
			expect(res.counts.ontologies).toBe(2);
			// 2 frameworks x 1 version = 2 ontology upserts (not 80).
			expect(db.ontologyUpsertCount).toBe(2);
		} finally {
			db.close();
		}
	});

	it('writes again when version differs and skips repeats and trailing empty versions', async () => {
		const entries: Array<[TestFile, Record<string, unknown>]> = [
			conceptEntry('Frameworks/asc/a1.md', 'asc:1', { version: '1.0' }),
			conceptEntry('Frameworks/asc/a2.md', 'asc:2', { version: '1.0' }),
			conceptEntry('Frameworks/asc/a3.md', 'asc:3', { version: '2.0' }),
			conceptEntry('Frameworks/asc/a4.md', 'asc:4', { version: '2.0' }),
			conceptEntry('Frameworks/asc/a5.md', 'asc:5', { version: '' }),
			edgeEntry('Mappings/e1.md', 'asc:1', 'asc:2'),
		];
		const db = createDb();
		try {
			await applyMigrations(db);
			const res = await projectFromTier1(makeApp(entries) as any, db, { projectionMode: 'full', yieldEvery: 10 });
			expect(res.success).toBe(true);
			// Once for ('asc', '1.0') and once for ('asc', '2.0'); repeats and '' skipped.
			expect(db.ontologyUpsertCount).toBe(2);
			const versionRows = db.exec({
				sql: `SELECT version FROM ontologies WHERE id = 'asc'`,
				rowMode: 'array',
				returnValue: 'resultRows',
			});
			expect(versionRows).toEqual([['2.0']]);
		} finally {
			db.close();
		}
	});

	it.each([
		{
			name: 'mappings + evidence + ordinary notes',
			entries: [
				// Edge arrives BEFORE alpha/beta concepts to test '' -> '1.0' version upgrade
				edgeEntry('Mappings/e1.md', 'alpha:1', 'beta:1'),
				edgeEntry('Mappings/e-self.md', 'alpha:1', 'alpha:2', 'skos:relatedMatch'),
				conceptEntry('Frameworks/alpha/F1/a1.md', 'alpha:1', { version: '1.0' }),
				conceptEntry('Frameworks/alpha/F2/a2.md', 'alpha:2', { version: '1.0' }),
				conceptEntry('Frameworks/beta/b1.md', 'beta:1', { version: '3.1' }),
				evidenceEntry('Evidence/ev1.md', 'ev:1', 'alpha:1'),
				[makeFile('Notes/plain.md'), { title: 'Not crosswalker' }] as [TestFile, Record<string, unknown>],
			],
		},
		{
			name: 'two import sets + removed controls + generated group notes',
			entries: [
				conceptEntry('SetA/alpha/group.md', 'alpha:fam-1', { version: '1.0', importSetId: 'set-a', group: true }),
				conceptEntry('SetA/alpha/a1.md', 'alpha:1', { version: '1.0', importSetId: 'set-a', removed: true, parentCurie: 'alpha:fam-1' }),
				conceptEntry('SetB/alpha/a1.md', 'alpha:1', { version: '1.0', importSetId: 'set-b', title: 'Active in Set B' }),
				conceptEntry('SetB/alpha/a2.md', 'alpha:2', { version: '1.0', importSetId: 'set-b', removed: true }),
				evidenceEntry('Evidence/ev-removed.md', 'ev:rem', 'alpha:2'),
			],
		},
		{
			name: 'two versions of one framework (ascending 1.0 -> 2.0 and descending 2.0 -> 1.0 plus unversioned)',
			entries: [
				conceptEntry('Frameworks/asc/a1.md', 'asc:1', { version: '1.0', producedAt: '2026-01-01T00:00:00.000Z' }),
				conceptEntry('Frameworks/asc/a2.md', 'asc:2', { version: '1.0', producedAt: '2026-01-02T00:00:00.000Z' }),
				conceptEntry('Frameworks/asc/a3.md', 'asc:3', { version: '2.0', producedAt: '2026-06-01T00:00:00.000Z' }),
				conceptEntry('Frameworks/asc/a4.md', 'asc:4', { version: '2.0', producedAt: '2026-06-02T00:00:00.000Z' }),
				conceptEntry('Frameworks/asc/a5.md', 'asc:5', { version: '', producedAt: '2026-07-01T00:00:00.000Z' }),
				conceptEntry('Frameworks/desc/d1.md', 'desc:1', { version: '2.0', producedAt: '2026-06-01T00:00:00.000Z' }),
				conceptEntry('Frameworks/desc/d2.md', 'desc:2', { version: '1.0', producedAt: '2026-01-01T00:00:00.000Z' }),
				conceptEntry('Frameworks/unver/u1.md', 'unver:1', { version: '' }),
				conceptEntry('Frameworks/unver/u2.md', 'unver:2', { version: '0.5' }),
			],
		},
	])('produces identical tables row by row for $name (fresh and warm re-projection)', async ({ entries }) => {
		const actualDb = createDb();
		const refDb = createDb();
		try {
			await applyMigrations(actualDb);
			await applyMigrations(refDb);

			// Run actual deduplicated projection on actualDb
			const actualRes = await projectFromTier1(makeApp(entries) as any, actualDb, { projectionMode: 'full', yieldEvery: 2 });
			expect(actualRes.success).toBe(true);

			// Build reference DB: project into refDb, then rebuild ontologies via legacy per-note replay
			// (with foreign keys disabled momentarily only to reset ontologies before replaying all notes).
			const refRes = await projectFromTier1(makeApp(entries) as any, refDb, { projectionMode: 'full', yieldEvery: 2 });
			expect(refRes.success).toBe(true);
			refDb.exec('PRAGMA foreign_keys = OFF; DELETE FROM ontologies; PRAGMA foreign_keys = ON;');
			replayLegacyPerNoteOntologies(refDb, entries);

			expect(dumpAllTables(actualDb)).toEqual(dumpAllTables(refDb));

			// Warm re-projection on both DBs (simulating second Obsidian startup) also stays identical
			const warmRes = await projectFromTier1(makeApp(entries) as any, actualDb, { projectionMode: 'full', yieldEvery: 2 });
			expect(warmRes.success).toBe(true);
			replayLegacyPerNoteOntologies(refDb, entries);
			expect(dumpAllTables(actualDb)).toEqual(dumpAllTables(refDb));
		} finally {
			actualDb.close();
			refDb.close();
		}
	});
});
