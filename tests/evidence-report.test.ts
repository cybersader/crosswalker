/**
 * evidence-report.test.ts — the report must never let a reader mistake
 * "we don't know" for "everything is fine" (2026-08-21).
 *
 * The rendering is cosmetic; the honesty rules are not. Each test here pins one
 * way a plausible-looking report would mislead someone making a compliance
 * decision.
 */

import { renderEvidenceReport, type EvidenceReportInput } from '../src/views/evidence-report';
import type { EvidenceCoverageRow, ExcludedJunction } from '../src/tier2/evidence-coverage';
import type { ProjectionStatus } from '../src/tier2/projector';

const FRESH: ProjectionStatus = {
	lastProjectedAt: '2026-08-21T10:00:00.000Z',
	mode: 'full',
	succeeded: true,
};

function row(curie: string, state: 'covered' | 'partial' | 'uncovered'): EvidenceCoverageRow {
	const valid = state === 'uncovered' ? 0 : 1;
	return {
		curie,
		title: curie,
		vault_path: `Frameworks/NIST/${curie}.md`,
		valid_count: valid,
		full_count: state === 'covered' ? 1 : 0,
		partial_count: state === 'partial' ? 1 : 0,
		coverage_state: state,
	};
}

function input(over: Partial<EvidenceReportInput> = {}): EvidenceReportInput {
	const rows = over.rows ?? [row('AC-1', 'covered'), row('AC-2', 'uncovered')];
	return {
		ontologyId: 'nist-800-53',
		rows,
		excluded: [],
		status: FRESH,
		generatedAt: '2026-08-21T12:00:00.000Z',
		summary: {
			ontology_id: 'nist-800-53',
			total_concepts: rows.length,
			covered: rows.filter((r) => r.coverage_state === 'covered').length,
			partial: rows.filter((r) => r.coverage_state === 'partial').length,
			uncovered: rows.filter((r) => r.coverage_state === 'uncovered').length,
			excluded_junctions: 0,
			unbaselined_valid_junctions: 0,
		},
		...over,
	};
}

describe('coverage that rests on approvals nobody can check', () => {
	it('shows the smaller number beside the headline and what each control would drop to', () => {
		const md = renderEvidenceReport(input({ rows: [
			row('AC-1', 'covered'), { ...row('AC-2', 'covered'), checkable_state: 'uncovered' }, { ...row('AC-3', 'covered'), checkable_state: 'partial' },
		] }));
		expect(md).toContain('| Fully covered | 3 | 100% | 1 |\n| Partially covered | 0 | 0% | 1 |\n| No valid evidence | 0 | 0% | 1 |');
		expect(md).toContain('2 controls rely on approvals Crosswalker cannot check');
		expect(md.split('## Coverage that cannot be checked')[1]).toMatch(/AC-2.*\| Fully covered \| No valid evidence \|\n.*AC-3.*\| Fully covered \| Partially covered \|/);
	});

	it('adds nothing when every counted approval can be checked', () => {
		const md = renderEvidenceReport(input());
		expect(md).toContain('| | Controls | Share |\n');
		expect(md).not.toContain('cannot be checked');
	});
});

describe('links from other frameworks', () => {
	it('shows a rare problem even when hundreds of links share a different one', () => {
		const typos = Array.from({ length: 510 }, (_, n) => ({ ...link(`Typo-${n}.md`, []), reason: 'subject-not-a-known-concept' as const }));
		const md = renderEvidenceReport(input({ excluded: [...typos, { ...link('Zzz no ID.md', []), subject_curie: null, reason: 'no-subject-identity' }] }));
		const list = md.split('## Links that match no control')[1];
		expect(list).toContain('| `subject-not-a-known-concept` | 510 |');
		expect(list).toContain('10 more not listed');
		expect(list).toContain('Zzz no ID.md');
		expect(md).toContain('Every link that names a control in this framework counted');
	});

	const link = (path: string, frameworks: string[]): ExcludedJunction => ({
		vault_path: path, subject: 's', subject_curie: 'x:1', predicate: 'has_evidence', reason: 'expired', subject_baseline: 'match', change_kind: null, frameworks,
	});
	it('never counts them against this one, and sets links that match no control apart', () => {
		const md = renderEvidenceReport(input({ excluded: [link('Mine.md', ['nist-800-53']), link('Theirs.md', ['beta']), link('Nobody.md', [])] }));
		expect(md).toContain('1 evidence link was set aside');
		expect(md).toContain('1 evidence link does not match any imported control, so it counts nowhere');
		expect(md).not.toContain('Theirs.md');
		expect(md).toContain('- 1 link was set aside for beta. Run its report for the reasons.');
		expect(md.split('## Links that did not count')[1].split('## Links that match no control')[0]).not.toContain('Nobody.md');
		expect(md.split('## Links that match no control')[1]).toContain('Nobody.md');
	});
});

