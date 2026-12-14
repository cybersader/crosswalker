/**
 * evidence-report-command.test.ts — the seam between the pure report and the
 * vault (2026-08-21).
 *
 * Covers the behaviours that decide whether the command is usable rather than
 * merely correct: it must overwrite in place so re-running does not litter the
 * vault, it must create its folder rather than failing on a fresh install, and
 * its chooser must not show a count that disagrees with the report it opens.
 */

import { projectFromTier1 } from '../src/tier2/projector';
import { applyMigrations } from '../src/tier2/migrations';
import {
	evidenceReportPath,
	readControlEvidence,
	listOntologiesForReport,
	listEvidenceControls,
	runEvidenceReportCommand,
	writeEvidenceReport,
} from '../src/views/evidence-report-command';

let mockChooser: { onChooseItem: (item: { id: string }) => void };
jest.mock('obsidian', () => {
	const actual = jest.requireActual('obsidian');
	return { ...actual, FuzzySuggestModal: class extends actual.FuzzySuggestModal {
		open = () => { mockChooser = this as any; };
	} };
});

const { DatabaseSync } = require('node:sqlite');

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

function seedOntology(db: TestDb, id: string, conceptCuries: string[]): void {
	db.exec({
		sql: `INSERT OR IGNORE INTO ontologies (id, name, base_path, recipe_id, imported_at)
		      VALUES ($id, $id, 'Frameworks', 'test', '2026-08-21')`,
		bind: { $id: id },
	});
	for (const curie of conceptCuries) {
		db.exec({
			sql: `INSERT INTO concepts (ontology_id, curie, vault_path, source_hash, title, status, imported_at, modified_at)
			      VALUES ($o, $c, $p, 'h', $c, 'active', '2026-08-21', '2026-08-21')`,
			bind: { $o: id, $c: curie, $p: `Frameworks/${id}/${curie}.md` },
		});
	}
}

/** Minimal vault: records created folders and file contents. */
function mockApp() {
	const files = new Map<string, string>();
	const folders = new Set<string>();
	const opened: string[] = [];
	return {
		files,
		folders,
		opened,
		vault: {
			getAbstractFileByPath: (path: string) => {
				if (folders.has(path)) return { path };
				// TFile detection in the code under test uses instanceof TFile,
				// which the obsidian mock maps onto this shape.
				return files.has(path) ? Object.assign(Object.create(TFileProto), { path, extension: 'md' }) : null;
			},
			createFolder: async (path: string) => { folders.add(path); },
			create: async (path: string, data: string) => { files.set(path, data); },
			modify: async (file: { path: string }, data: string) => { files.set(file.path, data); },
			// The writer now READS an existing note before replacing it (AM-17
			// sweep): a report may only overwrite a note that says it is a
			// generated report. A double with no reader would make every re-run
			// look like a stranger's note.
			read: async (file: { path: string }) => files.get(file.path) ?? '',
			cachedRead: async (file: { path: string }) => files.get(file.path) ?? '',
		},
		workspace: {
			getLeaf: () => ({ openFile: async (file: { path: string }) => { opened.push(file.path); } }),
		},
	};
}

// The obsidian test mock exports TFile; instances must satisfy `instanceof`.
const { TFile } = require('obsidian');
const TFileProto = TFile.prototype;

