/**
 * Issue 323: `cw import --set <id>` without `--recipe` reuses the set's kept
 * recipe so refreshing from a script keeps the exact note paths and layout
 * instead of detecting a new layout and renaming notes out from under links.
 * Invented data only.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as XLSX from 'xlsx';
import { runCli } from '../../cli/crosswalker';
import { createFsApp } from '../../cli/fs-app';
import { buildConfigFromWizardState, generateNotes } from '../../src/generation/generation-engine';
import { parseCSVFile } from '../../src/import/parsers/csv-parser';
import { REPO, captureIo, installByteFile, readTree, tempDir } from './helpers';

installByteFile();

// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml = require('js-yaml') as { load: (s: string) => unknown; dump: (v: unknown) => string };

const V1_CSV = [
	'Control ID,Control Name,Domain,Description,Notes,Owner,Last Reviewed',
	'AC-1,Review access,Access,Review access every month.,Check admin accounts.,IT,2026-01-05',
	'AC-2,Remove leavers,Access,Remove accounts within a day.,Coordinate with HR.,HR,2026-01-05',
	'AC-3,Lock screens,Devices,Lock screens after ten minutes.,Apply via MDM.,IT,2026-01-05',
].join('\n') + '\n';

function writeFile(dir: string, name: string, content: string | Buffer): string {
	const file = path.join(dir, name);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, content);
	return file;
}

function mdFiles(vault: string, prefix = ''): string[] {
	return [...readTree(vault).keys()]
		.filter((file) => file.endsWith('.md') && (!prefix || file.startsWith(prefix)))
		.sort();
}

function nonAuditTree(vault: string): Map<string, Buffer> {
	const out = new Map<string, Buffer>();
	for (const [file, bytes] of readTree(vault)) {
		if (file.startsWith('_crosswalker/executions/') || file === '_crosswalker/audit-events.ndjson') continue;
		out.set(file, bytes);
	}
	return out;
}

function frontmatterOf(vault: string, relPath: string): Record<string, any> {
	const text = fs.readFileSync(path.join(vault, relPath), 'utf8');
	const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
	expect(match).not.toBeNull();
	return yaml.load(match![1]) as Record<string, any>;
}

/** Resolve an Obsidian wikilink (`[[Controls/Remove leavers]]` or `[[Remove leavers]]`) against real vault files. */
function resolveWikilink(vault: string, linkTarget: string): string | null {
	const normalized = linkTarget.replace(/\.md$/i, '');
	const files = mdFiles(vault);
	const exact = files.find((file) => file.slice(0, -3) === normalized);
	if (exact) return exact;
	const byBasename = files.filter((file) => path.basename(file, '.md') === normalized);
	return byBasename.length === 1 ? byBasename[0] : null;
}

async function importViaWizard(
	vault: string,
	csvText: string,
	options: { withFolders?: boolean; withTwoBodies?: boolean; identityColumn?: string; trackingColumns?: string[] } = {},
): Promise<string> {
	const app = createFsApp(vault);
	const data = await parseCSVFile(new File([csvText], 'mine.csv'), {});
	const columnConfigs = new Map<string, { useAs: string; outputKey: string }>([
		['Control ID', { useAs: 'frontmatter', outputKey: 'control_id' }],
		['Control Name', { useAs: 'title', outputKey: 'control_name' }],
		['Domain', { useAs: options.withFolders ? 'hierarchy' : 'frontmatter', outputKey: 'domain' }],
		['Description', { useAs: 'body', outputKey: 'Description' }],
		['Notes', { useAs: options.withTwoBodies ? 'body' : 'frontmatter', outputKey: options.withTwoBodies ? 'Notes' : 'notes' }],
		['Owner', { useAs: 'frontmatter', outputKey: 'owner' }],
		['Last Reviewed', { useAs: 'frontmatter', outputKey: 'last_reviewed' }],
	]);
	const config = buildConfigFromWizardState(columnConfigs, data.columns);
	const result = await generateNotes(app as never, data, config, {
		basePath: 'Controls',
		importSet: 'new',
		overwriteMode: 'skip',
		createFolders: true,
		sourceFileName: 'mine.csv',
		...(options.identityColumn ? { identityColumn: options.identityColumn } : {}),
		...(options.trackingColumns ? { trackingColumns: options.trackingColumns } : {}),
	});
	expect(result.errors).toEqual([]);
	expect(result.importSetId).toBeTruthy();
	return result.importSetId!;
}