describe('wording that must not round, guess or hide', () => {
	const link = (over: Partial<ExcludedJunction>): ExcludedJunction => ({
		vault_path: 'L.md', subject: 's', subject_curie: 'AC-2', predicate: 'has_evidence', reason: 'expired', subject_baseline: 'match', change_kind: null, ...over,
	});
	it('never shows 100% while a control is missing, or 0% while one is covered', () => {
		const base = input();
		const share = (covered: number) => renderEvidenceReport(input({ summary: { ...base.summary, total_concepts: 4000, covered, uncovered: 4000 - covered } }));
		expect(share(3999)).toContain('| Fully covered | 3999 | 99.9% |\n| Partially covered | 0 | 0% |\n| No valid evidence | 1 | 0.1% |');
		expect(share(4000)).toContain('| Fully covered | 4000 | 100% |');
	});

	it('lists each date nobody can read once, with the control, the date as written and the format to use', () => {
		const bad = (vault_path: string, date_problem: string) => link({ vault_path, reason: 'unusable-date', date_problem, subject_baseline: 'changed' });
		const md = renderEvidenceReport(input({ excluded: [bad('A.md', 'expiry date “31. Dec 2099”'), bad('B.md', 'review date “a | b”'), link({ reason: 'expired' })] }));
		expect(md).toContain('> [!warning] 2 links do not count because of a date Crosswalker cannot use\n> Fix the date so Crosswalker can check the evidence again. See [[#Dates to fix]].');
		const [, part] = md.split('### Dates to fix\n');
		expect(part).toContain('write the date like 2026-12-31');
		expect(part).toContain('A review date later than tomorrow does not count, because that review has not happened yet.');
		expect(part).toMatch(/\| \[\[A\.md\]\] \| \S*AC-2 \| expiry date “31\. Dec 2099” \|\n\| \[\[B\.md\]\] \| \S*AC-2 \| review date “a \\\| b” \|/);
		expect(md.match(/\[\[A\.md\]\]/g)).toHaveLength(1);
		expect(md).toContain('### Other reasons (1)');
		expect(renderEvidenceReport(input({ excluded: [link({ reason: 'expired' })] }))).not.toContain('Dates to fix');
	});

	it('shows which gaps already have evidence waiting', () => {
		const md = renderEvidenceReport(input({ excluded: [link({ reason: 'not-approved' }), link({ reason: 'expired' })] }));
		expect(md).toMatch(/\| Control \| Links that did not count \|\n\|---\|---:\|\n\| .*AC-2.* \| 2 \|/);
	});

	it('warns about evidence it cannot check', () => {
		const md = renderEvidenceReport(input({ outsideVault: ['Mail.md'] }));
		expect(md).toContain('1 counted link points to a file, app or email address outside the vault');
		expect(md).toContain('- [[Mail.md]]');
	});
});