describe('report path', () => {
	it('is stable for one ontology so re-runs replace rather than accumulate', () => {
		expect(evidenceReportPath('Reports', 'nist-800-53'))
			.toBe(evidenceReportPath('Reports', 'nist-800-53'));
	});

	it('strips characters that are illegal in a filename', () => {
		expect(evidenceReportPath('Reports', 'a/b:c')).not.toMatch(/[:*?"<>|]/);
	});
});

describe('ontology chooser', () => {
	let db: TestDb;
	beforeEach(async () => { db = createTestDb(); await applyMigrations(db as any); });
	afterEach(() => db.close());

	it('counts concepts actually projected, not a stored total', async () => {
		// ontologies.control_count is a stored number that can drift from the
		// rows present. A chooser disagreeing with its own report erodes trust
		// in both.
		seedOntology(db, 'nist-800-53', ['nist:AC-1', 'nist:AC-2']);
		db.exec("UPDATE ontologies SET control_count = 999 WHERE id = 'nist-800-53'");
		expect((await listOntologiesForReport(db))[0].conceptCount).toBe(2);
	});

	it('still lists an ontology whose concepts have not been projected yet', async () => {
		// Otherwise a partially-projected vault silently offers no frameworks
		// and the user concludes the import failed.
		seedOntology(db, 'cis-v8', []);
		expect((await listOntologiesForReport(db)).map((o) => o.id)).toEqual(['cis-v8']);
	});

	it('lists every ontology in a stable order', async () => {
		seedOntology(db, 'nist-800-53', ['nist:AC-1']);
		seedOntology(db, 'cis-v8', ['cis:1.1']);
		expect((await listOntologiesForReport(db)).map((o) => o.id)).toEqual(['cis-v8', 'nist-800-53']);
	});
});

describe('writing the report', () => {
	let db: TestDb;
	beforeEach(async () => { db = createTestDb(); await applyMigrations(db as any); });
	afterEach(() => db.close());

	function deps(app: ReturnType<typeof mockApp>) {
		return {
			app: app as any,
			openTier2: async () => ({ db }),
			reportFolder: 'Reports',
			now: () => new Date('2026-08-21T12:00:00.000Z'),
		};
	}

	it('never presents old verdicts after indexing lag, interruption, failure or a superseding projection', async () => {
		seedOntology(db, 'nist-800-53', ['nist:AC-1']);
		const host = deps(mockApp());
		for (const result of [{ success: true, notIndexed: 1 }, { success: true, aborted: true },
			{ success: false }, { success: true, coverageStamp: 'old' }]) {
			const answer = await readControlEvidence({ ...host, refreshForReport: async () => result }, 'nist:AC-1');
			expect(answer).toMatchObject({ message: expect.stringMatching(/indexing|interrupted/i) });
			expect(answer).not.toHaveProperty('links');
		}
	});

	it('distinguishes frameworks and warns about damaged notes without hiding the answer', async () => {
		seedOntology(db, 'nist-800-53', ['nist:AC-1']);
		seedOntology(db, 'other', ['other:AC-1']);
		db.exec("UPDATE ontologies SET name = 'Example framework' WHERE id = 'other'");
		const host = { ...deps(mockApp()), refreshForReport: async () => ({ success: true }) };
		expect(await listEvidenceControls(host)).toMatchObject({ controls: [{ id: 'nist:AC-1', framework: 'nist-800-53' }, { id: 'other:AC-1', framework: 'Example framework' }] });
		expect(await readControlEvidence(host, 'nist:AC-2')).toEqual({ message: expect.stringContaining('no longer in the vault') });
		expect(await readControlEvidence(host, 'nist:AC-1')).toMatchObject({ links: [] });
		const damaged = { vault_path: 'broken.md', subject_curie: null, fields: [] };
		expect(await readControlEvidence({ ...host, refreshForReport: async () => ({ success: true, unreadableLinks: [damaged] }) }, 'nist:AC-1'))
			.toMatchObject({ links: [], damaged: ['broken.md'] });
	});

	it('agrees with the report when the only vault lookup for this control is inconclusive', async () => {
		seedOntology(db, 'nist', ['nist:AC-1', 'nist:AC-2']);
		const app = mockApp();
		const host = { ...deps(app), refreshForReport: async () => ({ success: true }) };
		app.files.set('Known.md', 'present');
		db.exec(`INSERT INTO junction_notes (vault_path, curie, subject, subject_curie, predicate, object, coverage, status, source_hash, modified_at)
			VALUES ('link.md', 'cwk:1', 'AC-1', 'nist:AC-1', 'has_evidence', '[[Policy]]', 'full', 'approved', 'h', '2026-12-14')`);
		db.exec(`INSERT INTO junction_notes (vault_path, curie, subject, subject_curie, predicate, object, coverage, status, source_hash, modified_at)
			VALUES ('web.md', 'cwk:2', 'AC-1', 'nist:AC-1', 'has_evidence', 'https://example.org', 'partial', 'approved', 'h', '2026-12-14'),
			('other.md', 'cwk:3', 'AC-2', 'nist:AC-2', 'has_evidence', '[[Known]]', 'full', 'approved', 'h', '2026-12-14')`);
		const report = app.files.get(await writeEvidenceReport(host, 'nist'))!;
		expect(report).toMatch(/nist:AC-1.*\| 1 \|/);
		expect(report).toContain('evidence-unchecked');
		expect(report.split('## Links with no review baseline')[1].split('\n## ')[0].match(/nist:AC-1/g)).toHaveLength(1);
		expect(await readControlEvidence(host, 'nist:AC-1')).toMatchObject({
			summary: { coverage_state: 'partial', valid_count: 1 }, unbaselined: 1,
			links: [{ path: 'web.md', reason: null, baseline: 'unrecorded' }, { path: 'link.md', reason: 'evidence-unchecked' }],
		});
	});

	it('names the successor of a replaced control from the report lineage', async () => {
		db.exec(`INSERT INTO junction_notes (vault_path, curie, subject, subject_curie, predicate, object, source_hash, modified_at)
			VALUES ('old.md', 'cwk:old', 'old', 'old:id', 'has_evidence', '[[Policy]]', 'h', '2026-12-14');
			INSERT INTO mappings (subject_id, predicate_id, object_id, source_path, source_hash)
			VALUES ('old:id', 'superseded_by', 'new:id', 'lineage.md', 'h')`);
		const host = { ...deps(mockApp()), refreshForReport: async () => ({ success: true }) };
		expect(await readControlEvidence(host, 'old:id')).toEqual({ message: expect.stringMatching(/no longer in the vault.*new:id/) });
	});

	it('creates the report folder when it does not exist yet', async () => {
		// A fresh vault has no Reports/. Failing here would make the command
		// look broken on first use, which is the only run that matters.
		seedOntology(db, 'nist-800-53', ['nist:AC-1']);
		const app = mockApp();
		await writeEvidenceReport(deps(app), 'nist-800-53');
		expect(app.folders.has('Reports')).toBe(true);
	});

	/**
	 * S11 (2026-09-04, pass 19): the vault root is now a REACHABLE
	 * `reportFolder` (`evidenceReportFolder` normalizes `'/'` to `''` and
	 * RETURNS it, rather than substituting the default). At the root,
	 * `evidenceReportPath` composes `Evidence coverage - x.md` with NO leading
	 * separator, so `path.lastIndexOf('/')` is `-1`.
	 *
	 * THE VAULT-DAMAGE MODE THIS PINS. Before the fix, the folder was derived
	 * as `path.slice(0, path.lastIndexOf('/'))`. On a separator-free path that
	 * is `slice(0, -1)` -- the TRUTHY string "Evidence coverage - x.m" (the
	 * filename minus its last character) -- which the next line would have
	 * handed to `createFolder`, creating a bogus folder beside the report
	 * instead of skipping folder creation entirely.
	 */
	it('at the vault root (reportFolder ""), never creates a truncated bogus folder -- the separator is located BEFORE it is sliced at', async () => {
		seedOntology(db, 'nist-800-53', ['nist:AC-1']);
		const app = mockApp();
		const path = await writeEvidenceReport({ ...deps(app), reportFolder: '' }, 'nist-800-53');
		expect(path.startsWith('/')).toBe(false);
		expect(path).not.toContain('/'); // a bare file name, no directory component
		expect(app.folders.size).toBe(0); // createFolder was never called
		expect(app.files.has(path)).toBe(true); // the report itself was still written
	});

	it('writes a report naming the uncovered control', async () => {
		seedOntology(db, 'nist-800-53', ['nist:AC-1']);
		const app = mockApp();
		const path = await writeEvidenceReport(deps(app), 'nist-800-53');
		expect(app.files.get(path)).toContain('nist:AC-1');
		expect(app.files.get(path)).toContain('Controls with no valid evidence');
	});

	it('overwrites the same note on re-run instead of creating a second one', async () => {
		seedOntology(db, 'nist-800-53', ['nist:AC-1']);
		const app = mockApp();
		await writeEvidenceReport(deps(app), 'nist-800-53');
		await writeEvidenceReport(deps(app), 'nist-800-53');
		expect(app.files.size).toBe(1);
	});

	it('refuses to replace a note it did not generate, and says what to do', async () => {
		// AM-17 sweep (2026-08-31). `reportFolder` is a user SETTING and the
		// filename is derived from an ontology id, so a note of the user's own can
		// legitimately sit at exactly this path -- and it was being replaced in
		// full, the same failure the evidence-link window carried. A report has no
		// curie, so the identity it is checked against is the marker it stamps on
		// itself.
		seedOntology(db, 'nist-800-53', ['nist:AC-1']);
		const app = mockApp();
		const path = evidenceReportPath('Reports', 'nist-800-53');
		const mine = '---\ntitle: My own coverage notes\n---\nWork in progress.\n';
		app.files.set(path, mine);

		await expect(writeEvidenceReport(deps(app), 'nist-800-53')).rejects.toThrow(/did not generate/);
		// Untouched, byte for byte.
		expect(app.files.get(path)).toBe(mine);
	});

	it('still replaces its own previous report, which is what re-running is for', async () => {
		// The control for the case above. A guard that refused everything would
		// make the command a one-shot, and the refusal test would pass for the
		// wrong reason.
		seedOntology(db, 'nist-800-53', ['nist:AC-1']);
		const app = mockApp();
		const path = await writeEvidenceReport(deps(app), 'nist-800-53');
		expect(app.files.get(path)).toContain('crosswalker_generated: true');
		await expect(writeEvidenceReport(deps(app), 'nist-800-53')).resolves.toBe(path);
		expect(app.files.size).toBe(1);
	});

	it('tells the user to FIX a damaged report, and never that it is a stranger\'s', async () => {
		// AM-26 (2026-08-31), pass-9 record #3. The two-state read answered null
		// both for a stranger's plain note and for a report of OURS whose YAML a
		// user damaged, and this site then told the second one "a note that
		// Crosswalker did not generate already sits at ... Move or rename that
		// note." That is AM-19's exact false cause plus its banned destructive
		// instruction, at a site added by the same pass that wrote AM-19.
		//
		// Nothing was established about the note, so nothing may be claimed about
		// it: name the state, ask for the fix, write nothing.
		seedOntology(db, 'nist-800-53', ['nist:AC-1']);
		const app = mockApp();
		const path = evidenceReportPath('Reports', 'nist-800-53');
		const damaged = '---\n: : :\ncrosswalker_generated: true\n---\nA report a hand edit broke.\n';
		app.files.set(path, damaged);

		await expect(writeEvidenceReport(deps(app), 'nist-800-53'))
			.rejects.toThrow(/could not read the properties/);
		await expect(writeEvidenceReport(deps(app), 'nist-800-53'))
			.rejects.toThrow(/Fix that note's properties block/);
		await expect(writeEvidenceReport(deps(app), 'nist-800-53'))
			.rejects.not.toThrow(/did not generate/);
		await expect(writeEvidenceReport(deps(app), 'nist-800-53'))
			.rejects.not.toThrow(/Move or rename/);
		// Untouched, byte for byte.
		expect(app.files.get(path)).toBe(damaged);
	});

	it('still calls a readable stranger\'s note a stranger\'s note', async () => {
		// The control for the case above. `none` IS a fact about the file: it has
		// no properties block, so it carries no marker, and saying so is honest.
		// A guard that answered "fix your note" about everything would tell a
		// person to repair a note they wrote on purpose.
		seedOntology(db, 'nist-800-53', ['nist:AC-1']);
		const app = mockApp();
		const path = evidenceReportPath('Reports', 'nist-800-53');
		app.files.set(path, 'Just prose, no properties block.\n');
		await expect(writeEvidenceReport(deps(app), 'nist-800-53')).rejects.toThrow(/did not generate/);
	});

	it('reports an unknown index freshness rather than implying it is current', async () => {
		// Nothing has projected in this database, so no stamp exists.
		seedOntology(db, 'nist-800-53', ['nist:AC-1']);
		const app = mockApp();
		const path = await writeEvidenceReport(deps(app), 'nist-800-53');
		expect(app.files.get(path)).toContain('freshness unknown');
	});

	it('removes an old approval when Obsidian reports a malformed properties block', async () => {
		const app = mockApp();
		const files = ['control.md', 'link.md'].map(path => ({ path, stat: { mtime: 1 } }));
		const control = { curie: 'nist:AC-1', _crosswalker: {} };
		const link = { kind: 'junction-note', curie: 'cwk:test', subject: 'AC-1', subject_curie: 'nist:AC-1',
			predicate: 'has_evidence', object: 'https://example.org/doc', status: 'approved', coverage: 'full', _crosswalker: {} };
		let damaged = false;
		const host = {
			...app, vault: { ...app.vault, getMarkdownFiles: () => files },
			metadataCache: { getFileCache: (file: { path: string }) => {
				if (file.path === 'control.md') return { frontmatter: control };
				return damaged ? { frontmatterPosition: {} } : { frontmatter: link };
			} },
		};
		const indexed = () => db.exec({ sql: 'SELECT status FROM junction_notes', rowMode: 'array', returnValue: 'resultRows' });
		await projectFromTier1(host as any, db, { projectionMode: 'full' });
		expect(indexed()).toEqual([['approved']]);
		damaged = true;
		app.files.set('link.md', '---\nkind: junction-note\nsubject_curie: nist:AC-1\nobject: [broken\n_crosswalker: {}\n---\n');
		// Obsidian rejects malformed YAML; the default mock only parses simple generated properties.
		const parse = jest.spyOn(require('obsidian'), 'parseYaml').mockImplementation(require('js-yaml').load);
		try {
			await runEvidenceReportCommand({ ...deps(host), refreshForReport: () => projectFromTier1(host as any, db, { projectionMode: 'coverage' }) });
			const text = app.files.get(app.opened[0])!;
			expect(text).toContain('| No valid evidence | 1 | 100% |');
			expect(text.split('## Links that could not be read')[1]).toContain('[[link.md]]');
			expect(indexed()).toEqual([]);
		} finally { parse.mockRestore(); }
	});

	it('names indexing lag, not broken properties, when the uncached block parses on disk', async () => {
		const app = mockApp();
		app.files.set('slow.md', '---\nkind: junction-note\ncurie: cwk:good\n_crosswalker: {}\n---\n');
		const host = {
			...app, vault: { ...app.vault, getMarkdownFiles: () => [{ path: 'slow.md', stat: { mtime: 1 } }] },
			metadataCache: { getFileCache: () => ({ frontmatterPosition: {} }) },
		};
		await expect(writeEvidenceReport({
			...deps(host), refreshForReport: () => projectFromTier1(host as any, db, { projectionMode: 'coverage' }),
		}, 'nist')).rejects.toThrow(/indexing.*slow.md/i);
	});

	it('refreshes again after an unrelated save while the chooser is open', async () => {
		const app = mockApp();
		seedOntology(db, 'nist', ['nist:AC-1']);
		seedOntology(db, 'other', ['other:1']);
		const refreshForReport = jest.fn(async () => {
			db.exec(`INSERT OR REPLACE INTO schema_meta(key, value) VALUES ('last_projection_mode', 'full'), ('last_projection_success', 'true'), ('last_projected_at', 'new')`);
			return { success: true, coverageStamp: 'new' };
		});
		await runEvidenceReportCommand({ ...deps(app), refreshForReport });
		db.exec("UPDATE schema_meta SET value = 'partial' WHERE key = 'last_projection_mode'");
		mockChooser.onChooseItem({ id: 'nist' });
		await new Promise(resolve => setTimeout(resolve, 0));
		expect(refreshForReport).toHaveBeenCalledTimes(2);
		expect(app.opened).toEqual(['Reports/Evidence coverage - nist.md']);
	});

	it.each([
		[{ notIndexed: 1, notIndexedPath: 'slow.md' }, /indexing.*slow.md/i],
		[{ errors: [{ vault_path: 'rows.tsv', kind: 'mapping-table' }] }, /mapping table.*rows.tsv/i],
		[{ errors: [{ vault_path: 'state.json', kind: 'conversion-marker' }] }, /conversion.*state.json/i],
		[{ errors: [{ vault_path: 'unknown.md' }] }, /unknown.md.*cause.*wait for indexing to finish and run the report again/i],
	])('names the refresh cause without blaming unrelated note properties: %j', async (details, message) => {
		await expect(writeEvidenceReport({ ...deps(mockApp()), refreshForReport: async () => ({ success: false, ...details }) }, 'nist')).rejects.toThrow(message);
	});

	it('opens a report with the damaged link named, but refuses to proceed during cache lag', async () => {
		const app = mockApp();
		let pending = false;
		const files = ['control.md', 'damaged.md'].map(path => ({ path, stat: { mtime: 1 } }));
		const host = {
			...app,
			vault: { ...app.vault, getMarkdownFiles: () => files },
			metadataCache: { getFileCache: (file: { path: string }) => {
				if (file.path === 'control.md') return { frontmatter: { curie: 'nist:AC-1', _crosswalker: {} } };
				if (pending) return null;
				return { frontmatter: { kind: 'junction-note', _crosswalker: {}, subject_curie: 'nist:AC-1', object: '  ' } };
			} },
		};
		const run = () => runEvidenceReportCommand({
			...deps(host), refreshForReport: () => projectFromTier1(host as any, db, { projectionMode: 'coverage' }),
		});
		await run();
		expect(app.opened).toEqual(['Reports/Evidence coverage - nist.md']);
		expect(app.files.get(app.opened[0])).toMatch(/\[\[damaged.md\]\].*`curie`.*`subject`.*`predicate`.*`object`/);
		pending = true;
		await run();
		expect(app.opened).toHaveLength(1);
	});

	it.each([
		{ success: true, aborted: true },
		{ success: true, notIndexed: 1 },
		{ success: true, errors: [{ vault_path: 'broken.md' }] },
		{ success: false, errors: [] },
	])('stops before opening a stale index after an incomplete refresh: %j', async outcome => {
		const app = mockApp();
		const openTier2 = jest.fn(async () => ({ db }));
		await runEvidenceReportCommand({ ...deps(app), openTier2, refreshForReport: async () => outcome });
		expect(openTier2).not.toHaveBeenCalled();
	});

	it('does not write from a partial or failed index even if an earlier refresh succeeded', async () => {
		const app = mockApp();
		for (const [mode, ok] of [['partial', 'true'], ['full', 'false']]) {
			db.exec(`INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('last_projection_mode', '${mode}'), ('last_projection_success', '${ok}')`);
			await expect(writeEvidenceReport(deps(app), 'nist-800-53')).rejects.toThrow(/refresh.*try again/i);
		}
		expect(app.files.size).toBe(0);
	});

	it('refreshes report data before deciding whether an imported framework exists', async () => {
		const app = mockApp();
		let refreshed = false;
		await runEvidenceReportCommand({
			...deps(app),
			refreshForReport: async () => {
				refreshed = true;
				seedOntology(db, 'nist-800-53', ['nist-800-53:AC-1']);
				return { success: true, errors: [] };
			},
		});
		expect(refreshed).toBe(true);
		expect(app.files.has('Reports/Evidence coverage - nist-800-53.md')).toBe(true);
		expect(app.opened).toEqual(['Reports/Evidence coverage - nist-800-53.md']);
	});
});
