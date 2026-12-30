import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { renderPreviousRecipeTemplates, renderRecipeTemplate } from '../../src/views/recipe-templates';
import { importMappings, openVaultFile, readPivot, removeFixtures } from './helpers/acceptance-vault';
import { captureThemes } from './helpers/capture-themes';
import { requireFrontmatterIndexed } from './helpers/vault-readiness';

const root = 'OlderConfidence';
const olderFolder = '_crosswalker/mappings/acme-to-beta';
const olderSetId = 'iset-rkwfn4';
const grid = '.workspace-leaf.mod-active .crosswalker-pivot-grid';
const queryUnchanged = '_crosswalker/queries/older-conf-unchanged';
const queryEdited = '_crosswalker/queries/older-conf-edited';
const realRestartQueries = [
	'_crosswalker/queries/legacy-coverage-matrix',
	'_crosswalker/queries/legacy-crosswalk-density',
	'_crosswalker/queries/legacy-controls-by-family',
	'_crosswalker/queries/set-coverage-matrix',
	'_crosswalker/queries/set-tactic-matrix',
	'_crosswalker/queries/set-controls-by-family',
];

const expectedByThreshold: Record<number, { columns: string[]; rows: Array<(string | null)[]>; footer: string }> = {
	0: {
		columns: ['beta:B-10', 'beta:B-20', 'beta:B-30'],
		rows: [
			['acme:AC-1', '1', null, null],
			['acme:AC-2', null, '1', null],
			['acme:AC-3(1)', null, null, '1'],
		],
		footer: '3 rows × 3 cols, 3 entries, range 1–1',
	},
	0.5: {
		columns: ['beta:B-10', 'beta:B-20', 'beta:B-30'],
		rows: [
			['acme:AC-1', '1', null, null],
			['acme:AC-2', null, '1', null],
			['acme:AC-3(1)', null, null, '1'],
		],
		footer: '3 rows × 3 cols, 3 entries, range 1–1',
	},
	0.7: {
		columns: ['beta:B-10', 'beta:B-20'],
		rows: [
			['acme:AC-1', '1', null],
			['acme:AC-2', null, '1'],
		],
		footer: '2 rows × 2 cols, 2 entries, range 1–1',
	},
	1: {
		columns: ['beta:B-20'],
		rows: [
			['acme:AC-2', '1'],
		],
		footer: '1 rows × 1 cols, 1 entries, range 1–1',
	},
};

function loadOlderFixture(name: string): Record<string, string> {
	const raw = JSON.parse(
		readFileSync(join(__dirname, '../fixtures/older-mapping-sets', `${name}.json`), 'utf8'),
	) as { files: Record<string, string> };
	const out: Record<string, string> = {};
	for (const [filePath, text] of Object.entries(raw.files)) {
		if (filePath.startsWith(`${olderFolder}/`)) out[filePath] = text;
	}
	return out;
}

async function createFiles(files: Record<string, string>) {
	await browser.executeObsidian(async ({ app }, files) => {
		for (const [filePath, content] of Object.entries(files)) {
			const parts = filePath.split('/').slice(0, -1);
			let dir = '';
			for (const part of parts) {
				dir = dir ? `${dir}/${part}` : part;
				if (!app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir);
			}
			const existing = app.vault.getFileByPath(filePath);
			if (existing) await app.vault.modify(existing, content);
			else await app.vault.create(filePath, content);
		}
	}, files);
}

async function openMatrixAndAssert(basePath: string, yaml: string, threshold: number) {
	await createFiles({ [basePath]: yaml });
	await openVaultFile(basePath);
	const expected = expectedByThreshold[threshold];
	await browser.waitUntil(async () => {
		const footer = await browser.execute(
			selector => document.querySelector(`${selector} .crosswalker-pivot-footer`)?.textContent?.trim() ?? '',
			grid,
		);
		return footer === expected.footer;
	}, { timeout: 10_000, timeoutMsg: `Expected footer "${expected.footer}" for ${basePath}` });
	expect(await readPivot()).toEqual({ columns: expected.columns, rows: expected.rows });
}

