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

describe('every way the evidence end of a link can be written or broken', () => {
	let db: TestDb;
	beforeEach(async () => {
		db = createTestDb();
		await applyMigrations(db as any);
		addConcept(db, AC1);
	});
	afterEach(() => db.close());

	it('leaves a link whose document exists exactly as before', async () => {
		addLink(db, 'Evidence/j.md', AC1, '[[Policies/MFA policy.pdf|MFA policy.pdf]]');
		const text = await report(db, vaultWith(['Policies/MFA policy.pdf']));
		expect(text).toContain('| Fully covered | 1 |');
		expect(text).toContain('Every evidence link in the vault counted toward the numbers above.');
	});

	it('keeps a control covered by its present document, and still lists the missing one', async () => {
		addLink(db, 'Evidence/gone.md', AC1, '[[Policies/Old MFA.pdf|Old MFA.pdf]]');
		addLink(db, 'Evidence/here.md', AC1, '[[Policies/MFA policy.pdf|MFA policy.pdf]]');
		const text = await report(db, vaultWith(['Policies/MFA policy.pdf']));
		expect(text).toContain('| Fully covered | 1 |');
		expect(text).toMatch(/\| \[\[Evidence\/gone\.md\]\] \| `evidence-missing` \|[^\n]*Policies\/Old MFA\.pdf/);
		expect(text).not.toContain('[[Evidence/here.md]] | `evidence');
	});

	it('reports a document it cannot confirm as unconfirmed: not covered, and not called missing', async () => {
		// Chosen for the totals: NOT counted. Counting would state coverage
		// nobody confirmed; calling it missing would state an absence nobody
		// confirmed. It gets its own reason and the same expected path.
		addLink(db, 'Evidence/j.md', AC1, '[[Policies/MFA policy.pdf]]');
		const text = await report(db, vaultWith(['Policies/MFA policy.pdf'], { layoutReady: false }));
		expect(text).toContain('| Fully covered | 0 |');
		expect(text).toMatch(/\| \[\[Evidence\/j\.md\]\] \| `evidence-unchecked` \|[^\n]*could not confirm[^\n]*Policies\/MFA policy\.pdf/);
		expect(text).not.toContain('evidence-missing');
	});

	it('reads a lookup that throws as unconfirmed, never as missing', async () => {
		addLink(db, 'Evidence/j.md', AC1, '[[Policies/MFA policy.pdf]]');
		const app = vaultWith([]);
		app.metadataCache.getFirstLinkpathDest = () => { throw new Error('index busy'); };
		const text = await report(db, app);
		expect(text).toContain('`evidence-unchecked`');
		expect(text).not.toContain('evidence-missing');
	});

	it.each([
		['a spreadsheet', '[[Evidence files/Access review Q3.xlsx|Access review Q3.xlsx]]', 'Evidence files/Access review Q3.xlsx'],
		['an image embed', '![[Evidence files/sub/diagram.png]]', 'Evidence files/sub/diagram.png'],
		['a note with an alias', '[[Policies/MFA policy|the MFA policy]]', 'Policies/MFA policy.md'],
		['a heading reference', '[[Policies/MFA policy#Scope|MFA scope]]', 'Policies/MFA policy.md'],
		['a block reference', '[[MFA policy#^req-3]]', 'Policies/MFA policy.md'],
		['a note named without its folder', '[[MFA policy]]', 'Policies/MFA policy.md'],
		['a Markdown link with an encoded space', '[MFA](Policies/MFA%20policy.pdf)', 'Policies/MFA policy.pdf'],
		['a bare path in a subfolder', 'Policies/2026/MFA policy.pdf', 'Policies/2026/MFA policy.pdf'],
	])('counts %s that exists', async (_label, object, present) => {
		addLink(db, 'Evidence/j.md', AC1, object);
		const text = await report(db, vaultWith([present]));
		expect(text).toContain('| Fully covered | 1 |');
	});

	it.each([
		['a heading reference', '[[Policies/MFA policy#Scope|MFA scope]]', 'Policies/MFA policy'],
		['a block reference', '[[Policies/MFA policy#^req-3]]', 'Policies/MFA policy'],
		['a spreadsheet in a subfolder', '[[Evidence files/2026/Access review.xlsx]]', 'Evidence files/2026/Access review.xlsx'],
	])('names the document, not the alias or section, when %s is missing', async (_label, object, expected) => {
		addLink(db, 'Evidence/j.md', AC1, object);
		const text = await report(db, vaultWith([]));
		expect(text).toContain('| Fully covered | 0 |');
		expect(text).toContain(`\`evidence-missing\``);
		expect(text).toContain(`Expected: \`${expected}\`.`);
	});

	it('treats a document the user renamed, so the link no longer resolves, as missing', async () => {
		addLink(db, 'Evidence/j.md', AC1, '[[Policies/MFA policy v1.pdf|MFA policy v1.pdf]]');
		const text = await report(db, vaultWith(['Policies/MFA policy v2.pdf']));
		expect(text).toContain('| Fully covered | 0 |');
		expect(text).toContain('Expected: `Policies/MFA policy v1.pdf`.');
	});

	it('sets aside a web address with its own reason, because nothing in the vault can confirm it', async () => {
		addLink(db, 'Evidence/j.md', AC1, 'https://intranet.example/policies/mfa');
		const text = await report(db, vaultWith([]));
		expect(text).toContain('| Fully covered | 0 |');
		expect(text).toMatch(/`evidence-outside-vault` \|[^\n]*web address[^\n]*https:\/\/intranet\.example\/policies\/mfa/);
	});

	it('does not list a set-aside link among the links that counted', async () => {
		// The baseline section says "these links count toward the numbers
		// above"; a link with a missing document did not.
		addLink(db, 'Evidence/j.md', AC1, '[[Policies/Gone.pdf]]');
		const text = await report(db, vaultWith([]));
		expect(text).not.toContain('`unrecorded`');
	});

	it('keeps an earlier reason when a link fails an index rule as well', async () => {
		addLink(db, 'Evidence/j.md', AC1, '[[Policies/Gone.pdf]]');
		db.exec("UPDATE junction_notes SET status = 'proposed'");
		const text = await report(db, vaultWith([]));
		expect(text).toContain('`not-approved`');
		expect(text).not.toContain('evidence-missing');
	});
});

describe('reading the evidence end of a link', () => {
	const { parseEvidenceTarget } = require('../src/tier2/evidence-documents');

	it.each([
		['[[Policies/MFA.pdf|MFA]]', { kind: 'vault', linkpath: 'Policies/MFA.pdf' }],
		['![[Diagrams/net.png]]', { kind: 'vault', linkpath: 'Diagrams/net.png' }],
		['[[MFA policy#^req-3|req 3]]', { kind: 'vault', linkpath: 'MFA policy' }],
		['[MFA](<Policies/MFA policy.pdf>)', { kind: 'vault', linkpath: 'Policies/MFA policy.pdf' }],
		['https://example.com/mfa', { kind: 'external', location: 'https://example.com/mfa' }],
		['C:\\Policies\\MFA.pdf', { kind: 'vault', linkpath: 'C:\\Policies\\MFA.pdf' }],
		['[[#Only a heading]]', { kind: 'empty' }],
		['[[]]', { kind: 'empty' }],
	])('%s', (object, expected) => {
		expect(parseEvidenceTarget(object)).toEqual(expected);
	});
});
