/**
 * The evidence-document check on the command line host (2026-12-12).
 *
 * `cw` has no coverage-report verb yet (tracked gap `evidence-report` in
 * tools/parity/capabilities.ts). These tests pin that the SAME report engine,
 * run over the command line's filesystem App, checks the evidence end of each
 * link against real files, so the verb inherits the rule when it lands.
 *
 * One host difference matters: the filesystem App's link resolution only
 * knows Markdown names, so a PDF is found by the direct path lookup. These
 * cases prove that fallback, rather than assuming it.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { createFsApp } from '../../cli/fs-app';
import { projectFromTier1 } from '../../src/tier2/projector';
import { applyMigrations } from '../../src/tier2/migrations';
import { CANONICAL_EVIDENCE_PREDICATE, checkEvidenceDocuments } from '../../src/tier2/evidence-coverage';
import { vaultEvidenceResolver } from '../../src/tier2/evidence-documents';
import { writeEvidenceReport } from '../../src/views/evidence-report-command';
import { tempDir } from './helpers';

const { DatabaseSync } = require('node:sqlite');

function createTestDb() {
	const sqlite = new DatabaseSync(':memory:');
	return {
		exec(input: any) {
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
const AC1 = `${ONTOLOGY}:AC-1`;

async function seeded(links: Array<[string, string]>) {
	const db = createTestDb();
	await applyMigrations(db as any);
	db.exec({
		sql: `INSERT INTO ontologies (id, name, base_path, recipe_id, imported_at) VALUES ($o, $o, 'Frameworks', 'test', '2026-08-21')`,
		bind: { $o: ONTOLOGY },
	});
	db.exec({
		sql: `INSERT INTO concepts (ontology_id, curie, vault_path, source_hash, title, status, imported_at, modified_at)
		      VALUES ($o, $c, 'Frameworks/AC-1.md', 'h', 'AC-1', 'active', '2026-08-21', '2026-08-21')`,
		bind: { $o: ONTOLOGY, $c: AC1 },
	});
	for (const [junction, object] of links) {
		db.exec({
			sql: `INSERT INTO junction_notes
			        (vault_path, curie, subject, subject_curie, predicate, object, coverage, status, source_hash, modified_at)
			      VALUES ($p, $p, '[[AC-1]]', $s, $pred, $o, 'full', 'approved', 'h', '2026-08-21')`,
			bind: { $p: junction, $s: AC1, $pred: CANONICAL_EVIDENCE_PREDICATE, $o: object },
		});
	}
	return db;
}

function vaultWithFiles(files: string[]): string {
	const root = tempDir('evidence-doc');
	for (const file of files) {
		fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
		fs.writeFileSync(path.join(root, file), file.endsWith('.md') ? '# Policy\n' : 'binary');
	}
	return root;
}

describe('evidence documents on the command line host', () => {
	it('finds a PDF, a note named without its folder, and a heading reference; misses a removed file', async () => {
		const app = createFsApp(vaultWithFiles(['Policies/MFA policy.pdf', 'Policies/Access policy.md']));
		const db = await seeded([
			['Evidence/pdf.md', '[[Policies/MFA policy.pdf|MFA policy.pdf]]'],
			['Evidence/by-name.md', '[[Access policy]]'],
			['Evidence/heading.md', '[[Policies/Access policy#Scope]]'],
			['Evidence/gone.md', '[[Policies/Removed.pdf]]'],
		]);
		const check = await checkEvidenceDocuments(db as any, vaultEvidenceResolver(app));
		expect([...check.setAside.values()]).toEqual([
			{ vault_path: 'Evidence/gone.md', reason: 'evidence-missing', target: 'Policies/Removed.pdf' },
		]);
		db.close();
	});

	it('writes the same report through the filesystem App as inside Obsidian', async () => {
		const root = vaultWithFiles(['Policies/MFA policy.pdf']);
		for (const [note, object] of [['Evidence/here.md', '[[Policies/MFA policy.pdf]]'], ['Evidence/gone.md', '[[Policies/Old MFA.pdf]]']]) {
			fs.mkdirSync(path.join(root, 'Evidence'), { recursive: true });
			fs.writeFileSync(path.join(root, note), `---\nkind: junction-note\nobject: "${object}"\n---\n`);
		}
		const app = createFsApp(root);
		const db = await seeded([
			['Evidence/here.md', '[[Policies/MFA policy.pdf]]'],
			['Evidence/gone.md', '[[Policies/Old MFA.pdf]]'],
		]);
		const written = await writeEvidenceReport({
			app: app as any,
			openTier2: async () => ({ db: db as any }),
			reportFolder: 'Reports',
			now: () => new Date('2026-12-12T12:00:00.000Z'),
		}, ONTOLOGY);
		const text = fs.readFileSync(path.join(root, written), 'utf8');
		expect(text).toContain('| Fully covered | 1 |');
		expect(text).toMatch(/\| \[\[Evidence\/gone\.md\]\] \| `evidence-missing` \|[^\n]*Expected: `Policies\/Old MFA\.pdf`\./);
		db.close();
	});

	it('lists web-only coverage on the filesystem host without a vault file lookup', async () => {
		const root = vaultWithFiles([]);
		const url = 'https://intranet.example/mfa';
		const db = await seeded([['Evidence/web.md', url]]);
		const written = await writeEvidenceReport({
			app: createFsApp(root) as any,
			openTier2: async () => ({ db: db as any }),
			reportFolder: 'Reports',
		}, ONTOLOGY);
		db.close();
		const text = fs.readFileSync(path.join(root, written), 'utf8');
		expect(text).toContain('| Fully covered | 1 | 100% |');
		expect(text).toContain('1 control with coverage relies only on web links.');
		expect(text).toContain(`| [[Frameworks/AC-1.md\\|AC-1 (${AC1})]] | [[Evidence/web.md]] | \`intranet.example\` |`);
		expect(text).not.toContain(url);
	});

	it('answers unconfirmed, never missing, on a host that cannot resolve link names', async () => {
		// A direct lookup alone cannot prove absence: `[[MFA policy]]` may name a
		// file in any folder.
		const db = await seeded([['Evidence/j.md', '[[MFA policy]]']]);
		const check = await checkEvidenceDocuments(db as any, vaultEvidenceResolver({
			vault: { getAbstractFileByPath: () => null },
		}));
		expect(check.setAside.get('Evidence/j.md')?.reason).toBe('evidence-unchecked');
		db.close();
	});
});

/**
 * Round 1 (2026-12-12): the command line host must resolve a link the way
 * Obsidian does, or a `cw` report and an Obsidian report could disagree about
 * the same vault. The expected answers are Obsidian's.
 */
