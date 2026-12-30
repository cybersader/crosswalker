/**
 * evidence-coverage.test.ts — the anti-join a compliance reader relies on
 * (2026-08-21, Challenge 45 §4.3).
 *
 * The bar here is not "the query runs". It is that the two ways this went wrong
 * before cannot come back:
 *
 *   1. A control with NO evidence must appear in the gap report. The withdrawn
 *      Base could not express this at all, and the failure was invisible.
 *   2. A junction that exists but does not qualify must NOT quietly count, and
 *      must be explainable — otherwise a team sees zero coverage and cannot
 *      tell a data problem from a compliance problem.
 */

import { renderEvidenceReport } from '../src/views/evidence-report';
import { applyMigrations } from '../src/tier2/migrations';
import { evidenceClock } from '../src/tier2/evidence-dates';
import {
	CANONICAL_EVIDENCE_PREDICATE,
	checkEvidenceDocuments,
	conceptsWithoutValidEvidence,
	diagnoseExcludedJunctions,
	evidenceCoverageByConcept,
	evidenceCoverageSummary,
	evidenceForControl,
	listUnbaselinedValidJunctions,
} from '../src/tier2/evidence-coverage';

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

const ONTOLOGY = 'nist-800-53';

/** Register an ontology so concept rows satisfy their foreign key. */
function addOntology(db: TestDb, id: string): void {
	db.exec({
		sql: `INSERT OR IGNORE INTO ontologies (id, name, base_path, recipe_id, imported_at)
		      VALUES ($id, $id, 'Frameworks', 'test', '2026-08-21')`,
		bind: { $id: id },
	});
}

function addConcept(db: TestDb, curie: string, title = curie, ontology = ONTOLOGY): void {
	addOntology(db, ontology);
	db.exec({
		sql: `INSERT INTO concepts (ontology_id, curie, vault_path, source_hash, title, status, imported_at, modified_at)
		      VALUES ($o, $c, $p, 'h', $t, 'active', '2026-08-21', '2026-08-21')`,
		bind: { $o: ontology, $c: curie, $p: `Frameworks/${ontology}/${title}.md`, $t: title },
	});
}

/** A junction, valid by default; pass overrides to break exactly one rule. */
function addJunction(db: TestDb, path: string, overrides: Record<string, unknown> = {}): void {
	const row = {
		vault_path: path,
		curie: `cwk:${path}`,
		subject: '[[AC-1]]',
		subject_curie: `${ONTOLOGY}:AC-1`,
		predicate: CANONICAL_EVIDENCE_PREDICATE,
		object: '[[MFA-Policy]]',
		object_curie: null,
		coverage: 'full',
		status: 'approved',
		// No review_date/expires_at => freshness 'not-set', which is admitted.
		review_date: null,
		expires_at: null,
		source_hash: 'h',
		modified_at: '2026-08-21',
		...overrides,
	};
	db.exec({
		sql: `INSERT INTO junction_notes
		        (vault_path, curie, subject, subject_curie, predicate, object, object_curie,
		         coverage, status, review_date, expires_at, source_hash, modified_at)
		      VALUES ($vault_path, $curie, $subject, $subject_curie, $predicate, $object, $object_curie,
		              $coverage, $status, $review_date, $expires_at, $source_hash, $modified_at)`,
		bind: Object.fromEntries(Object.entries(row).map(([k, v]) => [`$${k}`, v])),
	});
}

