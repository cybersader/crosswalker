/**
 * git-summary.test.ts — Tests for deterministic Execution Record Git commit
 * message formatting, non-succeeded refusal defaults, and honest unsigned
 * run-history wording.
 */

import type { ExecutionRecord } from '../../../src/audit/contracts';
import {
	buildExecutionGitCommitSummary,
	formatExecutionGitCommitMessage,
} from '../../../src/audit/attestation';

import importSucceededFixture from '../fixtures/execution-import-succeeded.json';
import importPartialFixture from '../fixtures/execution-import-partial.json';
import cancelledNotReachedFixture from '../fixtures/execution-cancelled-not-reached.json';
import stackParentFixture from '../fixtures/execution-stack-parent.json';
import stackChildFixture from '../fixtures/execution-stack-child.json';

const MIDDLE_DOT_RE = /[·•∙]/;

describe('Git commit summary consumer', () => {
	it('produces deterministic commit messages with execution, recipe, input, output, and validation summaries', () => {
		const record = importSucceededFixture as unknown as ExecutionRecord;

		const first = formatExecutionGitCommitMessage(record);
		const second = formatExecutionGitCommitMessage(record);
		expect(first).toBe(second);
		expect(first).not.toMatch(MIDDLE_DOT_RE);

		const summary = buildExecutionGitCommitSummary(record);
		expect(summary.subject).toBe(
			'crosswalker(import): succeeded exec-019b0a12-4c7d-7a8e-9f10-2b3c4d5e6f70 (2 outputs)',
		);
		expect(summary.subject).not.toContain('\n');
		expect(summary.attested).toBe(false);
		expect(summary.output_counts).toEqual({
			state: 'recorded',
			total: 2,
			created: 1,
			updated: 0,
			kept: 1,
			deleted: 0,
		});

		// Honest unsigned run history / version history wording (never claims cryptographic auth)
		expect(summary.body).toContain('unsigned run history');
		expect(summary.body).toContain('version history');
		expect(summary.body).toContain('not cryptographically authenticated');

		// Required structured fields
		expect(summary.body).toContain(`Execution-ID: ${record.execution_id}`);
		expect(summary.body).toContain('Operation: import');
		expect(summary.body).toContain('Status: succeeded');
		expect(summary.body).toContain(`Recipe-ID: ${record.recipe!.id}`);
		expect(summary.body).toContain(`Recipe-Document-Digest: ${record.recipe!.recipe_document_digest}`);
		expect(summary.body).toContain(record.inputs[0].sha256);
		expect(summary.body).toContain('Outputs: total=2, created=1, updated=0, kept=1, deleted=0');
		expect(summary.body).toContain('Validation: status=passed, checked=2, passed=2, failed=0');
	});

	it('refuses partial, cancelled, and failed Execution Records by default', () => {
		const partial = importPartialFixture as unknown as ExecutionRecord;
		const cancelled = cancelledNotReachedFixture as unknown as ExecutionRecord;
		const failed: ExecutionRecord = {
			...cancelled,
			status: 'failed',
		};

		expect(() => formatExecutionGitCommitMessage(partial)).toThrow(/allowNonSucceeded/);
		expect(() => formatExecutionGitCommitMessage(cancelled)).toThrow(/allowNonSucceeded/);
		expect(() => formatExecutionGitCommitMessage(failed)).toThrow(/allowNonSucceeded/);
	});

	it('formats partial and cancelled (not_reached) records when allowNonSucceeded is explicitly enabled', () => {
		const partial = importPartialFixture as unknown as ExecutionRecord;
		const partialSummary = buildExecutionGitCommitSummary(partial, { allowNonSucceeded: true });
		expect(partialSummary.subject).toContain('partial');
		expect(partialSummary.output_counts).toEqual({
			state: 'recorded',
			total: 2,
			created: 0,
			updated: 1,
			kept: 0,
			deleted: 1,
		});
		expect(partialSummary.body).toContain('Outputs: total=2, created=0, updated=1, kept=0, deleted=1');

		const cancelled = cancelledNotReachedFixture as unknown as ExecutionRecord;
		const cancelledSummary = buildExecutionGitCommitSummary(cancelled, { allowNonSucceeded: true });
		expect(cancelledSummary.subject).toContain('outputs not reached');
		expect(cancelledSummary.output_counts.state).toBe('not_reached');
		expect(cancelledSummary.body).toContain('Outputs: not_reached');
		expect(cancelledSummary.message).not.toMatch(MIDDLE_DOT_RE);
	});

	it('summarizes stack parent and child executions including parent_execution_id and mapping_set digests', () => {
		const parent = stackParentFixture as unknown as ExecutionRecord;
		const child = stackChildFixture as unknown as ExecutionRecord;

		const parentMsg = formatExecutionGitCommitMessage(parent);
		expect(parentMsg).toContain('crosswalker(stack-build): succeeded');
		expect(parentMsg).toContain('target=isolated-zip');

		const childMsg = formatExecutionGitCommitMessage(child, { attested: true, subjectPrefix: 'audit-sync' });
		expect(childMsg).toContain('audit-sync(crosswalk-import): succeeded');
		expect(childMsg).toContain(`Parent-Execution-ID: ${parent.execution_id}`);
		expect(childMsg).toContain(`Mapping-Set-Membership-Digest: ${child.mapping_set!.membership_digest}`);
		expect(childMsg).toContain('verify detached Package Manifest signature independently');
		expect(childMsg).not.toMatch(MIDDLE_DOT_RE);
	});

	it('rejects schema-invalid Execution Records', () => {
		const invalid = { ...importSucceededFixture, execution_id: 'not-valid' } as unknown as ExecutionRecord;
		expect(() => formatExecutionGitCommitMessage(invalid)).toThrow(/invalid ExecutionRecord/i);
	});
});