describe('cw import --set reuses the set kept recipe when --recipe is omitted', () => {
	it('keeps wizard title layout, preserves user text and resolving links, updates/adds/drops rows, and handles reworded titles like the plugin', async () => {
		const work = tempDir('refresh-wizard-title');
		const cliVault = path.join(work, 'cli-vault');
		const pluginVault = path.join(work, 'plugin-vault');

		const setId = await importViaWizard(cliVault, V1_CSV, {
			identityColumn: 'Control ID',
			trackingColumns: ['Owner', 'Last Reviewed'],
		});
		const pluginSetId = await importViaWizard(pluginVault, V1_CSV, {
			identityColumn: 'Control ID',
			trackingColumns: ['Owner', 'Last Reviewed'],
		});

		expect(mdFiles(cliVault, 'Controls/')).toEqual([
			'Controls/Lock screens.md',
			'Controls/Remove leavers.md',
			'Controls/Review access.md',
		]);

		// Add user text, a custom link inside the control note, and another note linking to it.
		for (const vault of [cliVault, pluginVault]) {
			const leaversPath = path.join(vault, 'Controls/Remove leavers.md');
			fs.writeFileSync(leaversPath, `${fs.readFileSync(leaversPath, 'utf8')}\nTeam note: checked with [[HR Offboarding SOP]].\n`);
			const accessPath = path.join(vault, 'Controls/Review access.md');
			fs.writeFileSync(accessPath, `${fs.readFileSync(accessPath, 'utf8')}\nReviewer note: quarterly sign-off required.\n`);
			writeFile(vault, 'Notes/Audit Plan.md', 'Review [[Controls/Remove leavers]] and [[Remove leavers]] before Q2.\n');
		}

		// Updated CSV:
		// - AC-1: title reworded ("Review access" -> "Review access every quarter")
		// - AC-2: description updated ("within a day." -> "within four hours.")
		// - AC-3: dropped from source
		// - AC-4: added new row
		const v2Csv = [
			'Control ID,Control Name,Domain,Description,Notes,Owner,Last Reviewed',
			'AC-1,Review access every quarter,Access,Review access every quarter.,Check admin accounts.,IT,2026-06-01',
			'AC-2,Remove leavers,Access,Remove accounts within four hours.,Coordinate with HR.,HR,2026-06-01',
			'AC-4,Encrypt laptops,Devices,Encrypt every company laptop.,Enforce FileVault.,IT,2026-06-01',
		].join('\n') + '\n';
		const v2File = writeFile(work, 'mine-v2.csv', v2Csv);

		// Refresh via cw import --set (NO --recipe, NO --destination).
		const refreshed = captureIo();
		const code = await runCli(['import', '--vault', cliVault, '--source', v2File, '--set', setId], refreshed.io);
		expect({ code, err: refreshed.err }).toEqual({ code: 0, err: [] });
		const out = refreshed.out.join('\n');
		expect(out).toMatch(new RegExp(`Using the kept recipe legacy-config \\(revision sha256-[0-9a-f]{8}\\) for set ${setId}\\.`));
		expect(out).toContain('Controls no longer in the source (1):');
		expect(out).toContain('mine:AC-3 [Controls/Lock screens.md]');

		// Refresh the parallel vault via the plugin wizard path for direct parity comparison.
		const pluginApp = createFsApp(pluginVault);
		const v2Data = await parseCSVFile(new File([v2Csv], 'mine.csv'), {});
		const pluginCols = new Map<string, { useAs: string; outputKey: string }>([
			['Control ID', { useAs: 'frontmatter', outputKey: 'control_id' }],
			['Control Name', { useAs: 'title', outputKey: 'control_name' }],
			['Domain', { useAs: 'frontmatter', outputKey: 'domain' }],
			['Description', { useAs: 'body', outputKey: 'Description' }],
			['Notes', { useAs: 'frontmatter', outputKey: 'notes' }],
			['Owner', { useAs: 'frontmatter', outputKey: 'owner' }],
			['Last Reviewed', { useAs: 'frontmatter', outputKey: 'last_reviewed' }],
		]);
		const pluginRefresh = await generateNotes(pluginApp as never, v2Data, buildConfigFromWizardState(pluginCols, v2Data.columns), {
			basePath: 'Controls',
			importSet: { id: pluginSetId },
			overwriteMode: 'replace',
			createFolders: true,
			sourceFileName: 'mine.csv',
		});
		expect(pluginRefresh.errors).toEqual([]);

		// Exact same note paths as the plugin, and zero group notes created.
		const expectedPaths = [
			'Controls/Encrypt laptops.md',
			'Controls/Lock screens.md',
			'Controls/Remove leavers.md',
			'Controls/Review access every quarter.md',
		];
		expect(mdFiles(cliVault, 'Controls/')).toEqual(expectedPaths);
		expect(mdFiles(pluginVault, 'Controls/')).toEqual(expectedPaths);

		// Link in Notes/Audit Plan.md still resolves to the existing note.
		const auditPlan = fs.readFileSync(path.join(cliVault, 'Notes/Audit Plan.md'), 'utf8');
		expect(auditPlan).toContain('[[Controls/Remove leavers]]');
		expect(resolveWikilink(cliVault, 'Controls/Remove leavers')).toBe('Controls/Remove leavers.md');
		expect(resolveWikilink(cliVault, 'Remove leavers')).toBe('Controls/Remove leavers.md');

		// Changed row updated in place, user text & link untouched.
		const leavers = fs.readFileSync(path.join(cliVault, 'Controls/Remove leavers.md'), 'utf8');
		expect(leavers).toContain('Remove accounts within four hours.');
		expect(leavers).toContain('Team note: checked with [[HR Offboarding SOP]].');

		// Reworded title kept user text and identity, matching plugin behavior.
		const access = fs.readFileSync(path.join(cliVault, 'Controls/Review access every quarter.md'), 'utf8');
		expect(access).toContain('# Review access every quarter');
		expect(access).toContain('Reviewer note: quarterly sign-off required.');
		expect(frontmatterOf(cliVault, 'Controls/Review access every quarter.md').curie).toBe('mine:AC-1');

		// New row matches the existing style (title filename, H1, ## Description, control_id, tracking_columns).
		const laptops = fs.readFileSync(path.join(cliVault, 'Controls/Encrypt laptops.md'), 'utf8');
		expect(laptops).toContain('# Encrypt laptops');
		expect(laptops).toContain('## Description\n\nEncrypt every company laptop.');
		expect(frontmatterOf(cliVault, 'Controls/Encrypt laptops.md')._crosswalker.import_set).toMatchObject({
			id: setId,
			identity_column: 'Control ID',
			tracking_columns: ['Owner', 'Last Reviewed'],
		});

		// Dropped row marked removed_from_source in place.
		expect(frontmatterOf(cliVault, 'Controls/Lock screens.md')._crosswalker.removed_from_source).toBe(true);
	}, 60000);

	it('keeps custom wizard folder, title, and multi-body choices on refresh with and without --destination', async () => {
		const work = tempDir('refresh-wizard-folders');
		const vault = path.join(work, 'vault');
		const setId = await importViaWizard(vault, V1_CSV, {
			withFolders: true,
			withTwoBodies: true,
			identityColumn: 'Control ID',
			trackingColumns: ['Owner', 'Last Reviewed'],
		});

		expect(mdFiles(vault, 'Controls/')).toEqual([
			'Controls/Access/Remove leavers.md',
			'Controls/Access/Review access.md',
			'Controls/Devices/Lock screens.md',
		]);

		// Unchanged refresh without --destination leaves every note byte-identical.
		const v1File = writeFile(work, 'mine.csv', V1_CSV);
		const before = nonAuditTree(vault);
		const unchanged = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', v1File, '--set', setId], unchanged.io)).toBe(0);
		expect(unchanged.err).toEqual([]);
		expect(unchanged.out.join('\n')).toContain(`Using the kept recipe legacy-config`);
		expect(unchanged.out.join('\n')).toContain('0 created, 0 updated, 3 up to date, 0 skipped.');
		expect(nonAuditTree(vault)).toEqual(before);

		// Add a new row in a new folder and refresh with --destination given explicitly.
		const v2File = writeFile(work, 'mine-v2.csv', `${V1_CSV}AC-4,Segment networks,Network,Isolate production VLANs.,Check firewall rules.,NetOps,2026-06-01\n`);
		const withDest = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', v2File, '--set', setId, '--destination', 'Controls'], withDest.io)).toBe(0);
		expect(withDest.err).toEqual([]);
		expect(mdFiles(vault, 'Controls/')).toEqual([
			'Controls/Access/Remove leavers.md',
			'Controls/Access/Review access.md',
			'Controls/Devices/Lock screens.md',
			'Controls/Network/Segment networks.md',
		]);
		const added = fs.readFileSync(path.join(vault, 'Controls/Network/Segment networks.md'), 'utf8');
		expect(added).toContain('## Description\n\nIsolate production VLANs.');
		expect(added).toContain('## Notes\n\nCheck firewall rules.');
	}, 60000);

	it('preserves identity_column, tracking_columns, and approvals when refreshing a wizard set from cw', async () => {
		const work = tempDir('refresh-wizard-approvals');
		const vault = path.join(work, 'vault');
		const setId = await importViaWizard(vault, V1_CSV, {
			identityColumn: 'Control ID',
			trackingColumns: ['Owner', 'Last Reviewed'],
		});

		// Create approved evidence links for all three controls.
		fs.mkdirSync(path.join(vault, 'Evidence'), { recursive: true });
		for (const [index, relPath] of mdFiles(vault, 'Controls/').entries()) {
			const fm = frontmatterOf(vault, relPath);
			writeFile(vault, `Evidence/link-${index}.md`, `---\n${yaml.dump({
				kind: 'junction-note',
				_crosswalker: { producer: { kind: 'plugin-engine' } },
				curie: `cwk:${index}`,
				subject: 's',
				object: 'o',
				subject_curie: fm.curie,
				predicate: 'has_evidence',
				coverage: 'full',
				status: 'approved',
				reviewed_against: { curie: fm.curie, review_cid: fm._crosswalker.review_cid },
			})}---\n`);
		}

		// Upkeep-only change (Owner and Last Reviewed) keeps approvals intact and paths unchanged.
		const upkeepFile = writeFile(work, 'upkeep.csv', V1_CSV
			.replace(',IT,2026-01-05', ',Security,2026-06-01')
			.replace(',HR,2026-01-05', ',People,2026-06-01'));
		const upkeep = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', upkeepFile, '--set', setId], upkeep.io)).toBe(0);
		expect(upkeep.err).toEqual([]);
		expect(upkeep.out.join('\n')).toContain('Only tracking details changed on 2 controls (Owner, Last Reviewed). This does not affect approvals.');
		expect(mdFiles(vault, 'Controls/')).toEqual([
			'Controls/Lock screens.md',
			'Controls/Remove leavers.md',
			'Controls/Review access.md',
		]);

		// Requirement change flags approval for another look.
		const reqFile = writeFile(work, 'req.csv', V1_CSV.replace('after ten minutes.', 'after five minutes.'));
		const changed = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', reqFile, '--set', setId], changed.io)).toBe(0);
		expect(changed.err).toEqual([]);
		expect(changed.out.join('\n')).toContain('1 approved evidence link needs another look because the requirement changed on 1 control:');
		expect(changed.out.join('\n')).toContain('mine:AC-3');
	}, 60000);

	it('reuses a bundled recipe (including header aliases) without passing --recipe on refresh', async () => {
		const work = tempDir('refresh-bundled');
		const vault = path.join(work, 'vault');
		const v1 = writeFile(path.join(work, 'v1'), 'sp80053.csv', [
			'Control Identifier,Control Name,Control Text,Discussion,Related Controls',
			'AC-1,Policy and Procedures,Develop access control policy.,Addresses organizational policy.,PM-9',
			'AC-2,Account Management,Define system account types.,Manage accounts throughout lifecycle.,AC-3',
		].join('\n') + '\n');

		const first = captureIo();
		expect(await runCli([
			'import', '--vault', vault, '--source', v1, '--recipe', 'nist-800-53-r5-flat', '--destination', 'Catalogs/800-53', '--deterministic',
		], first.io)).toBe(0);
		expect(first.err).toEqual([]);
		const setId = /Set id: (iset-[a-z0-9]+)\./.exec(first.out.join('\n'))![1];
		const beforePaths = mdFiles(vault, 'Catalogs/800-53/');

		const unchanged = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', v1, '--set', setId, '--deterministic'], unchanged.io)).toBe(0);
		expect(unchanged.err).toEqual([]);
		expect(unchanged.out.join('\n')).toContain('Using the kept recipe nist-800-53-r5-flat');
		expect(unchanged.out.join('\n')).toContain('0 created, 0 updated, 2 up to date, 0 skipped.');

		const v2 = writeFile(path.join(work, 'v2'), 'sp80053.csv', [
			'Control Identifier,Control Name,Control Text,Discussion,Related Controls',
			'AC-1,Policy and Procedures,Develop and review access control policy.,Addresses organizational policy.,PM-9',
			'AC-2,Account Management,Define system account types.,Manage accounts throughout lifecycle.,AC-3',
		].join('\n') + '\n');
		const second = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', v2, '--set', setId, '--deterministic'], second.io)).toBe(0);
		expect(second.err).toEqual([]);
		expect(second.out.join('\n')).toContain('Using the kept recipe nist-800-53-r5-flat');
		expect(mdFiles(vault, 'Catalogs/800-53/')).toEqual(beforePaths);
		expect(fs.readFileSync(path.join(vault, 'Catalogs/800-53/AC-1.md'), 'utf8')).toContain('Develop and review access control policy.');
	}, 60000);

	it('handles workbooks with --sheet and --header-row given or left out', async () => {
		const work = tempDir('refresh-workbook');
		const vault = path.join(work, 'vault');
		const makeWorkbook = (name: string, secondTitle: string): string => {
			const wb = XLSX.utils.book_new();
			XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['About this file'], ['Synthetic sample']]), 'Introduction');
			XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
				['Sample catalog banner row'],
				['id', 'title', 'family'],
				['AB-1', 'First control', 'AB'],
				['AB-2', secondTitle, 'AB'],
			]), 'Controls');
			return writeFile(work, name, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
		};

		const wb1 = makeWorkbook('catalog-v1.xlsx', 'Second control');
		const first = captureIo();
		expect(await runCli([
			'import', '--vault', vault, '--source', wb1, '--sheet', 'Controls', '--header-row', '2',
			'--ontology', 'sample-catalog', '--destination', 'Catalog', '--deterministic',
		], first.io)).toBe(0);
		const setId = /Set id: (iset-[a-z0-9]+)\./.exec(first.out.join('\n'))![1];
		const beforeAll = readTree(vault);

		// Missing --sheet and --header-row: stops before writing anything and hints the sheets.
		const wb2 = makeWorkbook('catalog-v2.xlsx', 'Second control revised');
		const noFlags = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', wb2, '--set', setId, '--deterministic'], noFlags.io)).toBe(1);
		expect(noFlags.out).toEqual([]);
		expect(noFlags.err.join('\n')).toContain('Nothing was changed.');
		expect(noFlags.err.join('\n')).toContain('Sheets in this workbook: "Introduction", "Controls".');
		expect(readTree(vault)).toEqual(beforeAll);

		// --sheet given without --header-row: stops before writing anything and hints --header-row.
		const noHeaderRow = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', wb2, '--set', setId, '--sheet', 'Controls', '--deterministic'], noHeaderRow.io)).toBe(1);
		expect(noHeaderRow.out).toEqual([]);
		expect(noHeaderRow.err.join('\n')).toContain('Nothing was changed.');
		expect(noHeaderRow.err.join('\n')).toContain('--header-row');
		expect(readTree(vault)).toEqual(beforeAll);

		// Both --sheet and --header-row given (and --destination omitted): refreshes in place.
		const ok = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', wb2, '--set', setId, '--sheet', 'Controls', '--header-row', '2', '--deterministic'], ok.io)).toBe(0);
		expect(ok.err).toEqual([]);
		expect(ok.out.join('\n')).toContain('Using the kept recipe custom-sample-catalog');
		expect(fs.readFileSync(path.join(vault, 'Catalog/AB/AB-2.md'), 'utf8')).toContain('title: Second control revised');
	}, 60000);

	it('stops before writing anything when no recipe was kept, when multiple revisions exist, or when required columns are missing', async () => {
		const work = tempDir('refresh-guards');
		const vault = path.join(work, 'vault');
		const setId = await importViaWizard(vault, V1_CSV, {
			withFolders: true,
			identityColumn: 'Control ID',
		});

		// 1. Missing required column (Control Name removed): stops with zero writes (including zero receipts).
		const missingColFile = writeFile(work, 'missing-title.csv', V1_CSV.replace('Control Name', 'Heading'));
		const beforeMissing = readTree(vault);
		const missingCol = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', missingColFile, '--set', setId], missingCol.io)).toBe(1);
		expect(missingCol.out).toEqual([]);
		expect(missingCol.err.join('\n')).toContain('the column "Control Name"');
		expect(missingCol.err.join('\n')).toContain('Nothing was changed.');
		expect(missingCol.err.join('\n')).toContain('--recipe');
		expect(readTree(vault)).toEqual(beforeMissing);

		// 2. Kept recipe copy removed: stops with zero writes and tells user to pass --recipe.
		const recipeDir = path.join(vault, '_crosswalker/import-sets', setId);
		const recipeFile = fs.readdirSync(recipeDir).find((name) => name.startsWith('recipe-'))!;
		const savedRecipeText = fs.readFileSync(path.join(recipeDir, recipeFile), 'utf8');
		fs.rmSync(path.join(recipeDir, recipeFile));

		const v1File = writeFile(work, 'v1.csv', V1_CSV);
		const beforeNoCopy = readTree(vault);
		const noCopy = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', v1File, '--set', setId], noCopy.io)).toBe(1);
		expect(noCopy.out).toEqual([]);
		expect(noCopy.err.join('\n')).toContain(`Set ${setId} has no kept copy of the recipe revision`);
		expect(noCopy.err.join('\n')).toContain('--recipe');
		expect(readTree(vault)).toEqual(beforeNoCopy);

		// Restore kept recipe, then apply an explicit --recipe to one row so the set records two revisions.
		fs.writeFileSync(path.join(recipeDir, recipeFile), savedRecipeText);
		const revisedRecipe = JSON.parse(savedRecipeText);
		revisedRecipe.target.also_emit.frontmatter.managed.extra_tag = '{Domain|optional}';
		const revisedRecipePath = writeFile(work, 'revised.recipe.json', JSON.stringify(revisedRecipe));
		const oneRowFile = writeFile(work, 'one-row.csv', V1_CSV.split('\n').slice(0, 2).join('\n') + '\n');

		// Explicit --recipe still runs that recipe directly (no "Using the kept recipe" line).
		const explicitRun = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', oneRowFile, '--set', setId, '--recipe', revisedRecipePath], explicitRun.io)).toBe(0);
		expect(explicitRun.out.join('\n')).not.toContain('Using the kept recipe');

		// Leave AC-2 active (not marked removed) on the original revision so two real
		// revisions remain among current control notes.
		const ac2Path = path.join(vault, 'Controls/Access/Remove leavers.md');
		fs.writeFileSync(ac2Path, fs.readFileSync(ac2Path, 'utf8').replace(/^  removed_from_source: true\r?\n/m, ''));

		// 3. Multiple revisions recorded among active controls: stops before writing anything
		// and prints a script-ready replay command with an actual revision digest.
		const beforeTwo = readTree(vault);
		const twoRevs = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', v1File, '--set', setId], twoRevs.io)).toBe(1);
		expect(twoRevs.out).toEqual([]);
		expect(twoRevs.err.join('\n')).toContain('more than one recipe revision');
		expect(twoRevs.err.join('\n')).toMatch(new RegExp(`replay --vault <dir> --set ${setId} --source <file> --digest sha256-[0-9a-f]{64}`));
		expect(twoRevs.err.join('\n')).toContain('--recipe <id|path>');
		expect(readTree(vault)).toEqual(beforeTwo);
	}, 60000);

	it('keeps mapping file (.sssom.tsv and typed mapping table) refresh with --set working as before', async () => {
		const work = tempDir('refresh-mappings');
		const vault = path.join(work, 'vault');
		const sssomSource = path.join(REPO, 'tests/fixtures/mapping-exchange/common.sssom.tsv');

		const first = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', sssomSource, '--destination', 'Mappings/SSSOM', '--deterministic'], first.io)).toBe(0);
		const sssomSetId = /Set id: (iset-[a-z0-9]+)\./.exec(first.out.join('\n'))![1];

		const second = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', sssomSource, '--set', sssomSetId, '--destination', 'Mappings/SSSOM', '--deterministic'], second.io)).toBe(0);
		expect(second.out.join('\n')).not.toContain('Using the kept recipe');

		// Typed mapping table exported from that set refreshes with --set as before.
		const strmOut = path.join(work, 'exported.typed-mappings.tsv');
		expect(await runCli(['export', '--vault', vault, '--folder', 'Mappings/SSSOM', '--format', 'strm', '--out', strmOut], captureIo().io)).toBe(0);
		const typedFirst = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', strmOut, '--destination', 'Mappings/STRM', '--set', 'new-set-qualified', '--deterministic'], typedFirst.io)).toBe(0);
		const typedSetId = /Set id: (iset-[a-z0-9]+)\./.exec(typedFirst.out.join('\n'))![1];
		const typedRefresh = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', strmOut, '--set', typedSetId, '--destination', 'Mappings/STRM', '--deterministic'], typedRefresh.io)).toBe(0);
		expect(typedRefresh.out.join('\n')).not.toContain('Using the kept recipe');

		// Passing a plain CSV against a mapping set refuses before writing anything.
		const csvFile = writeFile(work, 'controls.csv', V1_CSV);
		const before = readTree(vault);
		const wrongKind = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', csvFile, '--set', sssomSetId], wrongKind.io)).toBe(1);
		expect(wrongKind.err.join('\n')).toContain('imported from a mapping file');
		expect(readTree(vault)).toEqual(before);
	}, 60000);

	it('refreshes a set made by cw import without a recipe using its kept recipe', async () => {
		const work = tempDir('refresh-cli-default');
		const vault = path.join(work, 'vault');
		const v1File = writeFile(work, 'mine-v1.csv', V1_CSV);

		const first = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', v1File, '--destination', 'Controls', '--deterministic'], first.io)).toBe(0);
		expect(first.err).toEqual([]);
		const setId = /Set id: (iset-[a-z0-9]+)\./.exec(first.out.join('\n'))![1];
		const beforePaths = mdFiles(vault, 'Controls/');
		expect(beforePaths).toContain('Controls/AC/AC-1.md');

		// Add user prose and an external note linking to AC-2.
		const ac2Path = path.join(vault, 'Controls/AC/AC-2.md');
		fs.writeFileSync(ac2Path, `${fs.readFileSync(ac2Path, 'utf8')}\nLocal note: verified with [[HR Checklist]].\n`);
		writeFile(vault, 'Notes/Index.md', 'See [[Controls/AC/AC-2]].\n');

		// Unchanged refresh reuses the kept recipe and writes nothing.
		const unchanged = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', v1File, '--set', setId, '--deterministic'], unchanged.io)).toBe(0);
		expect(unchanged.err).toEqual([]);
		expect(unchanged.out.join('\n')).toContain(`Using the kept recipe custom-mine-v1`);
		expect(unchanged.out.join('\n')).toContain('0 created, 0 updated, 3 up to date, 0 skipped.');

		// Refresh with an edited description, a new row, and a dropped row keeps the same layout.
		const v2File = writeFile(work, 'mine-v2.csv', [
			'Control ID,Control Name,Domain,Description,Notes,Owner,Last Reviewed',
			'AC-1,Review access,Access,Review access every week.,Check admin accounts.,IT,2026-06-01',
			'AC-2,Remove leavers,Access,Remove accounts within a day.,Coordinate with HR.,HR,2026-06-01',
			'AC-4,Encrypt laptops,Devices,Encrypt every laptop.,Enforce FileVault.,IT,2026-06-01',
		].join('\n') + '\n');
		const refreshed = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', v2File, '--set', setId, '--deterministic'], refreshed.io)).toBe(0);
		expect(refreshed.err).toEqual([]);
		expect(refreshed.out.join('\n')).toContain(`Using the kept recipe custom-mine-v1`);
		expect(refreshed.out.join('\n')).toContain('Controls no longer in the source (1):');
		expect(resolveWikilink(vault, 'Controls/AC/AC-2')).toBe('Controls/AC/AC-2.md');
		expect(fs.readFileSync(ac2Path, 'utf8')).toContain('Local note: verified with [[HR Checklist]].');
		expect(fs.existsSync(path.join(vault, 'Controls/AC/AC-4.md'))).toBe(true);
	}, 60000);

	it('refreshes a 0.1.9-style wizard set without identity_column using its kept recipe and handles a reworded title as 0.1.9 did', async () => {
		const work = tempDir('refresh-019-style');
		const vault = path.join(work, 'vault');
		// 0.1.9 wizard sets had no identity_column or tracking_columns (derivation: declared-facts-v1).
		const setId = await importViaWizard(vault, V1_CSV);
		expect(frontmatterOf(vault, 'Controls/Review access.md')._crosswalker.import_set).not.toHaveProperty('identity_column');
		writeFile(vault, 'Notes/Link.md', 'Linked to [[Controls/Remove leavers]].\n');

		const v2File = writeFile(work, 'mine-v2.csv', V1_CSV.replace('Review access,Access', 'Review access quarterly,Access'));
		const refreshed = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', v2File, '--set', setId], refreshed.io)).toBe(0);
		expect(refreshed.err).toEqual([]);
		expect(refreshed.out.join('\n')).toContain(`Using the kept recipe legacy-config`);
		expect(refreshed.out.join('\n')).toContain('Controls no longer in the source (1):');
		expect(mdFiles(vault, 'Controls/')).toEqual([
			'Controls/Lock screens.md',
			'Controls/Remove leavers.md',
			'Controls/Review access quarterly.md',
			'Controls/Review access.md',
		]);
		expect(resolveWikilink(vault, 'Controls/Remove leavers')).toBe('Controls/Remove leavers.md');
		expect(frontmatterOf(vault, 'Controls/Review access.md')._crosswalker.removed_from_source).toBe(true);
	}, 60000);

	it('ignores removed controls and leftover generated group notes when picking the kept recipe revision for cw import and cw replay', async () => {
		const work = tempDir('refresh-removed-and-groups');
		const vault = path.join(work, 'vault');
		const csv = path.join(work, 'controls.csv');

		// 1. Import AC-1..AC-3 (creates Controls/IT.md group note too).
		fs.writeFileSync(csv, [
			'Control ID,Control Name,Description,Owner',
			'AC-1,Review access,Review monthly.,IT',
			'AC-2,Remove leavers,Within a day.,HR',
			'AC-3,Lock screens,After ten minutes.,IT',
		].join('\n') + '\n');
		const first = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', csv, '--destination', 'Controls', '--deterministic'], first.io)).toBe(0);
		const setId = /Set id: (iset-[a-z0-9]+)\./.exec(first.out.join('\n'))![1];
		expect(fs.existsSync(path.join(vault, 'Controls/IT.md'))).toBe(true);
		const oldDigest = frontmatterOf(vault, 'Controls/AC/AC-3.md')._crosswalker.recipe.recipe_document_digest as string;

		// 2. Refresh without AC-3: AC-3 stays with removed_from_source: true and Controls/IT.md becomes an unused group note (both keep oldDigest).
		fs.writeFileSync(csv, [
			'Control ID,Control Name,Description,Owner',
			'AC-1,Review access,Review monthly.,IT',
			'AC-2,Remove leavers,Within a day.,HR',
		].join('\n') + '\n');
		expect(await runCli(['import', '--vault', vault, '--source', csv, '--set', setId, '--deterministic'], captureIo().io)).toBe(0);
		expect(frontmatterOf(vault, 'Controls/AC/AC-3.md')._crosswalker.removed_from_source).toBe(true);
		expect(frontmatterOf(vault, 'Controls/IT.md')._crosswalker.recipe.recipe_document_digest).toBe(oldDigest);

		// 3. Refresh once with --recipe default and a new column Baseline (updates active controls AC-1..AC-2 to a NEW revision).
		fs.writeFileSync(csv, [
			'Control ID,Control Name,Description,Owner,Baseline',
			'AC-1,Review access,Review monthly.,IT,High',
			'AC-2,Remove leavers,Within a day.,HR,Moderate',
		].join('\n') + '\n');
		expect(await runCli(['import', '--vault', vault, '--source', csv, '--set', setId, '--recipe', 'default', '--deterministic'], captureIo().io)).toBe(0);
		const newDigest = frontmatterOf(vault, 'Controls/AC/AC-1.md')._crosswalker.recipe.recipe_document_digest as string;
		expect(newDigest).not.toBe(oldDigest);
		// AC-3 (removed) and IT.md (leftover group note) still carry oldDigest.
		expect(frontmatterOf(vault, 'Controls/AC/AC-3.md')._crosswalker.recipe.recipe_document_digest).toBe(oldDigest);
		expect(frontmatterOf(vault, 'Controls/IT.md')._crosswalker.recipe.recipe_document_digest).toBe(oldDigest);

		// 4. Refresh normally without --recipe: succeeds using newDigest instead of blocking on removed AC-3 or group note IT.md.
		const normal = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', csv, '--set', setId, '--deterministic'], normal.io)).toBe(0);
		expect(normal.err).toEqual([]);
		expect(normal.out.join('\n')).toContain(`(revision ${newDigest.slice(0, 15)})`);

		// 5. cw replay without --digest also succeeds using newDigest.
		const replayed = captureIo();
		expect(await runCli(['replay', '--vault', vault, '--set', setId, '--source', csv, '--deterministic'], replayed.io)).toBe(0);
		expect(replayed.err).toEqual([]);
		expect(replayed.out.join('\n')).toContain(`(revision ${newDigest.slice(0, 15)})`);

		// 6. Leftover group note alone (even with AC-3 deleted) still lets cw import and cw replay succeed.
		fs.rmSync(path.join(vault, 'Controls/AC/AC-3.md'));
		const groupOnly = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', csv, '--set', setId, '--deterministic'], groupOnly.io)).toBe(0);
		expect(groupOnly.err).toEqual([]);
		expect(groupOnly.out.join('\n')).toContain(`(revision ${newDigest.slice(0, 15)})`);
	}, 60000);

	it('names newly added unread columns once, keeps approval notices, ignores previously unread bundled columns, and stays silent when no prior column list exists', async () => {
		const work = tempDir('refresh-new-columns');
		const vault = path.join(work, 'vault');
		const csv = path.join(work, 'controls.csv');
		fs.writeFileSync(csv, [
			'Control ID,Control Name,Description,Owner,Last Reviewed',
			'AC-1,Review access,Review monthly.,IT,2026-01-05',
			'AC-2,Remove leavers,Within a day.,HR,2026-01-05',
		].join('\n') + '\n');

		const first = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', csv, '--destination', 'Controls', '--deterministic'], first.io)).toBe(0);
		const setId = /Set id: (iset-[a-z0-9]+)\./.exec(first.out.join('\n'))![1];

		// Approve AC-1 so adding an untracked column triggers the approval notice.
		const fm = frontmatterOf(vault, 'Controls/AC/AC-1.md');
		writeFile(vault, 'Evidence/e1.md', `---\n${yaml.dump({
			kind: 'junction-note',
			_crosswalker: { producer: { kind: 'plugin-engine' } },
			curie: 'cwk:1',
			subject: 's',
			object: 'o',
			subject_curie: fm.curie,
			predicate: 'has_evidence',
			coverage: 'full',
			status: 'approved',
			reviewed_against: { curie: fm.curie, review_cid: fm._crosswalker.review_cid },
		})}---\n`);

		// Refresh 1 with new column Baseline: names Baseline once AND still prints the approval notice.
		fs.writeFileSync(csv, [
			'Control ID,Control Name,Description,Owner,Last Reviewed,Baseline',
			'AC-1,Review access,Review monthly.,IT,2026-01-05,High',
			'AC-2,Remove leavers,Within a day.,HR,2026-01-05,Moderate',
		].join('\n') + '\n');
		const added = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', csv, '--set', setId, '--deterministic'], added.io)).toBe(0);
		expect(added.err).toEqual([]);
		const addedOut = added.out.join('\n');
		expect(addedOut).toContain('does not read a new column in your file, so it was not imported: Baseline.');
		expect(addedOut).toContain('--recipe');
		expect(addedOut).toContain('1 approved evidence link needs another look because the requirement changed on 1 control:');

		// Refresh 2 with the exact same file: the new-column notice is NOT repeated.
		const repeated = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', csv, '--set', setId, '--deterministic'], repeated.io)).toBe(0);
		expect(repeated.err).toEqual([]);
		expect(repeated.out.join('\n')).not.toContain('not read by this set\'s kept recipe');

		// When no earlier source-columns.json exists, adding another new column says nothing.
		fs.rmSync(path.join(vault, '_crosswalker/import-sets', setId, 'source-columns.json'));
		fs.writeFileSync(csv, [
			'Control ID,Control Name,Description,Owner,Last Reviewed,Baseline,Priority',
			'AC-1,Review access,Review monthly.,IT,2026-01-05,High,P1',
			'AC-2,Remove leavers,Within a day.,HR,2026-01-05,Moderate,P2',
		].join('\n') + '\n');
		const noHistory = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', csv, '--set', setId, '--deterministic'], noHistory.io)).toBe(0);
		expect(noHistory.err).toEqual([]);
		expect(noHistory.out.join('\n')).not.toContain('not read by this set\'s kept recipe');

		// Bundled recipe with an already-unread column Extra: adding Baseline names only Baseline, never Extra.
		const bundledVault = path.join(work, 'bundled-vault');
		const bCsv = path.join(work, 'sp80053.csv');
		fs.writeFileSync(bCsv, [
			'Control Identifier,Control Name,Control Text,Discussion,Related Controls,Extra',
			'AC-1,Policy and Procedures,Develop policy.,Details.,PM-9,ignored-before',
		].join('\n') + '\n');
		const b1 = captureIo();
		expect(await runCli(['import', '--vault', bundledVault, '--source', bCsv, '--recipe', 'nist-800-53-r5-flat', '--destination', 'Catalogs/800-53', '--deterministic'], b1.io)).toBe(0);
		const bSetId = /Set id: (iset-[a-z0-9]+)\./.exec(b1.out.join('\n'))![1];

		fs.writeFileSync(bCsv, [
			'Control Identifier,Control Name,Control Text,Discussion,Related Controls,Extra,Baseline',
			'AC-1,Policy and Procedures,Develop policy.,Details.,PM-9,ignored-before,High',
		].join('\n') + '\n');
		const b2 = captureIo();
		expect(await runCli(['import', '--vault', bundledVault, '--source', bCsv, '--set', bSetId, '--deterministic'], b2.io)).toBe(0);
		expect(b2.err).toEqual([]);
		const b2Out = b2.out.join('\n');
		expect(b2Out).toContain('does not read a new column in your file, so it was not imported: Baseline.');
		expect(b2Out).not.toContain('Extra');
	}, 60000);

	it('allows dropping a recorded tracking column when the kept recipe marks it optional, keeping approvals unaffected', async () => {
		const work = tempDir('refresh-drop-tracking');
		const vault = path.join(work, 'vault');
		const setId = await importViaWizard(vault, V1_CSV, {
			identityColumn: 'Control ID',
			trackingColumns: ['Owner', 'Last Reviewed'],
		});

		// Approve all three controls.
		fs.mkdirSync(path.join(vault, 'Evidence'), { recursive: true });
		for (const [index, relPath] of mdFiles(vault, 'Controls/').entries()) {
			const fm = frontmatterOf(vault, relPath);
			writeFile(vault, `Evidence/link-${index}.md`, `---\n${yaml.dump({
				kind: 'junction-note',
				_crosswalker: { producer: { kind: 'plugin-engine' } },
				curie: `cwk:${index}`,
				subject: 's',
				object: 'o',
				subject_curie: fm.curie,
				predicate: 'has_evidence',
				coverage: 'full',
				status: 'approved',
				reviewed_against: { curie: fm.curie, review_cid: fm._crosswalker.review_cid },
			})}---\n`);
		}

		// Drop Owner from the CSV (wizard's kept recipe marks {Owner|optional}).
		const withoutOwner = writeFile(work, 'mine.csv', [
			'Control ID,Control Name,Domain,Description,Notes,Last Reviewed',
			'AC-1,Review access,Access,Review access every month.,Check admin accounts.,2026-01-05',
			'AC-2,Remove leavers,Access,Remove accounts within a day.,Coordinate with HR.,2026-01-05',
			'AC-3,Lock screens,Devices,Lock screens after ten minutes.,Apply via MDM.,2026-01-05',
		].join('\n') + '\n');
		const refreshed = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', withoutOwner, '--set', setId], refreshed.io)).toBe(0);
		expect(refreshed.err).toEqual([]);
		expect(refreshed.out.join('\n')).not.toContain('needs another look');
		expect(refreshed.out.join('\n')).not.toContain('need another look');
		expect(frontmatterOf(vault, 'Controls/Review access.md')._crosswalker.import_set.tracking_columns).toEqual(['Owner', 'Last Reviewed']);
	}, 60000);
});