describe('evidence coverage anti-join', () => {
	let db: TestDb;
	beforeEach(async () => {
		db = createTestDb();
		await applyMigrations(db as any);
	});
	afterEach(() => db.close());

	it('judges one answer at one moment, and wakes up when the first date changes it', async () => {
		const id = `${ONTOLOGY}:AC-1`;
		addConcept(db, id);
		const moment = new Date(2026, 11, 31, 12).getTime();
		addJunction(db, 'moment', { expires_at: new Date(moment).toISOString() });
		addJunction(db, 'review', { review_date: '2026-07-06' });
		addJunction(db, 'day', { expires_at: '2026-12-31' });
		addJunction(db, 'unreadable', { expires_at: 'TBD' });
		const local = (month: number, day: number, hour = 0) => new Date(2027, month, day, hour).getTime();
		const read = async (at: number) => {
			const answer = await evidenceForControl(db, id, () => 'present', undefined, evidenceClock(new Date(at)));
			return { next: answer!.nextCheck, out: Object.fromEntries(answer!.links.flatMap((link) => link.reason ? [[link.path, link.reason]] : [])), counts: answer!.summary.valid_count };
		};
		expect(await read(moment - 1)).toEqual({ next: moment, out: { unreadable: 'unusable-date' }, counts: 3 });
		expect(await read(moment)).toEqual({ next: local(0, 1), out: { moment: 'expired', unreadable: 'unusable-date' }, counts: 2 });
		// 2 January is the 180th day after the review.
		expect(await read(local(0, 1))).toEqual({ next: local(0, 3), out: { moment: 'expired', day: 'expired', unreadable: 'unusable-date' }, counts: 1 });
		expect(await read(local(0, 3))).toEqual({ next: null, out: { moment: 'expired', day: 'expired', review: 'stale', unreadable: 'unusable-date' }, counts: 0 });
		// The other questions take their moment from the document check.
		const documents = await checkEvidenceDocuments(db, () => 'present', undefined, ONTOLOGY, undefined, evidenceClock(new Date(local(0, 2, 23))));
		expect((await evidenceCoverageByConcept(db, ONTOLOGY, documents))[0].valid_count).toBe(1);
		expect(await diagnoseExcludedJunctions(db, documents)).toHaveLength(3);
		expect(await listUnbaselinedValidJunctions(db, documents)).toHaveLength(1);
	});

	it('distinguishes a removed control, no links and web-only coverage', async () => {
		const id = 'nist:AC-2';
		const resolve = jest.fn(() => 'unknown' as const);
		expect(await evidenceForControl(db, id, resolve)).toBeNull();
		addConcept(db, id);
		expect(await evidenceForControl(db, id, resolve)).toMatchObject({ links: [], summary: { coverage_state: 'uncovered' } });
		addJunction(db, 'web', { subject_curie: id, object: 'https://example.org/private/path' });
		expect(await evidenceForControl(db, id, resolve)).toMatchObject({
			summary: { web_only_links: [{ site: 'example.org' }] }, links: [{ path: 'web', reason: null }],
		});
		expect(resolve).not.toHaveBeenCalled();
	});

	it('leaves the group notes Crosswalker made out of the total, and says so on a link to one', async () => {
		addConcept(db, `${ONTOLOGY}:AC-1`);
		addConcept(db, `${ONTOLOGY}:hub/ac`);
		db.exec("UPDATE concepts SET is_group = 1 WHERE curie LIKE '%hub/ac'");
		addJunction(db, 'control');
		addJunction(db, 'group', { subject_curie: `${ONTOLOGY}:hub/ac` });
		expect(await evidenceCoverageSummary(db, ONTOLOGY)).toMatchObject({ total_concepts: 1, covered: 1, uncovered: 0, excluded_junctions: 1 });
		expect((await diagnoseExcludedJunctions(db)).map((link) => [link.vault_path, link.reason])).toEqual([['group', 'subject-is-a-group']]);
		expect(await evidenceForControl(db, `${ONTOLOGY}:hub/ac`, () => 'present')).toBeNull();
	});

	it('never counts evidence with a date nobody can read, whichever way its text sorts', async () => {
		const id = `${ONTOLOGY}:AC-1`;
		addConcept(db, id);
		addJunction(db, 'fine', { review_date: new Date().toISOString(), expires_at: '2999-12-31' });
		addJunction(db, 'empty', { expires_at: null, review_date: null });
		const bad: Array<[string, Record<string, string>, string]> = [
			['both', { review_date: 'soon', expires_at: 'TBD' }, 'expiry date “TBD” and review date “soon”'],
			['early', { expires_at: '12/31/2999' }, 'expiry date “12/31/2999”'],
			['future', { review_date: '2999-01-01T00:00:00Z' }, 'review date “2999-01-01T00:00:00Z”, which is in the future'],
			['no such day', { expires_at: '2999-02-30' }, 'expiry date “2999-02-30”'],
			['slashes', { review_date: '3/1/2019' }, 'review date “3/1/2019”'],
			['words', { expires_at: '31. Dec 2999' }, 'expiry date “31. Dec 2999”'],
		];
		for (const [path, dates] of bad) addJunction(db, path, dates);
		addJunction(db, 'proposed', { expires_at: 'TBD', status: 'proposed' });
		const [row] = await evidenceCoverageByConcept(db, ONTOLOGY);
		expect(row.valid_count).toBe(2);
		expect((await diagnoseExcludedJunctions(db)).map((link) => [link.vault_path, link.reason, link.date_problem]))
			.toEqual([...bad.map(([path, , problem]) => [path, 'unusable-date', problem]), ['proposed', 'not-approved', undefined]].sort((a, b) => a[0]! < b[0]! ? -1 : 1));
		const answer = await evidenceForControl(db, id, () => 'present');
		expect(answer!.links.filter((link) => !link.reason).map((link) => link.path)).toEqual(['empty', 'fine']);
		expect(answer!.links.find((link) => link.path === 'words')).toMatchObject({ reason: 'unusable-date', dateProblem: 'expiry date “31. Dec 2999”' });
		expect(await listUnbaselinedValidJunctions(db)).toHaveLength(2);
	});

	it('reports a control that has no evidence at all', async () => {
		// The original failure: this row could not exist, because a Bases filter
		// has no note to emit for an absent relationship.
		addConcept(db, `${ONTOLOGY}:AC-1`);
		const gaps = await conceptsWithoutValidEvidence(db, ONTOLOGY);
		expect(gaps.map((r) => r.curie)).toEqual([`${ONTOLOGY}:AC-1`]);
		expect(gaps[0].coverage_state).toBe('uncovered');
	});

	it('does not report a control that has valid evidence', async () => {
		addConcept(db, `${ONTOLOGY}:AC-1`);
		addJunction(db, 'Evidence/j1.md');
		expect(await conceptsWithoutValidEvidence(db, ONTOLOGY)).toHaveLength(0);
	});

	it('separates partial evidence from full coverage', async () => {
		// Partial evidence is not a gap, and is also not coverage. Collapsing the
		// two is how a half-satisfied control gets reported as satisfied.
		addConcept(db, `${ONTOLOGY}:AC-1`);
		addJunction(db, 'Evidence/j1.md', { coverage: 'partial' });
		const [row] = await evidenceCoverageByConcept(db, ONTOLOGY);
		expect(row.coverage_state).toBe('partial');
		expect(row.valid_count).toBe(1);
		expect(row.full_count).toBe(0);
		expect(await conceptsWithoutValidEvidence(db, ONTOLOGY)).toHaveLength(0);
	});

	it('counts a control once regardless of how many junctions it has', async () => {
		addConcept(db, `${ONTOLOGY}:AC-1`);
		addJunction(db, 'Evidence/j1.md');
		addJunction(db, 'Evidence/j2.md', { curie: 'cwk:j2' });
		const summary = await evidenceCoverageSummary(db, ONTOLOGY);
		expect(summary.total_concepts).toBe(1);
		expect(summary.covered).toBe(1);
	});
});

