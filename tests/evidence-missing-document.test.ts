/**
 * evidence-missing-document.test.ts — a link to a document that is not in the
 * vault must never count as coverage (2026-12-12).
 *
 * The 2026-08-21 rollout decision defines valid evidence as a junction that
 * RESOLVES at both ends. The coverage query checked the control end by
 * identity and never looked at the evidence end, and the link editor creates a
 * link even when the document is absent. So a control could be reported as
 * fully covered by a policy that had been deleted, moved, or never existed.
 *
 * These tests run the real report command over a real index and a vault double
 * that holds only the files each case names.
 */

import { applyMigrations } from '../src/tier2/migrations';
import { CANONICAL_EVIDENCE_PREDICATE } from '../src/tier2/evidence-coverage';
import { writeEvidenceReport } from '../src/views/evidence-report-command';

const { DatabaseSync } = require('node:sqlite');
const { TFile } = require('obsidian');

interface ExecOptions {
	sql: string;
	bind?: Record<string, unknown>;
	rowMode?: 'array';
	returnValue?: 'resultRows';
}
interface TestDb { exec(input: string | ExecOptions): unknown[][] | void; close(): void }

function createTestDb(): TestDb {
	const sqlite = new DatabaseSync(':memory:');
	return {
		exec(input) {
			if (typeof input === 'string') { sqlite.exec(input); return; }
			const statement = sqlite.prepare(input.sql);
			if (input.rowMode === 'array') statement.setReturnArrays(true);
			const bind = input.bind ?? {};
			if (input.returnValue === 'resultRows') return Object.keys(bind).length ? statement.all(bind) : statement.all();
			if (Object.keys(bind).length) statement.run(bind); else statement.run();
		},
		close: () => sqlite.close(),
	};
}

const ONTOLOGY = 'nist-800-53';

function addConcept(db: TestDb, curie: string): void {
	db.exec({
		sql: `INSERT OR IGNORE INTO ontologies (id, name, base_path, recipe_id, imported_at)
		      VALUES ($id, $id, 'Frameworks', 'test', '2026-08-21')`,
		bind: { $id: ONTOLOGY },
	});
	db.exec({
		sql: `INSERT INTO concepts (ontology_id, curie, vault_path, source_hash, title, status, imported_at, modified_at)
		      VALUES ($o, $c, $p, 'h', $c, 'active', '2026-08-21', '2026-08-21')`,
		bind: { $o: ONTOLOGY, $c: curie, $p: `Frameworks/${ONTOLOGY}/${curie}.md` },
	});
}

/** An approved, full, fresh has_evidence link: it qualifies on every index rule. */
function addLink(db: TestDb, path: string, subjectCurie: string, object: string): void {
	db.exec({
		sql: `INSERT INTO junction_notes
		        (vault_path, curie, subject, subject_curie, predicate, object, object_curie,
		         coverage, status, review_date, expires_at, source_hash, modified_at)
		      VALUES ($p, $c, '[[AC-1]]', $s, $pred, $o, NULL, 'full', 'approved', NULL, NULL, 'h', '2026-08-21')`,
		bind: { $p: path, $c: `cwk:${path}`, $s: subjectCurie, $pred: CANONICAL_EVIDENCE_PREDICATE, $o: object },
	});
}

function file(path: string) {
	const f = Object.create(TFile.prototype);
	f.path = path;
	const name = path.split('/').pop() ?? path;
	const dot = name.lastIndexOf('.');
	f.basename = dot > 0 ? name.slice(0, dot) : name;
	f.extension = dot > 0 ? name.slice(dot + 1) : '';
	return f;
}

/**
 * A vault double holding exactly `present`. Link resolution follows Obsidian:
 * an exact path, then the path with `.md`, then a unique file name anywhere.
 */
function vaultWith(present: string[], options: { layoutReady?: boolean } = {}) {
	const files = new Map<string, string>(present.map((p) => [p, '']));
	const folders = new Set<string>();
	const lookup = (path: string) => (folders.has(path) ? { path } : files.has(path) ? file(path) : null);
	return {
		files,
		vault: {
			getAbstractFileByPath: lookup,
			createFolder: async (path: string) => { folders.add(path); },
			create: async (path: string, data: string) => { files.set(path, data); },
			modify: async (f: { path: string }, data: string) => { files.set(f.path, data); },
			read: async (f: { path: string }) => files.get(f.path) ?? '',
			cachedRead: async (f: { path: string }) => files.get(f.path) ?? '',
		},
		metadataCache: {
			getFirstLinkpathDest: (linkpath: string) => {
				for (const candidate of [linkpath, `${linkpath}.md`]) {
					if (files.has(candidate)) return file(candidate);
				}
				const name = linkpath.split('/').pop();
				const byName = [...files.keys()].filter((p) => {
					const base = p.split('/').pop();
					return base === name || base === `${name}.md`;
				});
				return byName.length > 0 ? file(byName[0]) : null;
			},
		},
		workspace: {
			layoutReady: options.layoutReady ?? true,
			getLeaf: () => ({ openFile: async () => undefined }),
		},
	};
}

async function report(db: TestDb, app: ReturnType<typeof vaultWith>): Promise<string> {
	const path = await writeEvidenceReport({
		app: app as any,
		openTier2: async () => ({ db }),
		reportFolder: 'Reports',
		now: () => new Date('2026-12-12T12:00:00.000Z'),
	}, ONTOLOGY);
	return app.files.get(path) ?? '';
}

const AC1 = `${ONTOLOGY}:AC-1`;

describe('a link whose evidence document is not in the vault', () => {
	let db: TestDb;
	beforeEach(async () => {
		db = createTestDb();
		await applyMigrations(db as any);
		addConcept(db, AC1);
	});
	afterEach(() => db.close());

	it('does not count the control as covered, and lists the link with the path it expected', async () => {
		addLink(db, 'Evidence/AC-1--MFA.md', AC1, '[[Policies/MFA policy.pdf|MFA policy.pdf]]');
		const text = await report(db, vaultWith([]));

		expect(text).toContain('| Fully covered | 0 |');
		expect(text).toContain('| No valid evidence | 1 |');
		expect(text).toMatch(/\| \[\[Evidence\/AC-1--MFA\.md\]\] \| `evidence-missing` \|[^\n]*Policies\/MFA policy\.pdf/);
	});
});