describe('command line link resolution matches Obsidian', () => {
	const resolve = (files: string[], linkpath: string, source = 'Evidence/j.md') =>
		createFsApp(vaultWithFiles(files)).metadataCache.getFirstLinkpathDest(linkpath, source)?.path ?? null;

	it('does not match a link with the wrong folder by file name alone', () => {
		expect(resolve(['Policies/Policy.md'], 'Wrong/Policy')).toBeNull();
	});

	it('ignores letter case, as Obsidian does', () => {
		expect(resolve(['Policies/MFA Policy.md'], 'policies/mfa policy')).toBe('Policies/MFA Policy.md');
	});

	it('finds a non-Markdown file by its bare name', () => {
		expect(resolve(['Policies/2026/MFA.pdf'], 'MFA.pdf')).toBe('Policies/2026/MFA.pdf');
	});

	it('resolves a ./ link from the folder of the note it is written in', () => {
		expect(resolve(['Evidence/files/MFA.pdf', 'Other/files/MFA.pdf'], './files/MFA.pdf', 'Evidence/j.md')).toBe('Evidence/files/MFA.pdf');
		expect(resolve(['Other/files/MFA.pdf'], './files/MFA.pdf', 'Evidence/j.md')).toBeNull();
	});

	it('still finds a note by a partial path that ends at its folder', () => {
		expect(resolve(['Frameworks/NIST/AC-1.md'], 'NIST/AC-1')).toBe('Frameworks/NIST/AC-1.md');
	});
});