describe('the report states its own provenance', () => {
	it('says when it was generated', () => {
		expect(renderEvidenceReport(input())).toContain('2026-08-21T12:00:00.000Z');
	});

	it('says when the index behind it was last rebuilt', () => {
		// Without this a months-old index reads as current posture.
		expect(renderEvidenceReport(input())).toContain('2026-08-21T10:00:00.000Z');
	});

	it('admits when index freshness is unknown instead of implying it is fine', () => {
		const out = renderEvidenceReport(input({
			status: { lastProjectedAt: null, mode: 'unknown', succeeded: null },
		}));
		expect(out).toContain('freshness unknown');
		expect(out).toContain('[!warning]');
	});

	it('warns when the index was built from a partial pass', () => {
		// A partial pass may not have seen every note, so its numbers are not a
		// whole-vault statement and must not be presented as one.
		const out = renderEvidenceReport(input({
			status: { lastProjectedAt: '2026-08-21T10:00:00.000Z', mode: 'partial', succeeded: true },
		}));
		expect(out).toContain('partial');
		expect(out).toContain('[!warning]');
	});

	it('warns when the last rebuild reported errors', () => {
		const out = renderEvidenceReport(input({
			status: { lastProjectedAt: '2026-08-21T10:00:00.000Z', mode: 'full', succeeded: false },
		}));
		expect(out).toContain('errors');
		expect(out).toContain('[!warning]');
	});

	it('does not cry wolf on a clean full rebuild', () => {
		expect(renderEvidenceReport(input())).toContain('[!note] Index freshness');
	});
});

describe('the report cannot hide a gap', () => {
	it('lists a control that has no evidence', () => {
		const out = renderEvidenceReport(input());
		expect(out).toContain('Controls with no valid evidence');
		expect(out).toContain('AC-2');
	});

	it('states plainly when there are no gaps rather than showing an empty table', () => {
		const out = renderEvidenceReport(input({ rows: [row('AC-1', 'covered')] }));
		expect(out).toContain('Every control has at least one valid evidence link.');
	});

	it('keeps partial coverage out of the covered count', () => {
		const out = renderEvidenceReport(input({ rows: [row('AC-1', 'partial')] }));
		expect(out).toContain('| Fully covered | 0 |');
		expect(out).toContain('| Partially covered | 1 |');
	});

	it('distinguishes an empty ontology from a fully uncovered one', () => {
		// A table of zeroes is ambiguous: nothing imported, or nothing covered?
		const out = renderEvidenceReport(input({
			rows: [],
			summary: {
				ontology_id: 'nist-800-53', total_concepts: 0, covered: 0,
				partial: 0, uncovered: 0, excluded_junctions: 0,
			},
		}));
		expect(out).toContain('not that nothing is covered');
	});
});

describe('set-aside links are surfaced, not buried', () => {
	const excluded: ExcludedJunction[] = [{
		vault_path: 'Evidence/j1.md',
		subject: '[[MFA-Policy]]',
		subject_curie: 'evidence:MFA-Policy',
		predicate: 'has_evidence',
		reason: 'subject-not-a-known-concept',
		subject_baseline: 'subject-absent',
		change_kind: null,
	}];

	it('flags the count next to the summary a reader would otherwise trust', () => {
		const out = renderEvidenceReport(input({
			excluded,
			summary: { ...input().summary, excluded_junctions: 1 },
		}));
		expect(out).toContain('1 evidence link was set aside');
		expect(out).toContain('[!important]');
	});

	it('explains each reason as something to fix', () => {
		const out = renderEvidenceReport(input({ excluded }));
		expect(out).toContain('subject-not-a-known-concept');
		expect(out).toContain('the wrong way round');
	});

	it('bounds examples by reason across changed and ordinary rows and puts actionable links first', () => {
		const backlog = Array.from({length: 502}, (_, i): ExcludedJunction => ({
			...excluded[0], vault_path: `pending-${i}.md`, reason: 'not-approved',
			subject_baseline: i < 2 ? 'changed' : 'match', change_kind: i < 2 ? 'scope' : null,
		}));
		const md = renderEvidenceReport(input({ excluded: [
			...backlog,
			{ ...excluded[0], vault_path: 'missing.md', reason: 'evidence-missing' },
			{ ...excluded[0], vault_path: 'review.md', reason: 'no-review-decision' },
			{ ...excluded[0], vault_path: 'changed-review.md', reason: 'no-review-decision', subject_baseline: 'changed', change_kind: 'housekeeping' },
		] }));
		expect(md).toContain('| `not-approved` | 502 |');
		expect(md).toContain('2 more not listed. Fix the listed links and run the report again.');
		expect(md.match(/pending-\d+\.md/g)).toHaveLength(500);
		expect(md.indexOf('review.md')).toBeLessThan(md.indexOf('pending-'));
		expect(md.indexOf('changed-review.md')).toBeLessThan(md.indexOf('pending-'));
		expect(md.indexOf('missing.md')).toBeLessThan(md.indexOf('pending-'));
	});

	it('separates local, other and unknown damage, escapes identifiers and bounds unreadable rows', () => {
		const md = renderEvidenceReport(input({ limit: 2, unreadableLinks: [
			{ vault_path: 'damaged.md', subject_curie: 'AC-1', fields: ['subject'] },
			{ vault_path: 'other.md', subject_curie: 'outside|id', fields: [] },
			{ vault_path: 'unknown.md', subject_curie: null, fields: [] },
		] }));
		const top = md.split('## Summary')[0];
		expect(top).toContain('Coverage may be understated for: AC-1.');
		expect(top).toContain('1 damaged link points outside this framework.');
		expect(top).toContain('could not identify every affected control');
		expect(md).toContain('outside\\|id');
		expect(md).not.toContain('unknown.md');
		expect(md).toContain('1 more not listed. Fix the listed links and run the report again.');
	});

	it('says so explicitly when nothing was set aside', () => {
		expect(renderEvidenceReport(input())).toContain('Every link that names a control in this framework counted');
	});
});

