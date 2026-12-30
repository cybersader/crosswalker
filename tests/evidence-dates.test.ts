/**
 * What counts as a date on an evidence link. One answer for the report, the
 * evidence view and the count after a refresh.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evidenceClock, evidenceDateText, evidenceDateVerdict, parseEvidenceDate } from '../src/tier2/evidence-dates';
import { validateTier1Frontmatter } from '../src/validation/validator';

const NOON = evidenceClock(new Date(2026, 11, 29, 12));
const verdict = (expires: unknown, reviewed?: unknown, clock = NOON) => evidenceDateVerdict(evidenceDateText(expires), evidenceDateText(reviewed), clock);

describe('which dates can be read', () => {
	it.each(['2999-12-31', '2996-02-29', ' 2999-12-31 ', '2999-12-31T17:00', '2999-12-31 17:00:30.5', '2999-12-31T17:00:00Z', '2999-12-31t17:00:00z', '2999-12-31T17:00:00+05:30', '2999-12-31T17:00:00-0800', new Date('2999-12-31')])('reads %s', (value) => {
		expect(verdict(value)).toBeNull();
	});

	it.each([
		'31 Dec 2999', '12/31/2999', '2999/12/31', '2999-1-5', '2999-12', '2999', 2999, 29991231, 32503680000000, true,
		'2999-02-30', '2999-02-29', '2999-13-01', '2999-00-10', '2999-12-31T24:00', '2999-12-31T9:00', '2999-12-31T17:00+25:00', '2999-12-31 or later',
		'TBD', 'never', '-', ['2999-12-31'], { date: '2999-12-31' }, new Date('nonsense'),
	])('does not read %p, and shows it as it was written', (value) => {
		const problem = verdict(value)!.problem;
		expect(problem).toBe(`expiry date “${typeof value === 'string' ? value : value instanceof Date ? 'Invalid Date' : JSON.stringify(value)}”`);
		expect(verdict(undefined, value)!.problem).toBe(problem.replace('expiry', 'review'));
	});

	it.each([undefined, null, '', '   ', []])('takes %p as no date at all', (value) => {
		expect(evidenceDateText(value)).toBeNull();
		expect(verdict(value, value)).toBeNull();
	});

	it('does not accept a review that has not happened, with a day for a reviewer further east', () => {
		expect(verdict(null, '2026-12-29')).toBeNull();
		expect(verdict(null, '2026-12-30')).toBeNull();
		expect(verdict(null, '2026-12-31')).toEqual({ reason: 'unusable-date', problem: 'review date “2026-12-31”, which is in the future' });
	});

	it('reads what the note schema allows, and the schema allows what the report asks people to write', () => {
		const schema = JSON.parse(readFileSync(join(__dirname, '../spec/tier1.schema.json'), 'utf8'));
		const note = schema.examples.find((example: { kind?: string }) => example.kind === 'junction-note');
		const valid = (value: unknown) => validateTier1Frontmatter({ ...note, expires_at: value, review_date: value }).valid;
		for (const value of ['2026-12-31', '2026-12-31T17:00', '2026-12-31T17:00:00', '2026-12-31T17:00:00Z', '2026-12-31T17:00:00+05:30']) {
			expect([value, valid(value), parseEvidenceDate(value) !== null]).toEqual([value, true, true]);
		}
		for (const value of ['31 Dec 2026', '2026-1-5', '2026-02-30', 20261231, ['2026-12-31']]) expect([value, valid(value)]).toEqual([value, false]);
	});
});
