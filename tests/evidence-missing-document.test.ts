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
	// Every indexed link note exists on disk with the value the index holds,
	// unless a test wrote its own. The report re-reads a would-be missing link
	// from its note before believing the index.
	const indexed = db.exec({ sql: 'SELECT vault_path, object FROM junction_notes', rowMode: 'array', returnValue: 'resultRows' }) as unknown[][];
	for (const [path, object] of indexed) {
		if (!app.files.has(String(path))) {
			app.files.set(String(path), `---\nkind: junction-note\nobject: ${JSON.stringify(String(object))}\n---\n`);
		}
	}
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
		expect(text).toContain('Every link that names a control in this framework counted toward the numbers above.');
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
		// One link that can be confirmed, so the report is written at all: a
		// report where NOTHING could be confirmed is refused (round 1, below).
		addLink(db, 'Evidence/j.md', AC1, '[[Policies/MFA policy.pdf]]');
		addConcept(db, `${ONTOLOGY}:AC-2`);
		addLink(db, 'Evidence/ok.md', `${ONTOLOGY}:AC-2`, '[[Policies/Other.pdf]]');
		const app = vaultWith(['Policies/MFA policy.pdf', 'Policies/Other.pdf']);
		const resolve = app.metadataCache.getFirstLinkpathDest;
		app.metadataCache.getFirstLinkpathDest = (linkpath: string) => (linkpath === 'Policies/MFA policy.pdf' ? undefined as any : resolve(linkpath));
		app.vault.getAbstractFileByPath = ((orig) => (path: string) => (path.startsWith('Policies/MFA') ? (() => { throw new Error('loading'); })() : orig(path)))(app.vault.getAbstractFileByPath);
		const text = await report(db, app);
		expect(text).toContain('| Fully covered | 1 |');
		expect(text).toMatch(/\| \[\[Evidence\/j\.md\]\] \| `evidence-unchecked` \|[^\n]*could not confirm[^\n]*Policies\/MFA policy\.pdf/);
		expect(text).not.toContain('evidence-missing');
	});

	it('reads a lookup that throws as unconfirmed, never as missing', async () => {
		addLink(db, 'Evidence/j.md', AC1, '[[Policies/MFA policy.pdf]]');
		addConcept(db, `${ONTOLOGY}:AC-2`);
		addLink(db, 'Evidence/ok.md', `${ONTOLOGY}:AC-2`, '[[Policies/Other.pdf]]');
		const app = vaultWith(['Policies/Other.pdf']);
		const resolve = app.metadataCache.getFirstLinkpathDest;
		app.metadataCache.getFirstLinkpathDest = (linkpath: string) => {
			if (linkpath === 'Policies/MFA policy.pdf') throw new Error('index busy');
			return resolve(linkpath);
		};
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

	it('preserves the entire report for a vault with no web evidence', async () => {
		addLink(db, 'Evidence/here.md', AC1, '[[Policies/MFA.pdf]]');
		addConcept(db, `${ONTOLOGY}:AC-2`);
		addLink(db, 'Evidence/gone.md', `${ONTOLOGY}:AC-2`, '[[Policies/Gone.pdf]]');
		const text = await report(db, vaultWith(['Policies/MFA.pdf']));
		expect(text).toMatchSnapshot();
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

describe('controls covered only by web links', () => {
	let db: TestDb;
	const heading = '## Controls covered only by web links';
	const explanation = 'Crosswalker cannot check whether a web page still exists or has changed.';
	const url = 'https://intranet.example/policies/mfa';
	const backup = 'http://intranet.example/policies/backup';
	const control = (id: string) => `[[Frameworks/${ONTOLOGY}/${id}.md\\|${id}]]`;
	beforeEach(async () => {
		db = createTestDb();
		await applyMigrations(db as any);
		addConcept(db, AC1);
	});
	afterEach(() => db.close());

	it('shows the site and evidence note, never the full address or private details anywhere in the report', async () => {
		const example = new URL('https://intranet.example:8443/private-path?token=test-only-value#private-section');
		example.username = 'sample-login';
		example.password = 'sample-pass';
		const address = example.href;
		addLink(db, 'Evidence/web.md', AC1, address);
		const text = await report(db, vaultWith([]));
		expect(text).toContain('| Fully covered | 1 | 100% | 0 |\n| Partially covered | 0 | 0% | 0 |\n| No valid evidence | 0 | 0% | 1 |');
		expect(text).toContain(`\n\n1 control with coverage relies only on web links. ${explanation}\n`);
		expect(text).toContain(heading);
		expect(text).toContain('| Control | Evidence links | Site |');
		expect(text).toContain(`| ${control(AC1)} | [[Evidence/web.md]] | \`intranet.example\` |`);
		for (const detail of [address, 'https://', 'sample-login', 'sample-pass', ':8443', 'private-path', 'token=', 'test-only-value', 'private-section']) {
			expect(text).not.toContain(detail);
		}
		expect(text).toContain('Open an evidence link note to see the full address.');
		expect(text).toContain('save a copy in the vault and link to that copy');
		expect(text).toContain('Every link that names a control in this framework counted toward the numbers above.');
		expect(text).not.toContain('Some evidence could not be checked');
	});

	it.each(['full', 'partial'])('omits both additions when a %s vault link also counts alongside a full web link', async (coverage) => {
		addLink(db, 'Evidence/web.md', AC1, url);
		addLink(db, 'Evidence/local.md', AC1, '[[MFA.pdf]]');
		db.exec({ sql: "UPDATE junction_notes SET coverage = $coverage WHERE vault_path = 'Evidence/local.md'", bind: { $coverage: coverage } });
		const text = await report(db, vaultWith(['MFA.pdf']));
		expect(text).toContain('| Fully covered | 1 | 100% |');
		expect(text).not.toContain(explanation);
		expect(text).not.toContain(heading);
	});

	it('does not mistake a remaining vault link for a web link that expired during document checks', async () => {
		addLink(db, 'Evidence/web.md', AC1, url);
		addLink(db, 'Evidence/local.md', AC1, '[[MFA.pdf]]');
		const app = vaultWith(['MFA.pdf']);
		const resolve = app.metadataCache.getFirstLinkpathDest;
		app.metadataCache.getFirstLinkpathDest = (path) => {
			// Simulate crossing the expiry time between the two freshness queries.
			db.exec("UPDATE junction_notes SET expires_at = '2000-01-01' WHERE vault_path = 'Evidence/web.md'");
			return resolve(path);
		};
		const text = await report(db, app);
		expect(text).toContain('| Fully covered | 1 | 100% |');
		expect(text).toContain('`expired`');
		expect(text).not.toContain(heading);
	});

	it('keeps the web coverage and the missing document in their respective sections', async () => {
		addLink(db, 'Evidence/web.md', AC1, url);
		addLink(db, 'Evidence/gone.md', AC1, '[[Gone.pdf]]');
		const text = await report(db, vaultWith([]));
		expect(text).toContain('| Fully covered | 1 | 100% |');
		expect(text).toContain('1 control with coverage relies only on web links.');
		expect(text.split(heading)[1]).toContain(`| ${control(AC1)} | [[Evidence/web.md]] | \`intranet.example\` |`);
		expect(text.split('## Links that did not count')[1]).toMatch(/\[\[Evidence\/gone.md\]\] \| `evidence-missing` .*Expected: `Gone.pdf`/);
	});

	it('does not label a control whose web links were never approved or have expired', async () => {
		addLink(db, 'Evidence/proposed.md', AC1, url);
		addLink(db, 'Evidence/expired.md', AC1, backup);
		db.exec("UPDATE junction_notes SET status = 'proposed' WHERE vault_path = 'Evidence/proposed.md'");
		db.exec("UPDATE junction_notes SET expires_at = '2000-01-01' WHERE vault_path = 'Evidence/expired.md'");
		const text = await report(db, vaultWith([]));
		expect(text).toContain('| No valid evidence | 1 | 100% |');
		expect(text).toContain('`not-approved`');
		expect(text).toContain('`expired`');
		expect(text).not.toContain(explanation);
		expect(text).not.toContain(heading);
	});

	it('lists every counting note but each site only once per control across full and partial coverage', async () => {
		const [partial, mixed, gap] = ['AC-2', 'AC-3', 'AC-4'].map(id => `${ONTOLOGY}:${id}`);
		for (const id of [partial, mixed, gap]) addConcept(db, id);
		addLink(db, 'Evidence/a.md', AC1, url);
		addLink(db, 'Evidence/b.md', AC1, `[Backup](${backup})`);
		addLink(db, 'Evidence/c.md', AC1, 'https://archive.example/records');
		addLink(db, 'Evidence/old.md', AC1, 'https://intranet.example/expired');
		db.exec("UPDATE junction_notes SET expires_at = '2000-01-01' WHERE vault_path = 'Evidence/old.md'");
		addLink(db, 'Evidence/partial.md', partial, backup);
		addLink(db, 'Evidence/mixed.md', mixed, url);
		db.exec("UPDATE junction_notes SET coverage = 'partial' WHERE vault_path IN ('Evidence/b.md', 'Evidence/partial.md', 'Evidence/mixed.md')");
		addLink(db, 'Evidence/vault.md', mixed, '[[MFA.pdf]]');
		const text = await report(db, vaultWith(['MFA.pdf']));
		expect(text).toContain('| Fully covered | 2 | 50% | 0 |\n| Partially covered | 1 | 25% | 0 |\n| No valid evidence | 1 | 25% | 4 |\n| **Total** | **4** | |');
		expect(text).toContain(`| ${control(partial)} | 1 |`);
		expect(text).toContain(`| ${control(gap)} | 0 |`);
		expect(text).toContain(`2 controls with coverage rely only on web links. ${explanation}`);
		const section = text.split(heading)[1].split('\n## ')[0];
		expect(section.split('\n').filter(line => line.startsWith('| [['))).toEqual([
			`| ${control(AC1)} | [[Evidence/a.md]]; [[Evidence/b.md]]; [[Evidence/c.md]] | \`intranet.example\`; \`archive.example\` |`,
			`| ${control(partial)} | [[Evidence/partial.md]] | \`intranet.example\` |`,
		]);
	});

	it('uses the final address read from disk when the index still names a missing file', async () => {
		addLink(db, 'Evidence/j.md', AC1, '[[Old.pdf]]');
		const app = vaultWith([]);
		app.files.set('Evidence/j.md', `---\nkind: junction-note\nobject: "${url}"\n---\n`);
		const text = await report(db, app);
		expect(text).toContain('| Fully covered | 1 | 100% |');
		expect(text).toContain(`| ${control(AC1)} | [[Evidence/j.md]] | \`intranet.example\` |`);
		expect(text).not.toContain(url);
		expect(text).not.toContain('evidence-missing');
	});

	it('preserves a clean two-framework report with web-only coverage and outside counts, not paths', async () => {
		addConcept(db, 'other:AC-1');
		db.exec("INSERT INTO ontologies (id, name, base_path, recipe_id, imported_at) VALUES ('other', 'Other', 'Other', 'test', '2026-08-21')");
		db.exec("UPDATE concepts SET ontology_id = 'other' WHERE curie = 'other:AC-1'");
		addLink(db, 'Evidence/web.md', AC1, url);
		addLink(db, 'Evidence/outside-1.md', 'other:AC-1', url);
		addLink(db, 'Evidence/outside-2.md', 'other:AC-1', url);
		db.exec(`UPDATE concepts SET review_cid = 'current';
			UPDATE junction_notes SET reviewed_against_curie = subject_curie, reviewed_against_cid = 'current';
			INSERT OR REPLACE INTO schema_meta(key, value) VALUES ('last_projection_mode', 'full'),
			('last_projection_success', 'true'), ('last_projected_at', '2026-12-12T11:59:59.000Z')`);
		const text = await report(db, vaultWith([]));
		expect(text).toContain('2 links count toward other');
		expect(text).not.toContain('outside-1.md');
		expect(text).toContain('Every link that names a control in this framework counted toward the numbers above.');
		expect(text).toContain(heading);
		expect(text).toMatchSnapshot();
	});

	it('does not include web coverage from another framework in the summary or list', async () => {
		addConcept(db, 'other:AC-1');
		db.exec("INSERT INTO ontologies (id, name, base_path, recipe_id, imported_at) VALUES ('other', 'Other', 'Other', 'test', '2026-08-21')");
		db.exec("UPDATE concepts SET ontology_id = 'other' WHERE curie = 'other:AC-1'");
		addLink(db, 'Evidence/other.md', 'other:AC-1', url);
		const text = await report(db, vaultWith([]));
		expect(text).toContain('| No valid evidence | 1 | 100% |');
		expect(text).not.toContain(explanation);
		expect(text).not.toContain(heading);
	});

	it.each(['HTTPS://INTRANET.example/mfa', `[Policy](<${url}>)`])('lists partial web evidence written as %s', async (object) => {
		addLink(db, 'Evidence/web.md', AC1, object);
		db.exec("UPDATE junction_notes SET coverage = 'partial'");
		const text = await report(db, vaultWith([]));
		expect(text).toContain('| Partially covered | 1 | 100% |');
		expect(text).toContain(`1 control with coverage relies only on web links. ${explanation}`);
		expect(text).toContain(`| ${control(AC1)} | [[Evidence/web.md]] | \`intranet.example\` |`);
	});

	it('keeps a malformed address counted, with a neutral label and no leaked address', async () => {
		addLink(db, 'Evidence/web.md', AC1, 'https://[invalid-host/private-data');
		const text = await report(db, vaultWith([]));
		expect(text).toContain('| Fully covered | 1 | 100% |');
		expect(text).toContain(`| ${control(AC1)} | [[Evidence/web.md]] | web address |`);
		expect(text).not.toContain('invalid-host');
		expect(text).not.toContain('private-data');
	});

	it('lists web coverage alongside an unapproved link to a present vault file', async () => {
		addLink(db, 'Evidence/web.md', AC1, url);
		addLink(db, 'Evidence/proposed.md', AC1, '[[MFA.pdf]]');
		db.exec("UPDATE junction_notes SET status = 'proposed' WHERE vault_path = 'Evidence/proposed.md'");
		const text = await report(db, vaultWith(['MFA.pdf']));
		expect(text).toContain('| Fully covered | 1 | 100% |');
		expect(text).toContain(`| ${control(AC1)} | [[Evidence/web.md]] | \`intranet.example\` |`);
		expect(text).toContain('`not-approved`');
	});

	it('lists web coverage when other vault links expired or the control changed since approval', async () => {
		addLink(db, 'Evidence/web.md', AC1, url);
		addLink(db, 'Evidence/expired.md', AC1, '[[Old.pdf]]');
		addLink(db, 'Evidence/changed.md', AC1, '[[MFA.pdf]]');
		db.exec("UPDATE concepts SET review_cid = 'current'");
		db.exec("UPDATE junction_notes SET expires_at = '2000-01-01' WHERE vault_path = 'Evidence/expired.md'");
		db.exec("UPDATE junction_notes SET reviewed_against_curie = subject_curie, reviewed_against_cid = 'old' WHERE vault_path = 'Evidence/changed.md'");
		const text = await report(db, vaultWith(['Old.pdf', 'MFA.pdf']));
		expect(text).toContain('| Fully covered | 1 | 100% |');
		expect(text).toContain(`| ${control(AC1)} | [[Evidence/web.md]] | \`intranet.example\` |`);
		expect(text).toContain('`expired`');
		expect(text).toContain('`subject-changed`');
	});

	it.each(['urn:example:policy', 'obsidian://open?vault=example', 'file://archive/policy', 'mailto:review'])('counts %s without calling it a web page', async (object) => {
		addLink(db, 'Evidence/reference.md', AC1, object);
		const text = await report(db, vaultWith([]));
		expect(text).toContain('| Fully covered | 1 | 100% |');
		expect(text).not.toContain(explanation);
		expect(text).not.toContain(heading);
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

// ---------------------------------------------------------------------------
// Review round 1 (2026-12-12). Each block pins one confirmed finding.
// ---------------------------------------------------------------------------

describe('round 1: an alias outside double brackets', () => {
	let db: TestDb;
	beforeEach(async () => { db = createTestDb(); await applyMigrations(db as any); addConcept(db, AC1); });
	afterEach(() => db.close());

	it.each([
		['a bare path with an alias', 'Evidence files/X.pdf|X'],
		// Unquoted `object: [[Evidence files/X.pdf|X]]` is a nested YAML list, and
		// the index stores it as the plain string below.
		['an unquoted wikilink as the index stores it', String([['Evidence files/X.pdf|X']])],
	])('counts %s whose document exists', async (_label, object) => {
		addLink(db, 'Evidence/j.md', AC1, object);
		const text = await report(db, vaultWith(['Evidence files/X.pdf']));
		expect(text).toContain('| Fully covered | 1 |');
	});
});

describe('round 1: a report built while nothing could be confirmed', () => {
	let db: TestDb;
	beforeEach(async () => { db = createTestDb(); await applyMigrations(db as any); addConcept(db, AC1); addConcept(db, `${ONTOLOGY}:AC-2`); });
	afterEach(() => db.close());

	it('opens with a warning that the totals may be understated when some links could not be checked', async () => {
		addLink(db, 'Evidence/a.md', AC1, '[[Policies/A.pdf]]');
		addLink(db, 'Evidence/b.md', `${ONTOLOGY}:AC-2`, '[[Policies/B.pdf]]');
		const app = vaultWith(['Policies/A.pdf', 'Policies/B.pdf']);
		const resolve = app.metadataCache.getFirstLinkpathDest;
		app.metadataCache.getFirstLinkpathDest = (linkpath: string) => {
			if (linkpath === 'Policies/B.pdf') throw new Error('busy');
			return resolve(linkpath);
		};
		const text = await report(db, app);
		const warning = text.indexOf('[!warning] Some evidence could not be checked');
		expect(warning).toBeGreaterThan(-1);
		expect(warning).toBeLessThan(text.indexOf('## Summary'));
		expect(warning).toBeLessThan(text.indexOf('[!caution]'));
		expect(text).toContain('for 1 link exists');
		expect(text).toContain('The totals below may understate your coverage');
	});

	it('keeps the previous report and refuses when every link came back unconfirmed', async () => {
		addLink(db, 'Evidence/a.md', AC1, '[[Policies/A.pdf]]');
		const app = vaultWith(['Policies/A.pdf'], { layoutReady: false });
		const previous = '---\ncrosswalker_generated: true\n---\nprevious report\n';
		app.files.set('Reports/Evidence coverage - nist-800-53.md', previous);
		await expect(report(db, app)).rejects.toThrow(/could not confirm that any evidence document exists[\s\S]*previous report was kept[\s\S]*run the report again/);
		expect(app.files.get('Reports/Evidence coverage - nist-800-53.md')).toBe(previous);
	});

	it('writes the report when the only evidence is a web address: it is not unconfirmed', async () => {
		addLink(db, 'Evidence/a.md', AC1, 'https://intranet.example/mfa');
		const text = await report(db, vaultWith([], { layoutReady: false }));
		expect(text).toContain('| Fully covered | 1 |');
		expect(text).not.toContain('Some evidence could not be checked');
	});
});

describe('round 1: the index has not caught up with an edited link', () => {
	let db: TestDb;
	beforeEach(async () => { db = createTestDb(); await applyMigrations(db as any); addConcept(db, AC1); });
	afterEach(() => db.close());

	const note = (object: string) => `---\nkind: junction-note\npredicate: has_evidence\nobject: "${object}"\n---\n`;

	it('reads the link note from disk before calling a renamed document missing', async () => {
		addLink(db, 'Evidence/j.md', AC1, '[[Policies/MFA v1.pdf]]');
		const app = vaultWith(['Policies/MFA v2.pdf']);
		app.files.set('Evidence/j.md', note('[[Policies/MFA v2.pdf|MFA v2.pdf]]'));
		const text = await report(db, app);
		expect(text).toContain('| Fully covered | 1 |');
		expect(text).not.toContain('evidence-missing');
	});

	it('answers unconfirmed, not missing, when the link note cannot be read', async () => {
		addLink(db, 'Evidence/j.md', AC1, '[[Policies/MFA v1.pdf]]');
		addConcept(db, `${ONTOLOGY}:AC-2`);
		addLink(db, 'Evidence/ok.md', `${ONTOLOGY}:AC-2`, '[[Policies/Other.pdf]]');
		const app = vaultWith(['Policies/Other.pdf']);
		app.files.set('Evidence/j.md', '');
		const read = app.vault.read;
		app.vault.read = async (f: { path: string }) => {
			if (f.path === 'Evidence/j.md') throw new Error('locked by another program');
			return read(f);
		};
		const text = await report(db, app);
		expect(text).toMatch(/\[\[Evidence\/j\.md\]\] \| `evidence-unchecked`/);
	});

	it('still says missing when the note on disk names the same absent document', async () => {
		addLink(db, 'Evidence/j.md', AC1, '[[Policies/Gone.pdf]]');
		const app = vaultWith([]);
		app.files.set('Evidence/j.md', note('[[Policies/Gone.pdf]]'));
		const text = await report(db, app);
		expect(text).toContain('`evidence-missing`');
		expect(text).toContain('Expected: `Policies/Gone.pdf`.');
	});
});

describe('round 1: the link note and the editor agree with the report', () => {
	const { buildEvidenceLink } = require('../src/views/evidence-link');
	const base = {
		controlPath: 'Frameworks/NIST/AC-2.md',
		controlCurie: 'nist-800-53:AC-2',
		evidencePath: 'Policies/MFA.pdf',
		coverage: 'full',
		status: 'approved',
		folder: 'Evidence/Junctions',
	};

	it('does not tell the reader a link counts when its document was not found', () => {
		const md = buildEvidenceLink({ ...base, evidenceDocument: 'missing' }).markdown;
		expect(md).not.toContain('[!note] Counted');
		expect(md).toContain('[!warning] Evidence document not found');
		expect(md).toContain('will not count this link until that document is in the vault');
	});

	it('says the document could not be confirmed, rather than not found, when it could not tell', () => {
		const md = buildEvidenceLink({ ...base, evidenceDocument: 'unknown' }).markdown;
		expect(md).not.toContain('[!note] Counted');
		expect(md).toContain('[!warning] Evidence document not confirmed');
	});

	it('omits the missing-document warning and keeps the always-true guidance when the document is there', () => {
		const md = buildEvidenceLink({ ...base, evidenceDocument: 'present' }).markdown;
		expect(md).toContain('[!note] How coverage is checked');
		expect(md).not.toContain('[!note] Counted');
		expect(md).not.toContain('[!warning] Evidence document not found');
	});

	it.each([
		['a path typed without .md', 'Policies/MFA policy', ['Policies/MFA policy.md']],
		['a bare note name', 'MFA policy', ['Policies/MFA policy.md']],
		['a PDF that exists', 'Policies/MFA.pdf', ['Policies/MFA.pdf']],
		['a PDF that does not', 'Policies/MFA.pdf', []],
	])('the editor and the report give the same answer for %s', async (_label, typed, present) => {
		const { evidenceStateForEditor } = require('../src/tier2/evidence-documents');
		const { checkEvidenceDocuments } = require('../src/tier2/evidence-coverage');
		const { vaultEvidenceResolver } = require('../src/tier2/evidence-documents');
		const app = vaultWith(present as string[]);
		const editor = await evidenceStateForEditor(app, typed, 'Evidence/j.md');

		const db = createTestDb();
		await applyMigrations(db as any);
		addConcept(db, AC1);
		addLink(db, 'Evidence/j.md', AC1, `[[${typed}|x]]`);
		const check = await checkEvidenceDocuments(db, vaultEvidenceResolver(app));
		const reported = check.setAside.get('Evidence/j.md')?.reason;
		db.close();

		expect(editor === 'present' ? undefined : editor === 'missing' ? 'evidence-missing' : 'evidence-unchecked').toBe(reported);
	});
});

describe('round 2: the link note does not contradict itself', () => {
	const { buildEvidenceLink } = require('../src/views/evidence-link');
	const base = {
		controlPath: 'Frameworks/NIST/AC-2.md',
		controlCurie: 'nist-800-53:AC-2',
		controlReviewCid: null,
		evidencePath: 'Policies/MFA.pdf',
		coverage: 'full',
		status: 'approved',
		folder: 'Evidence/Junctions',
	};

	it.each(['missing', 'unknown'])('does not say the link still counts when its document is %s', (state) => {
		const md = buildEvidenceLink({ ...base, evidenceDocument: state }).markdown;
		expect(md).toContain('will not count this link');
		expect(md).not.toContain('still counts toward coverage');
		expect(md).toContain('[!warning] No review baseline');
	});

	it('keeps the still-counts sentence when the document is present', () => {
		expect(buildEvidenceLink({ ...base, evidenceDocument: 'present' }).markdown).toContain('This link still counts toward coverage.');
	});
});

describe('round 2: re-saving a link written while its document was missing', () => {
	it.each(['missing', 'unknown'])('the editor recognises a %s-document note as its own output', (state) => {
		const { buildEvidenceLink } = require('../src/views/evidence-link');
		const { splitNoteText } = require('../src/generation/existing-note');
		const { EvidenceLinkModal } = require('../src/views/evidence-link-modal');
		const { parseYaml } = require('obsidian');
		const built = buildEvidenceLink({
			controlPath: 'Frameworks/NIST/AC-2.md',
			controlCurie: 'nist-800-53:AC-2',
			controlReviewCid: 'cid-1',
			evidencePath: 'Policies/MFA.pdf',
			evidenceDocument: state,
			coverage: 'full',
			status: 'approved',
			folder: 'Evidence/Junctions',
		});
		const split = splitNoteText(built.markdown);
		const fmText = /^---\n([\s\S]*?)\n---/.exec(built.markdown)![1];
		const current = { frontmatter: parseYaml(fmText), body: split.body, frontmatterText: fmText };
		const modal = new EvidenceLinkModal({ app: {}, folder: 'Evidence/Junctions' });
		const control = { path: 'Frameworks/NIST/AC-2.md', curie: 'nist-800-53:AC-2', reviewCid: 'cid-1' };
		expect(modal.previousRenderBody(control, current, 'Policies/MFA.pdf')).toBe(split.body);
	});
});