describe('rendering safety', () => {
	it('truncates loudly rather than silently dropping controls', () => {
		const rows = Array.from({ length: 5 }, (_, i) => row(`AC-${i}`, 'uncovered'));
		const out = renderEvidenceReport(input({
			rows,
			limit: 2,
			summary: { ...input().summary, total_concepts: 5, covered: 0, partial: 0, uncovered: 5 },
		}));
		expect(out).toContain('3 more not listed');
	});

	it('counts all web-only controls but applies the section limit to controls, not links', () => {
		const rows = ['AC-1', 'AC-2', 'AC-3'].map(id => ({
			...row(id, 'covered'), valid_count: 2, full_count: 2,
			web_only_links: [
				{ vault_path: `Evidence/${id}-a.md`, site: 'policy.example' },
				{ vault_path: `Evidence/${id}-b.md`, site: 'policy.example' },
			],
		}));
		const out = renderEvidenceReport(input({ rows, limit: 1 }));
		expect(out).toContain('3 controls with coverage rely only on web links.');
		expect(out).toContain('[[Evidence/AC-1-a.md]]; [[Evidence/AC-1-b.md]] | `policy.example` |');
		expect(out).not.toContain('AC-2');
		expect(out).toContain('2 more not listed (showing the first 1).');
	});

	it('escapes a pipe in a path so one bad name cannot break the table', () => {
		const bad = { ...row('AC-1', 'uncovered'), vault_path: 'Frameworks/a|b.md' };
		expect(renderEvidenceReport(input({ rows: [bad] }))).toContain('a\\|b.md');
	});

	it('marks the note as generated and disposable', () => {
		const out = renderEvidenceReport(input());
		expect(out).toContain('crosswalker_generated: true');
		expect(out).toContain('will be lost');
	});
});

