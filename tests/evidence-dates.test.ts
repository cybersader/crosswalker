/**
 * What counts as a date on an evidence link. One answer for the report, the
 * evidence view and the count after a refresh.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';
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

/**
 * The module runs in a process of its own per time zone, because a process reads
 * its zone once. Each row: the dates, and the exact moment they stop counting.
 */
describe('when evidence stops counting, on the reader\'s own calendar', () => {
	const code = ts.transpileModule(readFileSync(join(__dirname, '../src/tier2/evidence-dates.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
	const run = (zone: string, rows: unknown): unknown => JSON.parse(execFileSync(process.execPath, ['-e', `${code}
		console.log(JSON.stringify(${JSON.stringify(rows)}.map(([expires, reviewed, end]) => {
			const at = (offset) => evidenceClock(new Date(Date.parse(end) + offset));
			const reason = (offset) => evidenceDateVerdict(expires, reviewed, at(offset))?.reason ?? 'counts';
			return [reason(-1), reason(0), new Date(nextDateChange(expires, reviewed, at(-1))).toISOString(), at(0).today];
		})));`], { env: { ...process.env, TZ: zone }, encoding: 'utf8' }));

	it.each<[string, string, Array<[string | null, string | null, string]>]>([
		['Pacific/Kiritimati', 'fourteen hours ahead, at the end of a year', [['2026-12-31', null, '2026-12-31T10:00:00.000Z'], [null, '2026-07-04', '2026-12-31T10:00:00.000Z']]],
		['Pacific/Pago_Pago', 'eleven hours behind, at the end of a year', [['2026-12-31', null, '2027-01-01T11:00:00.000Z'], [null, '2026-07-04', '2027-01-01T11:00:00.000Z']]],
		['Asia/Kolkata', 'half an hour off, with a review late the day before elsewhere', [['2026-12-31', null, '2026-12-31T18:30:00.000Z'], [null, '2026-07-01T23:30:00-07:00', '2026-12-29T18:30:00.000Z']]],
		['America/New_York', 'a day of 25 hours, one of 23, and a review across both', [['2026-11-01', null, '2026-11-02T05:00:00.000Z'], ['2027-03-14', null, '2027-03-15T04:00:00.000Z'], [null, '2026-09-20', '2027-03-20T04:00:00.000Z'], ['2026-12-31T17:00', null, '2026-12-31T22:00:00.000Z']]],
		['America/Havana', 'a midnight that the clock skips', [['2027-03-13', null, '2027-03-14T05:00:00.000Z']]],
		['UTC', 'the date Crosswalker used to end a day early', [['2026-12-31', null, '2027-01-01T00:00:00.000Z']]],
	])('%s: %s', (zone, _why, rows) => {
		const moments: typeof rows = [['2026-12-31T17:00:00+05:30', null, '2026-12-31T11:30:00.000Z'], ['2026-12-31T00:00:00Z', null, '2026-12-31T00:00:00.000Z']];
		expect(run(zone, [...rows, ...moments])).toEqual([...rows, ...moments].map(([expires, , end]) => ['counts', expires ? 'expired' : 'stale', end, expect.any(String)]));
	});

	it('takes the day from the reader, not from UTC', () => {
		const rows = [['2026-12-31', null, '2026-12-31T10:00:00.000Z']];
		expect([(run('Pacific/Kiritimati', rows) as string[][])[0][3], (run('Pacific/Pago_Pago', [[...rows[0].slice(0, 2), '2027-01-01T11:00:00.000Z']]) as string[][])[0][3]]).toEqual(['2027-01-01', '2027-01-01']);
	});

	it('gives one reason: a passed deadline, then a date nobody can read, then an old review', () => {
		expect(verdict('2026-12-28', 'soon')).toEqual({ reason: 'expired' });
		expect(verdict('soon', '2020-01-01')).toEqual({ reason: 'unusable-date', problem: 'expiry date “soon”' });
		expect(verdict('2026-12-29', '2026-07-02')).toBeNull();
		expect(verdict('2026-12-29', '2026-07-01')).toEqual({ reason: 'stale' });
	});
});
