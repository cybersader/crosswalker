/**
 * CLI (`cw`) behavior tests for Fix 1 (issue #342) and Fix 2 (issue #343):
 * - Passing Crosswalker's own `.mapping-table.tsv` or `.removed-reviews.tsv`
 *   (including copies renamed to `.sssom.tsv` or `.tsv`) to `cw import` or `cw replay`
 *   is refused by content before anything is written to the vault.
 * - Exporting mappings with `cw export --format sssom` and importing them back with
 *   `cw import` preserves `sssom_predicate`, `curie_map` and `mapping_set_version`.
 * - Refreshing with `cw import --set <id> --skip-existing` keeps existing notes untouched,
 *   reports changed requirements separately from tracking-only differences and notes with
 *   no fingerprint, sorts and bounds the list at 20, and says how to bring them up to date.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as yaml from 'js-yaml';
import { runCli } from '../../cli/crosswalker';
import { MAPPING_TABLE_FORMAT, serializeMappingTable } from '../../src/mappings/mapping-table';
import { REMOVED_REVIEWS_FORMAT, serializeRemovedReviews } from '../../src/mappings/removed-reviews';
import { captureIo, installByteFile, readTree, tempDir } from './helpers';

installByteFile();

function makeMappingTableText(): string {
	return serializeMappingTable(
		{
			mapping_set_id: 'https://example.invalid/sets/alpha-to-beta',
			crosswalker_format: MAPPING_TABLE_FORMAT,
			import_set: 'iset-abc123',
			source_framework: 'alpha',
			target_framework: 'beta',
		},
		[
			{
				row_id: 'm-0000000000000001',
				subject_id: 'alpha:A-1',
				predicate_id: 'is_equivalent_to',
				object_id: 'beta:B-1',
				sssom_predicate: 'skos:exactMatch',
				mapping_justification: 'semapv:ManualMappingCuration',
				confidence: '0.9',
			},
		],
	);
}

function makeRemovedReviewsText(): string {
	return serializeRemovedReviews(
		{
			crosswalker_format: REMOVED_REVIEWS_FORMAT,
			import_set: 'iset-abc123',
			mapping_set_id: 'https://example.invalid/sets/alpha-to-beta',
			source_framework: 'alpha',
			target_framework: 'beta',
		},
		[
			{
				row_id: 'm-0000000000000002',
				subject_id: 'alpha:A-2',
				predicate_id: 'is_approximate_to',
				object_id: 'beta:B-2',
				sssom_predicate: 'skos:closeMatch',
				review_status: 'approved',
				removed_on: '2026-12-29',
				removed_from: 'https://example.invalid/sets/alpha-to-beta',
			},
		],
	);
}

function writeCsv(dir: string, name: string, rows: Array<{ id: string; title: string; description: string; owner: string }>): string {
	const filePath = path.join(dir, name);
	const lines = [
		'Control ID,Title,Description,Owner',
		...rows.map((r) => `${r.id},"${r.title}","${r.description}","${r.owner}"`),
	];
	fs.writeFileSync(filePath, `${lines.join('\n')}\n`, 'utf8');
	return filePath;
}

describe('cw import refuses Crosswalker internal mapping files by content (issue #342)', () => {
	it.each([
		{ label: 'mapping table with .mapping-table.tsv name', fileName: 'alpha-to-beta.mapping-table.tsv', content: makeMappingTableText(), expected: 'Crosswalker\'s own stored mapping table' },
		{ label: 'mapping table renamed to .sssom.tsv', fileName: 'renamed.sssom.tsv', content: makeMappingTableText(), expected: 'Crosswalker\'s own stored mapping table' },
		{ label: 'mapping table renamed to plain .tsv', fileName: 'copied.tsv', content: makeMappingTableText(), expected: 'Crosswalker\'s own stored mapping table' },
		{ label: 'removed-reviews file renamed to .sssom.tsv', fileName: 'archive.sssom.tsv', content: makeRemovedReviewsText(), expected: 'removed mapping reviews file' },
	])('refuses $label before writing anything to the vault', async ({ fileName, content, expected }) => {
		const work = tempDir('cw-refuse-internal-mapping-');
		const vault = path.join(work, 'vault');
		fs.mkdirSync(vault, { recursive: true });
		const sourcePath = path.join(work, fileName);
		fs.writeFileSync(sourcePath, content, 'utf8');

		const cap = captureIo();
		const code = await runCli(['import', '--vault', vault, '--source', sourcePath], cap.io);
		expect(code).toBe(1);
		expect(cap.err.join('\n')).toContain(expected);
		// Nothing written anywhere in the vault, including hidden folders.
		expect(fs.readdirSync(vault)).toEqual([]);
	});

	it('round-trips a Crosswalker SSSOM export through cw import with original predicates and header intact', async () => {
		const work = tempDir('cw-sssom-roundtrip-');
		const vault1 = path.join(work, 'vault1');
		const vault2 = path.join(work, 'vault2');
		fs.mkdirSync(vault1, { recursive: true });
		fs.mkdirSync(vault2, { recursive: true });

		// Use no-space header comments to exercise that fix end-to-end too.
		const sourcePath = path.join(work, 'alpha-to-beta.sssom.tsv');
		fs.writeFileSync(sourcePath, [
			'#curie_map:',
			'#  alpha: https://example.invalid/alpha/',
			'#  beta: https://example.invalid/beta/',
			'#  skos: http://www.w3.org/2004/02/skos/core#',
			'#mapping_set_id: https://example.invalid/sets/alpha-to-beta',
			'#mapping_set_version: 1.4',
			'#license: https://creativecommons.org/publicdomain/zero/1.0/',
			'#subject_source: alpha',
			'#object_source: beta',
			'subject_id\tpredicate_id\tobject_id\tmapping_justification\tconfidence',
			'alpha:A-1\tskos:exactMatch\tbeta:B-1\tsemapv:ManualMappingCuration\t0.9',
			'alpha:A-2\tskos:narrowMatch\tbeta:B-2\tsemapv:ManualMappingCuration\t0.75',
		].join('\n'), 'utf8');

		const imp1 = captureIo();
		expect(await runCli(['import', '--vault', vault1, '--source', sourcePath, '--deterministic'], imp1.io)).toBe(0);

		const exportedPath = path.join(work, 'exported.sssom.tsv');
		const exp = captureIo();
		expect(await runCli([
			'export', '--vault', vault1, '--folder', '_crosswalker/mappings/alpha-to-beta', '--format', 'sssom', '--out', exportedPath,
		], exp.io)).toBe(0);

		const imp2 = captureIo();
		expect(await runCli(['import', '--vault', vault2, '--source', exportedPath, '--deterministic'], imp2.io)).toBe(0);

		const files = readTree(vault2);
		const notes = [...files.entries()]
			.filter(([p]) => p.startsWith('_crosswalker/mappings/alpha-to-beta/') && p.endsWith('.md'))
			.map(([, buf]) => yaml.load(/^---\n([\s\S]*?)\n---/.exec(buf.toString('utf8').replace(/\r\n/g, '\n'))![1]) as Record<string, unknown>);
		const edges = notes.filter((n) => n.kind === 'crosswalk-edge');
		const release = notes.find((n) => n.kind === 'mapping-set');
		expect(edges.map((e) => e.sssom_predicate).sort()).toEqual(['skos:exactMatch', 'skos:narrowMatch']);
		expect(release?.mapping_set_version).toBe('1.4');
		expect(release?.curie_map).toEqual({
			alpha: 'https://example.invalid/alpha/',
			beta: 'https://example.invalid/beta/',
			skos: 'http://www.w3.org/2004/02/skos/core#',
		});
	}, 60000);
});

describe('cw import --skip-existing reports skipped controls that differ in the new file (issue #343)', () => {
	it('reports changed requirements, tracking-only differences, missing fingerprints, and bring-up-to-date guidance without modifying skipped notes', async () => {
		const work = tempDir('cw-skip-changes-');
		const vault = path.join(work, 'vault');
		fs.mkdirSync(vault, { recursive: true });

		const v1 = writeCsv(work, 'v1.csv', [
			{ id: 'AC-10', title: 'Lock screens', description: 'Lock idle screens after 15 minutes.', owner: 'IT' },
			{ id: 'AC-2', title: 'Review accounts', description: 'Review accounts quarterly.', owner: 'IT' },
			{ id: 'AC-3', title: 'Encrypt laptops', description: 'Encrypt company laptops.', owner: 'IT' },
			{ id: 'AC-4', title: 'Backups', description: 'Run daily backups.', owner: 'IT' },
			{ id: 'AC-5', title: 'Old note', description: 'Legacy control wording.', owner: 'IT' },
		]);

		const first = captureIo();
		expect(await runCli([
			'import', '--vault', vault, '--source', v1, '--ontology', 'demo', '--destination', 'Frameworks/Demo',
			'--tracking-columns', 'Owner', '--deterministic',
		], first.io)).toBe(0);
		const setId = /Set id: (iset-[a-z0-9]+)\./.exec(first.out.join('\n'))![1];

		// Strip fingerprints from AC-5 so it cannot be compared.
		const ac5File = [...readTree(vault).keys()].find((p) => p.endsWith('AC-5.md'))!;
		const ac5Abs = path.join(vault, ac5File);
		const strippedAc5 = fs.readFileSync(ac5Abs, 'utf8')
			.replace(/^ {2}review_cid:.*\n/m, '')
			.replace(/^ {2}concept_cid:.*\n/m, '')
			.replace(/^ {2}review_groups:\n(?: {4}.*\n)*/m, '');
		fs.writeFileSync(ac5Abs, strippedAc5, 'utf8');

		const beforeNotes = new Map(
			[...readTree(vault).entries()]
				.filter(([p]) => p.startsWith('Frameworks/Demo/'))
				.map(([p, buf]) => [p, buf.toString('utf8')] as const),
		);

		const v2 = writeCsv(work, 'v2.csv', [
			{ id: 'AC-10', title: 'Lock screens', description: 'Lock idle screens after 5 minutes with no exceptions.', owner: 'IT' },
			{ id: 'AC-2', title: 'Review accounts', description: 'Review accounts monthly and remove inactive users.', owner: 'IT' },
			{ id: 'AC-3', title: 'Encrypt laptops', description: 'Encrypt company laptops.', owner: 'Security Ops' },
			{ id: 'AC-4', title: 'Backups', description: 'Run daily backups.', owner: 'IT' },
			{ id: 'AC-5', title: 'Old note', description: 'Legacy control wording.', owner: 'IT' },
		]);

		const second = captureIo();
		const code2 = await runCli([
			'import', '--vault', vault, '--source', v2, '--set', setId, '--skip-existing', '--deterministic',
		], second.io);
		expect(code2).toBe(0);

		// Skipped notes must be byte-for-byte untouched.
		for (const [rel, expectedText] of beforeNotes) {
			expect(fs.readFileSync(path.join(vault, rel), 'utf8')).toBe(expectedText);
		}

		const out = second.out.join('\n');
		expect(out).toContain('5 skipped.');
		expect(out).toContain('Skipped controls whose requirement changed (2):');
		expect(out.indexOf('demo:AC-2')).toBeLessThan(out.indexOf('demo:AC-10'));
		expect(out).toContain(`run "cw import" again with --set ${setId} without --skip-existing`);

		expect(out).toContain('Skipped controls with only tracking or formatting differences (1):');
		expect(out).toContain('demo:AC-3');
		expect(out).toContain('requirements did not change');

		expect(out).toContain('Skipped controls that could not be compared (1):');
		expect(out).toContain('demo:AC-5');
		expect(out).toContain('no recorded fingerprint, were not matched by recorded identity, or their properties could not be read');

		// Unchanged control AC-4 is never listed.
		expect(out).not.toContain('demo:AC-4');
		// No em dashes or middle dots in user-facing output.
		expect(out).not.toMatch(/[—·•]/);
	}, 60000);

	it('says nothing extra when all skipped controls are unchanged', async () => {
		const work = tempDir('cw-skip-unchanged-');
		const vault = path.join(work, 'vault');
		fs.mkdirSync(vault, { recursive: true });

		const v1 = writeCsv(work, 'v1.csv', [
			{ id: 'AC-1', title: 'Lock screens', description: 'Lock idle screens after 15 minutes.', owner: 'IT' },
			{ id: 'AC-2', title: 'Review accounts', description: 'Review accounts quarterly.', owner: 'IT' },
		]);

		const first = captureIo();
		expect(await runCli([
			'import', '--vault', vault, '--source', v1, '--ontology', 'demo', '--destination', 'Frameworks/Demo',
			'--tracking-columns', 'Owner', '--deterministic',
		], first.io)).toBe(0);
		const setId = /Set id: (iset-[a-z0-9]+)\./.exec(first.out.join('\n'))![1];

		const second = captureIo();
		expect(await runCli([
			'import', '--vault', vault, '--source', v1, '--set', setId, '--skip-existing', '--deterministic',
		], second.io)).toBe(0);

		const out = second.out.join('\n');
		expect(out).toContain('0 created, 0 updated, 0 up to date, 2 skipped.');
		expect(out).not.toContain('Skipped controls');
		expect(out).not.toContain('Could not compare');
		expect(out).not.toContain('without --skip-existing');
		expect(second.err).toEqual([]);
	}, 60000);
});