describe('the report never turns "we cannot tell" into "it is fine"', () => {
	const unbaselined = [
		{
			vault_path: 'Evidence/Junctions/AC-1--has_evidence--MFA policy.md',
			subject: '[[AC-1]]',
			subject_curie: 'nist-800-53:AC-1',
			baseline: 'unrecorded' as const,
		},
	];

	function withGap(): EvidenceReportInput {
		const base = input({ unbaselined });
		return { ...base, summary: { ...base.summary, unbaselined_valid_junctions: 1 } };
	}

	it('A4: names the section and says CANNOT TELL', () => {
		const md = renderEvidenceReport(withGap());
		expect(md).toContain('Links with no review baseline');
		expect(md).toContain('cannot tell');
	});

	it('A4: never claims the subjects are unchanged, verified, current, or up to date', () => {
		// The whole hazard of reporting an unmeasured fact is that the reassuring
		// word is the natural one to reach for. This pins that none is reachable.
		const md = renderEvidenceReport(withGap()).toLowerCase();
		for (const forbidden of ['unchanged', 'verified', 'up to date']) {
			expect(md).not.toContain(forbidden);
		}
	});

	it('places the count beside the percentages, not three sections below them', () => {
		const md = renderEvidenceReport(withGap());
		expect(md.indexOf('no recorded review baseline')).toBeLessThan(md.indexOf('## Controls with no valid evidence'));
	});

	it('says so plainly when every counted link does have a baseline', () => {
		const md = renderEvidenceReport(input({ unbaselined: [] }));
		expect(md).toContain('Every counted link records the control state it was approved against.');
	});

	it('renders no baseline section at all when the caller did not query one', () => {
		// Silence rather than a fabricated zero: a caller that asked no question
		// must not have an answer invented for it.
		expect(renderEvidenceReport(input())).not.toContain('Links with no review baseline');
	});

	it('tells the reader what to do about each kind of gap', () => {
		const md = renderEvidenceReport(withGap());
		expect(md).toContain('Re-approve this link to record the baseline.');
	});

	it('groups every changed link once in wording, scope, housekeeping order with counts', () => {
		const changed: ExcludedJunction[] = [
			{
				vault_path: 'Evidence/wording.md', subject: '[[AC-1]]', subject_curie: 'nist:AC-1',
				predicate: 'has_evidence', reason: 'subject-changed', subject_baseline: 'changed', change_kind: 'wording',
			},
			{
				vault_path: 'Evidence/scope.md', subject: '[[AC-2]]', subject_curie: 'nist:AC-2',
				predicate: 'has_evidence', reason: 'expired', subject_baseline: 'changed', change_kind: 'scope',
			},
			{
				vault_path: 'Evidence/housekeeping.md', subject: '[[AC-3]]', subject_curie: 'nist:AC-3',
				predicate: 'has_evidence', reason: 'subject-changed', subject_baseline: 'changed', change_kind: 'housekeeping',
			},
			{
				vault_path: 'Evidence/proposed.md', subject: '[[AC-4]]', subject_curie: 'nist:AC-4',
				predicate: 'has_evidence', reason: 'not-approved', subject_baseline: 'match', change_kind: null,
			},
		];
		const md = renderEvidenceReport(input({ excluded: changed }));
		const wording = md.indexOf('### Wording changes (1)');
		const scope = md.indexOf('### Scope changes (1)');
		const housekeeping = md.indexOf('### Housekeeping changes (1)');
		expect(wording).toBeGreaterThan(-1);
		expect(wording).toBeLessThan(scope);
		expect(scope).toBeLessThan(housekeeping);
		for (const path of ['Evidence/wording.md', 'Evidence/scope.md', 'Evidence/housekeeping.md']) {
			expect(md.split(path)).toHaveLength(2);
		}
		expect(md).toContain('| Link | Subject baseline | Change kind | Primary exclusion | What it means |');
		expect(md).toContain('Maintenance: record selected housekeeping changes as baseline');
		expect(md).toContain('### Other reasons (1)');
		expect(md).toContain('Evidence/proposed.md');
	});

	it('never offers to dismiss a change on a link approved for a different control', () => {
		const md = renderEvidenceReport(input({ excluded: [{
			vault_path: 'Evidence/moved.md', subject: '[[AC-2]]', subject_curie: 'nist:AC-2',
			predicate: 'has_evidence', reason: 'different-control-reviewed', subject_baseline: 'changed', change_kind: 'housekeeping', different_control: true,
		}, {
			vault_path: 'Evidence/none.md', subject: '[[AC-2]]', subject_curie: 'nist:AC-2',
			predicate: 'has_evidence', reason: 'coverage-not-asserted', subject_baseline: 'changed', change_kind: 'housekeeping', different_control: true,
		}] }));
		expect(md).toContain('turn on **Approve again**');
		expect(md).toContain('This link was approved for a different control and now points at this one.');
		expect(md).not.toContain('Housekeeping changes');
		expect(md).not.toContain('record selected housekeeping changes as baseline');
	});

	it('explains a content-invalidated link as a re-review, not as a broken link', () => {
		const excluded: ExcludedJunction[] = [{
			vault_path: 'Evidence/Junctions/AC-1--has_evidence--MFA policy.md',
			subject: '[[AC-1]]',
			subject_curie: 'nist-800-53:AC-1',
			predicate: 'has_evidence',
			reason: 'subject-changed',
			subject_baseline: 'changed',
			change_kind: 'wording',
		}];
		const md = renderEvidenceReport(input({ excluded }));
		expect(md).toContain('`subject-changed`');
		expect(md).toContain('The control changed after this link was approved.');
	});
});