describe('junctions that must not count', () => {
	let db: TestDb;
	beforeEach(async () => {
		db = createTestDb();
		await applyMigrations(db as any);
		addConcept(db, `${ONTOLOGY}:AC-1`);
	});
	afterEach(() => db.close());

	const cases: Array<[string, Record<string, unknown>, string]> = [
		['a near-miss predicate', { predicate: 'evidences' }, 'predicate-not-canonical'],
		['an unapproved status', { status: 'proposed' }, 'not-approved'],
		['coverage explicitly none', { coverage: 'none' }, 'coverage-not-asserted'],
		['expired evidence', { expires_at: '2020-01-01T00:00:00Z' }, 'expired'],
		['stale evidence', { review_date: '2020-01-01T00:00:00Z' }, 'stale'],
		['no stable identity', { subject_curie: null }, 'no-subject-identity'],
		['an identity matching no concept', { subject_curie: 'nist-800-53:NOPE' }, 'subject-not-a-known-concept'],
	];

	it.each(cases)('%s leaves the control uncovered', async (_label, overrides) => {
		addJunction(db, 'Evidence/j1.md', overrides);
		expect(await conceptsWithoutValidEvidence(db, ONTOLOGY)).toHaveLength(1);
	});

	it.each(cases)('%s is diagnosed rather than silently dropped', async (_label, overrides, reason) => {
		addJunction(db, 'Evidence/j1.md', overrides);
		const excluded = await diagnoseExcludedJunctions(db);
		expect(excluded).toHaveLength(1);
		expect(excluded[0].reason).toBe(reason);
	});

	it('reconciles every in-scope link once, including nulls, unexpected values and document failures', async () => {
		const control = `${ONTOLOGY}:AC-1`;
		const inScope: Array<[string, Record<string, unknown>, string | null]> = [
			['approved', {}, null],
			['partial', { coverage: 'partial' }, null],
			['web', { object: 'https://example.org/policy' }, null],
			['missing-status', { status: null }, 'no-review-decision'],
			['blank-status', { status: '  ' }, 'no-review-decision'],
			['empty-status', { status: '' }, 'no-review-decision'],
			['proposed', { status: 'proposed' }, 'not-approved'],
			['review', { status: 'in_review' }, 'not-approved'],
			['deprecated', { status: 'deprecated' }, 'not-approved'],
			['typo', { status: 'aproved' }, 'not-approved'],
			['missing-coverage', { coverage: null }, 'coverage-not-asserted'],
			['empty-coverage', { coverage: '' }, 'coverage-not-asserted'],
			['none', { coverage: 'none' }, 'coverage-not-asserted'],
			['na', { coverage: 'n/a' }, 'coverage-not-asserted'],
			['unknown', { coverage: 'complete' }, 'coverage-not-asserted'],
			['both-null', { status: null, coverage: null }, 'no-review-decision'],
			['wrong', { predicate: 'implements' }, 'predicate-not-canonical'],
			['expired', { expires_at: '2001-01-01' }, 'expired'],
			['stale', { review_date: '2001-01-01' }, 'stale'],
			['changed', {}, 'subject-changed'],
			['empty-target', { object: '[[#Heading]]' }, 'evidence-missing'],
			['absent', { object: '[[Gone]]' }, 'evidence-missing'],
			['unconfirmed', { object: '[[Loading]]' }, 'evidence-unchecked'],
			['failed-lookup', { object: '[[Error]]' }, 'evidence-unchecked'],
		];
		for (const [path, fields] of inScope) addJunction(db, path, fields);
		db.exec(`UPDATE concepts SET review_cid = 'current';
			UPDATE junction_notes SET reviewed_against_cid = 'old' WHERE vault_path = 'changed';
			INSERT INTO mappings (subject_id, predicate_id, object_id, source_path, source_hash)
			VALUES ('old:id', 'superseded_by', 'new:id', 'lineage.md', 'h')`);
		addConcept(db, 'other:id', 'Other', 'other');
		addJunction(db, 'outside', { subject_curie: 'other:id' });
		addJunction(db, 'unassigned', { subject_curie: null });
		addJunction(db, 'lost', { subject_curie: 'unknown:id' });
		addJunction(db, 'replaced', { subject_curie: 'old:id' });
		const documents = await checkEvidenceDocuments(db, path => {
			if (path === 'Error') throw new Error('lookup failed');
			return path === 'Gone' ? 'missing' : path === 'Loading' ? 'unknown' : 'present';
		}, undefined, ONTOLOGY);
		const rows = await evidenceCoverageByConcept(db, ONTOLOGY, documents);
		const excluded = await diagnoseExcludedJunctions(db, documents);
		const local = excluded.filter(link => link.subject_curie === control);
		expect(rows[0]).toMatchObject({ valid_count: 3, full_count: 2, partial_count: 1 });
		// The saved view must reconcile to the report, including noncanonical links.
		// Missing, unknown and superseded subjects cannot belong to this control.
		const resolve = jest.fn((path: string, _source: string) => {
			if (path === 'Error') throw new Error('lookup failed');
			return path === 'Gone' ? 'missing' as const : path === 'Loading' ? 'unknown' as const : 'present' as const;
		});
		const view = await evidenceForControl(db, control, resolve);
		expect(view?.summary).toEqual(rows[0]);
		expect(view?.links.map(link => [link.path, link.reason]).sort()).toEqual(inScope.map(([path, , reason]) => [path, reason]).sort());
		expect(view?.links.filter(link => link.reason).map(link => link.reason)).toEqual(local.map(link => link.reason));
		expect(view?.links.slice(0, 3).map(link => link.path)).toEqual(['approved', 'partial', 'web']);
		expect(resolve.mock.calls.map(([, source]) => source)).not.toContain('outside');
		const totals = new Map<string, number>();
		for (const { reason } of local) totals.set(reason, (totals.get(reason) ?? 0) + 1);
		expect(rows[0].valid_count + [...totals.values()].reduce((sum, count) => sum + count, 0)).toBe(inScope.length);
		expect(Object.fromEntries(excluded.map(link => [link.vault_path, link.reason]))).toEqual({
			...Object.fromEntries(inScope.filter(([, , reason]) => reason).map(([path, , reason]) => [path, reason])),
			unassigned: 'no-subject-identity', lost: 'subject-not-a-known-concept', replaced: 'subject-superseded',
		});
		expect((await evidenceCoverageByConcept(db, 'other', documents))[0].valid_count).toBe(1);
		const summary = await evidenceCoverageSummary(db, ONTOLOGY, documents);
		expect(summary.excluded_junctions).toBe(excluded.length);
		const report = renderEvidenceReport({
			ontologyId: ONTOLOGY, rows, excluded, summary, outsideFramework: documents.outsideFramework, limit: 1, generatedAt: '2026-12-13',
			status: { lastProjectedAt: '2026-12-13', mode: 'full', succeeded: true },
		});
		for (const [reason, total] of totals) expect(report).toContain(`| \`${reason}\` | ${total} |`);
		expect(report).not.toContain('[[outside]]');
		expect(report).toContain('1 link counts toward other');
		expect(report).toContain('Outside this framework');
		expect(report).toContain('No review decision yet. Open the link and review it.');
	});

	it('reports the inverted direction as a findable problem, not as zero coverage', async () => {
		// The GRC guide published `subject: [[MFA-Policy]]`, `object: [[AC-2]]`.
		// Read literally that says the policy has evidence, so the control gets
		// nothing. Without a diagnostic the team sees 0% and no reason why.
		addJunction(db, 'Evidence/inverted.md', {
			subject: '[[MFA-Policy]]',
			subject_curie: 'evidence:MFA-Policy',
			object: '[[AC-1]]',
		});
		expect(await conceptsWithoutValidEvidence(db, ONTOLOGY)).toHaveLength(1);
		expect((await diagnoseExcludedJunctions(db))[0].reason).toBe('subject-not-a-known-concept');
	});

	it('counts excluded junctions in the summary so a reader can ask about them', async () => {
		addJunction(db, 'Evidence/j1.md', { predicate: 'implements' });
		const summary = await evidenceCoverageSummary(db, ONTOLOGY);
		expect(summary.uncovered).toBe(1);
		expect(summary.excluded_junctions).toBe(1);
	});

	it('leaves valid junctions out of the exclusion report', async () => {
		addJunction(db, 'Evidence/good.md');
		expect(await diagnoseExcludedJunctions(db)).toHaveLength(0);
	});
});

describe('scoping', () => {
	let db: TestDb;
	beforeEach(async () => {
		db = createTestDb();
		await applyMigrations(db as any);
	});
	afterEach(() => db.close());

	it('does not leak concepts from another ontology into the report', async () => {
		addConcept(db, `${ONTOLOGY}:AC-1`);
		addConcept(db, 'cis-v8:1.1', '1.1', 'cis-v8');
		expect((await evidenceCoverageByConcept(db, ONTOLOGY)).map((r) => r.curie)).toEqual([`${ONTOLOGY}:AC-1`]);
	});

	it('returns an empty report for an ontology with no concepts rather than throwing', async () => {
		expect((await evidenceCoverageSummary(db, 'not-imported')).total_concepts).toBe(0);
	});
});
