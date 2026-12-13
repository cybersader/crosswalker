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