async function assertAllThresholds(label: string, setId: string, screenshotAt07 = false) {
	for (const threshold of [0, 0.5, 0.7, 1]) {
		const yaml = renderRecipeTemplate('nist-csf-coverage-matrix', {
			mapping_set: setId,
			confidence_threshold: threshold,
		})!;
		await openMatrixAndAssert(`${root}/views/${label}-${threshold}.base`, yaml, threshold);
		if (screenshotAt07 && threshold === 0.7) {
			await captureThemes('matrix-older-confidence');
		}
	}
}

describe('Coverage matrices respect confidence thresholds for older mapping sets (#352)', () => {
	before(async () => {
		await browser.executeObsidian(({ app }) => { app.workspace.leftSplit.collapse(); });
	});

	after(async () => {
		await browser.executeObsidian(({ app }) => { app.workspace.activeLeaf?.detach(); });
		await removeFixtures(root, olderFolder, queryUnchanged, queryEdited, ...realRestartQueries);
	});

	it('shows the same live matrix counts for a current set, older notes (numeric and text), and an older table at 0, 0.5, 0.7 and 1', async () => {
		// 1. Current set (uses numeric match_confidence).
		await importMappings(`${root}/current-notes`, [
			'acme:AC-1\tskos:exactMatch\tbeta:B-10\t0.9',
			'acme:AC-2\tskos:relatedMatch\tbeta:B-20\t',
			'acme:AC-3(1)\tskos:broadMatch\tbeta:B-30\t0.50',
		], 'notes', 'https://example.test/acme-to-beta-current');
		const currentSet = await browser.executeObsidian(({ app }, prefix) => {
			const file = app.vault.getMarkdownFiles().find(f =>
				f.path.startsWith(prefix) && app.metadataCache.getFileCache(f)?.frontmatter?.kind === 'crosswalk-edge')!;
			return app.metadataCache.getFileCache(file)!.frontmatter!._crosswalker.import_set.id as string;
		}, `${root}/current-notes/`);
		await assertAllThresholds('current-notes', currentSet);
		await removeFixtures(`${root}/current-notes`);

		// 2. Older 0.1.6 set in notes form (numeric sssom_confidence).
		await createFiles(loadOlderFixture('0.1.6-notes'));
		await requireFrontmatterIndexed({ pathPrefixes: olderFolder, expectedCount: 3, requireKeys: ['_crosswalker'] });
		await assertAllThresholds('older-notes-num', olderSetId);
		await removeFixtures(olderFolder);

		// 3. Older 0.1.6 table-to-notes set (text sssom_confidence: "0.9", "0.5", missing).
		await createFiles(loadOlderFixture('0.1.6-table-to-notes'));
		await requireFrontmatterIndexed({ pathPrefixes: olderFolder, expectedCount: 3, requireKeys: ['_crosswalker'] });
		await assertAllThresholds('older-notes-txt', olderSetId, true);

		// Both built-in coverage matrix recipes apply the same rule.
		const tacticYaml = renderRecipeTemplate('nist-csf-to-mitre-coverage', {
			mapping_set: olderSetId,
			confidence_threshold: 0.7,
		})!;
		await openMatrixAndAssert(`${root}/views/older-notes-txt-tactic-0.7.base`, tacticYaml, 0.7);
		await removeFixtures(olderFolder);

		// 4. Older 0.1.6 set in table form.
		await createFiles(loadOlderFixture('0.1.6-table'));
		await assertAllThresholds('older-table', olderSetId);
		await removeFixtures(olderFolder);
	});

	it('handles text numbers, empty strings, missing scores, and match_confidence precedence over sssom_confidence in Obsidian Bases', async () => {
		const edgeSet = 'iset-edge01';
		const edgeFolder = `${root}/edge-cases`;
		const edgeNote = (id: string, extra: string) => [
			'---',
			`subject_id: "acme:${id}"`,
			'predicate_id: is_equivalent_to',
			`object_id: "beta:${id}"`,
			'kind: crosswalk-edge',
			...(extra ? [extra] : []),
			'_crosswalker:',
			'  spec_version: "https://crosswalker.dev/spec/tier1.schema.json"',
			'  import_set:',
			`    id: ${edgeSet}`,
			'    scheme: endpoint-v1',
			'---',
		].join('\n');

		await createFiles({
			[`${edgeFolder}/e1-str090.md`]: edgeNote('E1', 'sssom_confidence: "0.90"'),
			[`${edgeFolder}/e2-str1.md`]: edgeNote('E2', 'sssom_confidence: "1"'),
			[`${edgeFolder}/e3-num1.md`]: edgeNote('E3', 'sssom_confidence: 1'),
			[`${edgeFolder}/e4-empty.md`]: edgeNote('E4', 'sssom_confidence: ""'),
			[`${edgeFolder}/e5-missing.md`]: edgeNote('E5', ''),
			[`${edgeFolder}/e6-both-mc-low.md`]: edgeNote('E6', 'match_confidence: 0.4\nsssom_confidence: 0.9'),
			[`${edgeFolder}/e7-both-mc-high.md`]: edgeNote('E7', 'match_confidence: 0.9\nsssom_confidence: 0.4'),
			[`${edgeFolder}/e8-both-mc-zero.md`]: edgeNote('E8', 'match_confidence: 0\nsssom_confidence: 0.9'),
		});
		await requireFrontmatterIndexed({ pathPrefixes: edgeFolder, expectedCount: 8, requireKeys: ['_crosswalker'] });

		const checkRows = async (threshold: number, expectedSubjects: string[]) => {
			const basePath = `${root}/views/edge-cases-${threshold}.base`;
			const yaml = renderRecipeTemplate('nist-csf-coverage-matrix', {
				mapping_set: edgeSet,
				confidence_threshold: threshold,
			})!;
			await createFiles({ [basePath]: yaml });
			await openVaultFile(basePath);
			await browser.waitUntil(async () => {
				const text = await browser.execute(
					selector => document.querySelector(`${selector} .crosswalker-pivot-footer`)?.textContent?.trim() ?? '',
					grid,
				);
				return text.includes(`${expectedSubjects.length} entries`);
			}, { timeout: 10_000, timeoutMsg: `Expected ${expectedSubjects.length} entries at threshold ${threshold}` });
			const pivot = await readPivot();
			expect(pivot.rows.map(row => row[0])).toEqual(expectedSubjects);
		};

		await checkRows(0, ['acme:E1', 'acme:E2', 'acme:E3', 'acme:E4', 'acme:E5', 'acme:E6', 'acme:E7', 'acme:E8']);
		await checkRows(0.5, ['acme:E1', 'acme:E2', 'acme:E3', 'acme:E4', 'acme:E5', 'acme:E7']);
		await checkRows(0.7, ['acme:E1', 'acme:E2', 'acme:E3', 'acme:E4', 'acme:E5', 'acme:E7']);
		await checkRows(1, ['acme:E2', 'acme:E3', 'acme:E4', 'acme:E5']);
	});

	it('updates unchanged saved views written by real 0.1.6 and 0.1.9 code on restart without overwriting a view edited by hand', async () => {
		await createFiles(loadOlderFixture('0.1.6-table-to-notes'));
		await requireFrontmatterIndexed({ pathPrefixes: olderFolder, expectedCount: 3, requireKeys: ['_crosswalker'] });

		const loadQueryFixture = (release: '0.1.6' | '0.1.9') => JSON.parse(
			readFileSync(join(__dirname, '../fixtures/older-query-views', `${release}.json`), 'utf8'),
		) as { files: Record<string, string> };
		const f016 = loadQueryFixture('0.1.6');
		const f019 = loadQueryFixture('0.1.9');

		const params = { mapping_set: olderSetId, confidence_threshold: 0.7 };
		const previousYaml = renderPreviousRecipeTemplates('nist-csf-coverage-matrix', params)[1];
		const editedYaml = previousYaml.replace('  and:', '  and:\n    - \'review_status == "approved"\'');
		const mkIndex = (slug: string, id: string) => `---\ncrosswalker_query: ${JSON.stringify({
			query_id: id,
			slug,
			recipe: 'nist-csf-coverage-matrix',
			shape: 'pivot',
			params,
			view_file: `_crosswalker/queries/${slug}/view.base`,
			generated_at: '2026-12-30T00:00:00.000Z',
			schema_version: 2,
		})}\n---\n`;

		const restartFiles: Record<string, string> = {
			[`${queryEdited}/index.md`]: mkIndex('older-conf-edited', 'q-2026-12-30-bbbb2222'),
			[`${queryEdited}/view.base`]: editedYaml,
		};
		for (const folder of realRestartQueries.slice(0, 3)) {
			restartFiles[`${folder}/index.md`] = f016.files[`${folder}/index.md`];
			restartFiles[`${folder}/view.base`] = f016.files[`${folder}/view.base`];
		}
		for (const folder of realRestartQueries.slice(3)) {
			restartFiles[`${folder}/index.md`] = f019.files[`${folder}/index.md`];
			restartFiles[`${folder}/view.base`] = f019.files[`${folder}/view.base`];
		}

		await createFiles(restartFiles);
		await requireFrontmatterIndexed({
			pathPrefixes: [queryEdited, ...realRestartQueries],
			expectedCount: realRestartQueries.length + 1,
			requireKeys: ['crosswalker_query'],
		});

		// Reload the plugin so its real onLayoutReady startup refresh runs.
		await browser.executeObsidian(async ({ app }) => {
			// @ts-expect-error Internal plugin manager in disposable E2E vault.
			await app.plugins.disablePlugin('crosswalker');
			// @ts-expect-error Internal plugin manager in disposable E2E vault.
			await app.plugins.enablePlugin('crosswalker');
		});

		// Every unchanged 0.1.6 and 0.1.9 view updates automatically on restart.
		const expectedSubstrings: Array<[string, string]> = [
			['_crosswalker/queries/legacy-coverage-matrix/view.base', 'sssom_confidence'],
			['_crosswalker/queries/legacy-crosswalk-density/view.base', 'Crosswalk density by framework pair (notes only)'],
			['_crosswalker/queries/legacy-controls-by-family/view.base', 'family.toString().startsWith("AC-")'],
			['_crosswalker/queries/set-coverage-matrix/view.base', 'sssom_confidence'],
			['_crosswalker/queries/set-tactic-matrix/view.base', 'sssom_confidence'],
			['_crosswalker/queries/set-controls-by-family/view.base', 'family.toString().startsWith("AC-")'],
		];
		await browser.waitUntil(
			() => browser.executeObsidian(async ({ app }, checks) => {
				for (const [filePath, needle] of checks) {
					if (!(await app.vault.adapter.read(filePath)).includes(needle)) return false;
				}
				return true;
			}, expectedSubstrings),
			{ timeout: 15_000, timeoutMsg: 'Startup refresh did not upgrade all unchanged 0.1.6 and 0.1.9 saved views' },
		);
		// The hand-edited view was preserved intact across restart.
		expect(await browser.executeObsidian(({ app }, path) => app.vault.adapter.read(path), `${queryEdited}/view.base`)).toBe(editedYaml);

		// The upgraded 0.1.9 matrix view now excludes the 0.5 text-confidence note at threshold 0.7.
		await openVaultFile('_crosswalker/queries/set-coverage-matrix/view.base');
		await browser.waitUntil(async () => {
			const footer = await browser.execute(
				selector => document.querySelector(`${selector} .crosswalker-pivot-footer`)?.textContent?.trim() ?? '',
				grid,
			);
			return footer === expectedByThreshold[0.7].footer;
		}, { timeout: 10_000 });
		expect(await readPivot()).toEqual({ columns: expectedByThreshold[0.7].columns, rows: expectedByThreshold[0.7].rows });
	});
});