describe('coverage refresh on the filesystem host', () => {
	const link = `---
kind: junction-note
curie: cwk:link
subject: "[[AC-1]]"
subject_curie: "nist:AC-1"
predicate: has_evidence
object: "[[Policy]]"
status: approved
coverage: full
_crosswalker: {}
---
`;
	let root: string;
	let db: ReturnType<typeof createTestDb>;
	function put(name: string, text: string) { fs.writeFileSync(path.join(root, name), text); }
	beforeEach(async () => {
		root = vaultWithFiles(['Policy.md']);
		put('control.md', '---\ncurie: nist:AC-1\n_crosswalker: {}\n---\n');
		put('other.md', '---\ncurie: cis:1\n_crosswalker: {}\n---\n');
		put('other-link.md', link.replace('nist:AC-1', 'cis:1').replace('[[Policy]]', 'https://example.org/policy'));
		put('link.md', link);
		db = createTestDb();
		await applyMigrations(db as any);
	});
	afterEach(() => db.close());

	async function report(id = 'nist') {
		const app = createFsApp(root) as any;
		const written = await writeEvidenceReport({
			app, openTier2: async () => ({ db: db as any }), reportFolder: 'Reports',
			refreshForReport: () => projectFromTier1(app, db as any, { projectionMode: 'coverage' }),
		}, id);
		return fs.readFileSync(path.join(root, written), 'utf8');
	}

	it.each(['curie', 'subject', 'predicate', 'object'])('discloses a missing %s, never reuses its old approval, and recovers after repair', async field => {
		expect(await report()).toContain('| Fully covered | 1 | 100% |');
		put('link.md', link.replace(new RegExp(`^${field}:.*$`, 'm'), ''));
		const text = await report();
		expect(text).toContain('| No valid evidence | 1 | 100% |');
		expect(text.split('## Summary')[0]).toMatch(/\[!warning\] Incomplete coverage[^#]*nist:AC-1/);
		expect(text.split('## Links that could not be read')[1]).toContain(`[[link.md]]`);
		expect(text).toContain(`Restore the \`${field}\` property`);
		expect(text).not.toContain('Every link that names a control in this framework counted');
		const other = await report('cis');
		expect(other).toContain('| Fully covered | 1 | 100% |');
		expect(other).toContain('1 control with coverage relies only on web links.');
		expect(other.split('## Summary')[0]).not.toMatch(/Incomplete coverage|nist:AC-1/);
		expect(other.split('## Summary')[0]).toContain('1 damaged link points outside this framework.');
		put('link.md', link);
		const fixed = await report();
		expect(fixed).toContain('| Fully covered | 1 | 100% |');
		expect(fixed).not.toMatch(/Incomplete coverage|Links that could not be read/);
	});

	it('treats a leading horizontal rule as ordinary Markdown, but still reports a closed malformed block', async () => {
		put('hr.md', '---\nAn ordinary note with no closing fence.');
		expect(await report()).toContain('| Fully covered | 1 | 100% |');
		put('link.md', link.replace('"[[Policy]]"', '[broken'));
		expect(await report()).toMatch(/\[\[link.md\]\].*properties.*Fix/);
	});

	it.each(['full', 'coverage'])('never coerces a list to approval or coverage, starting with a %s pass', async first => {
		put('link.md', link.replace('approved', '[approved]').replace('full', '[full]'));
		const indexed = () => db.exec({ sql: "SELECT status, coverage FROM junction_notes WHERE vault_path = 'link.md'", rowMode: 'array', returnValue: 'resultRows' });
		let lastReport: string | undefined;
		for (const mode of [first, first === 'full' ? 'coverage' : 'full', 'partial', 'coverage']) {
			if (mode === 'coverage') {
				const text = await report();
				expect(text).toContain('| No valid evidence | 1 | 100% |');
				expect(text).toMatch(/\[\[link.md\]\].*`no-review-decision`/);
				const body = text.slice(text.indexOf('## Summary'));
				if (lastReport) expect(body).toBe(lastReport);
				lastReport = body;
			} else {
				const result = await projectFromTier1(createFsApp(root) as any, db as any, { projectionMode: mode as 'full' | 'partial' });
				expect(result.success).toBe(true);
			}
			expect(indexed()).toEqual([[null, null]]);
		}
	});

	it('still stops coverage for a mapping note missing its object identifier', async () => {
		put('mapping.md', '---\nkind: crosswalk-edge\nsubject_id: nist:AC-1\npredicate_id: exact_match\n_crosswalker: {}\n---\n');
		await expect(report()).rejects.toThrow(/Could not refresh.*mapping.md.*properties/);
	});

	it('reports a malformed properties block, without guessing a control from the path', async () => {
		put('link.md', link.replace('subject_curie: "nist:AC-1"', 'subject_curie: [broken'));
		const text = await report();
		expect(text.split('## Summary')[0]).toContain('[!warning] Incomplete coverage');
		expect(text).toContain('could not identify every affected control');
		expect(text).toMatch(/\[\[link.md\]\].*properties.*Fix/);
		expect(text).not.toContain('[broken');
	});

	it('reports a malformed required value and a broken YAML link with a recoverable control ID', async () => {
		put('link.md', link.replace('"[[Policy]]"', '{bad: value}'));
		put('malformed.md', link.replace('"[[Policy]]"', '[broken'));
		const text = await report();
		expect(text.split('## Summary')[0]).toContain('nist:AC-1');
		expect(text).toMatch(/\[\[link.md\]\].*`object`/);
		expect(text).toMatch(/\[\[malformed.md\]\].*properties.*Fix/);
		expect(text).toContain('| No valid evidence | 1 | 100% |');
	});

	it('keeps the previous report if the refresh also encounters an unidentified broken note', async () => {
		const original = await report();
		put('link.md', link.replace('object:', 'missing:'));
		put('control.md', '---\nkind: concept\ncurie: [bad\n_crosswalker: {}\n---\n');
		await expect(report()).rejects.toThrow(/Could not refresh.*control.md.*properties/);
		expect(fs.readFileSync(path.join(root, 'Reports/Evidence coverage - nist.md'), 'utf8')).toBe(original);
	});
});
