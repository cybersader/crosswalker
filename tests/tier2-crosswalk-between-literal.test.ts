/**
 * Issue 212: a crosswalk lookup names two frameworks, and each name must match
 * literally. SQL LIKE read `_` as "any one character" and `%` as "anything", and
 * ignored letter case, so mappings of a differently named framework leaked in.
 * Invented frameworks only.
 */
import { applyMigrations } from '../src/tier2/migrations';
import { crosswalkBetween } from '../src/tier2/queries';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { DatabaseSync } = require('node:sqlite');

interface ExecOptions { sql: string; bind?: Record<string, unknown>; rowMode?: 'array'; returnValue?: 'resultRows' }
interface TestDb { exec(input: string | ExecOptions): unknown[][] | void; close(): void; seen: ExecOptions[] }

function createTestDb(): TestDb {
	const sqlite = new DatabaseSync(':memory:');
	const seen: ExecOptions[] = [];
	return {
		seen,
		exec(input) {
			if (typeof input === 'string') { sqlite.exec(input); return; }
			seen.push(input);
			const statement = sqlite.prepare(input.sql);
			if (input.rowMode === 'array') statement.setReturnArrays(true);
			const bind = input.bind ?? {};
			const args = Object.keys(bind).length > 0 ? [bind] : [];
			if (input.returnValue === 'resultRows') return statement.all(...args);
			statement.run(...args);
		},
		close: () => sqlite.close(),
	};
}

const PREDICATE = 'is_equivalent_to';
// Each differs from the one asked for only where LIKE was not literal, or by extending it.
const LOOKALIKES: Array<[asked: string, others: string[]]> = [
	['policy_a', ['policyxa', 'policy-a', 'POLICY_A', 'policy_a2', 'my_policy_a', 'policy_a;x']],
	['policy%a', ['policy-long-a', 'policya', 'policy_a']],
];

describe('crosswalkBetween matches framework names literally', () => {
	let db: TestDb;
	let next = 0;
	const add = (subject: string, object: string, predicate = PREDICATE): void => {
		next++;
		db.exec({
			sql: `INSERT INTO mappings (subject_id, predicate_id, object_id, source_path, source_hash)
				VALUES ($s, $p, $o, $path, $hash)`,
			bind: { $s: subject, $p: predicate, $o: object, $path: `Mappings/${next}.md`, $hash: `h${next}` },
		});
	};

	beforeEach(async () => { db = createTestDb(); await applyMigrations(db as never); });
	afterEach(() => db.close());

	for (const [asked, others] of LOOKALIKES) {
		for (const filter of [undefined, PREDICATE]) {
			const label = filter ? 'with a relationship filter' : 'without a relationship filter';

			it(`returns only ${asked} as the source, ${label}`, async () => {
				for (const name of [asked, ...others]) add(`${name}:A-1`, 'target:T-1');
				const rows = await crosswalkBetween(db as never, asked, 'target', filter);
				expect(rows.map((r) => r.subject_id)).toEqual([`${asked}:A-1`]);
			});

			it(`returns only ${asked} as the destination, ${label}`, async () => {
				for (const name of [asked, ...others]) add('origin:S-1', `${name}:A-1`);
				const rows = await crosswalkBetween(db as never, 'origin', asked, filter);
				expect(rows.map((r) => r.object_id)).toEqual([`${asked}:A-1`]);
			});
		}
	}

	it('keeps every id of the pair, whatever follows the colon, and still applies the filter', async () => {
		const locals = ['', '0', 'A:B', 'z', '~', '\u00e9', '\u{1F600}'];
		for (const local of locals) add(`policy_a:${local}`, `policy_b:${local}`);
		add('policy_a:other', 'policy_b:other', 'is_broader_than');
		expect(await crosswalkBetween(db as never, 'policy_a', 'policy_b')).toHaveLength(locals.length + 1);
		expect(await crosswalkBetween(db as never, 'policy_a', 'policy_b', PREDICATE)).toHaveLength(locals.length);
	});

	it.each([[undefined], [PREDICATE]])('searches an index for the framework instead of reading every mapping (filter %s)', async (filter) => {
		add('policy_a:A-1', 'policy_b:B-1');
		db.seen.length = 0;
		await crosswalkBetween(db as never, 'policy_a', 'policy_b', filter);
		const plan = db.exec({
			...db.seen[0], sql: `EXPLAIN QUERY PLAN ${db.seen[0].sql}`,
		}) as unknown[][];
		const text = plan.map((row) => String(row[3])).join('\n');
		expect(text).toMatch(/SEARCH mappings USING INDEX \S+ \(.*(subject_id|object_id)>\? AND (subject_id|object_id)<\?/);
		expect(text).not.toContain('SCAN');
	});
});
