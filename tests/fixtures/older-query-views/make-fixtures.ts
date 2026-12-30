/**
 * Generates saved-query fixtures by running an older release's own
 * `applyQueryToNote` code inside a detached worktree of that tag.
 * See README.md in this folder. All names, ids and parameters are invented.
 */
/* eslint-disable */
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { dump } from 'js-yaml';

const FIXED = Date.UTC(2026, 9, 1, 12, 0, 0);
const RealDate = Date;
class FixedDate extends RealDate {
	constructor(...args: any[]) { super(...((args.length ? args : [FIXED]) as [number])); }
	static now(): number { return FIXED; }
}
(globalThis as any).Date = FixedDate;

let rand = 17;
Math.random = () => {
	rand = (rand * 48271) % 2147483647;
	return (rand - 1) / 2147483646;
};

const [version, outDir] = process.argv.slice(2);
const root = process.cwd();
const { createFsApp } = await import(join(root, 'cli/fs-app.ts'));
const { applyQueryToNote } = await import(join(root, 'src/views/apply-query-to-note.ts'));

interface CaseSpec {
	recipeId: string;
	recipeName: string;
	shape: string;
	params: Record<string, unknown>;
}

const CASES_0_1_6: CaseSpec[] = [
	{
		recipeId: 'nist-csf-coverage-matrix',
		recipeName: 'Legacy coverage matrix',
		shape: 'pivot',
		params: { confidence_threshold: 0.7 },
	},
	{
		recipeId: 'nist-csf-to-mitre-coverage',
		recipeName: 'Legacy tactic matrix',
		shape: 'pivot',
		params: { confidence_threshold: 0.5, tactic_filter: 'Persistence' },
	},
	{
		recipeId: 'crosswalk-density-by-framework',
		recipeName: 'Legacy crosswalk density',
		shape: 'table',
		params: {},
	},
	{
		recipeId: 'controls-by-family-list',
		recipeName: 'Legacy controls by family',
		shape: 'list',
		params: { family_filter: 'AC' },
	},
	{
		recipeId: 'skos-hierarchy-narrower',
		recipeName: 'Legacy hierarchy',
		shape: 'table',
		params: {},
	},
	{
		recipeId: 'evidence-junctions-by-control',
		recipeName: 'Legacy approved evidence',
		shape: 'table',
		params: {},
	},
];

const CASES_0_1_7_PLUS: CaseSpec[] = [
	{
		recipeId: 'nist-csf-coverage-matrix',
		recipeName: 'Set coverage matrix',
		shape: 'pivot',
		params: { mapping_set: 'iset-rkwfn4', confidence_threshold: 0.7 },
	},
	{
		recipeId: 'nist-csf-coverage-matrix',
		recipeName: 'Folder coverage matrix',
		shape: 'pivot',
		params: { confidence_threshold: 0.7 },
	},
	{
		recipeId: 'nist-csf-to-mitre-coverage',
		recipeName: 'Set tactic matrix',
		shape: 'pivot',
		params: { mapping_set: 'iset-rkwfn4', confidence_threshold: 0.5, tactic_filter: 'Persistence' },
	},
	{
		recipeId: 'crosswalk-density-by-framework',
		recipeName: 'Crosswalk density',
		shape: 'table',
		params: {},
	},
	{
		recipeId: 'controls-by-family-list',
		recipeName: 'Set controls by family',
		shape: 'list',
		params: { framework_set: 'iset-acme00', family_filter: 'AC' },
	},
	{
		recipeId: 'skos-hierarchy-narrower',
		recipeName: 'Set hierarchy',
		shape: 'table',
		params: { framework_set: 'iset-acme00' },
	},
	{
		recipeId: 'mappings-by-family',
		recipeName: 'Mappings to a family',
		shape: 'table',
		params: { mapping_set: 'iset-rkwfn4', group_side: 'target', family: 'beta:B' },
	},
	{
		recipeId: 'evidence-for-control',
		recipeName: 'Evidence for a control',
		shape: 'table',
		params: { control: 'acme:AC-1' },
	},
];

function snapshot(dir: string): Record<string, string> {
	const files: Record<string, string> = {};
	const walk = (at: string) => {
		for (const name of readdirSync(at).sort()) {
			const full = join(at, name);
			if (statSync(full).isDirectory()) walk(full);
			else files[relative(dir, full)] = readFileSync(full, 'utf8');
		}
	};
	walk(dir);
	return files;
}

const cases = version === '0.1.6' ? CASES_0_1_6 : CASES_0_1_7_PLUS;
const dir = mkdtempSync(join(tmpdir(), 'cw-qfix-'));
const app = createFsApp(dir);
app.fileManager = {
	processFrontMatter: async (file: any, fn: (fm: Record<string, unknown>) => void) => {
		const body = await app.vault.read(file);
		const fm: Record<string, unknown> = {};
		fn(fm);
		await app.vault.modify(file, `---\n${dump(fm)}---\n${body}`);
	},
};
const host = await app.vault.create('Review.md', '# Review\n');
const queries: Array<{
	slug: string;
	recipe: string;
	params: Record<string, unknown>;
	indexPath: string;
	viewPath: string;
}> = [];

for (const item of cases) {
	const res = await applyQueryToNote({
		app,
		file: host,
		editor: null,
		recipeId: item.recipeId,
		recipeName: item.recipeName,
		shape: item.shape,
		params: item.params,
	});
	if (!res.ok) throw new Error(`${version} ${item.recipeId} failed: ${res.reason} ${res.error ?? ''}`);
	queries.push({
		slug: res.slug,
		recipe: item.recipeId,
		params: item.params,
		indexPath: res.indexFile,
		viewPath: res.viewFile,
	});
}

const files = snapshot(dir);
delete files['Review.md'];
writeFileSync(
	join(outDir, `${version}.json`),
	`${JSON.stringify({ version, queries, files }, null, '\t')}\n`,
);
rmSync(dir, { recursive: true });
console.log(`${version}: wrote ${queries.length} queries to ${version}.json`);
