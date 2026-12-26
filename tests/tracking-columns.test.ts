/**
 * Tracking details (an owner, a last review date) do not cancel an approval in a
 * new import that recorded which columns they are. Everything else still does.
 *
 * Failure modes prevented: an approval that survives a real change to a
 * requirement, and a refresh that cancels approvals without saying so.
 *
 * Invented data only.
 */
import { TFile, TFolder } from 'obsidian';
import { generateFromRecipe, generateNotes, type GenerationResult } from '../src/generation/generation-engine';
import { discoverImportSets, resolveImportSet, type ImportSetOption } from '../src/generation/import-set';
import { computeConceptCid, computeReviewCid, computeReviewGroupCids } from '../src/generation/hash';
import { readTrackingColumns, requirementScope, trackedHeaders } from '../src/generation/tracking-columns';
import { approvalChangeLines } from '../src/generation/approval-changes';
import { suggestTrackingColumns } from '../src/import/tracking-column-choice';
import { validateTier1Frontmatter } from '../src/validation/validator';
import type { Recipe } from '../src/render';
import type { ParsedData } from '../src/types/config';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml = require('js-yaml') as { load: (s: string) => unknown; dump: (v: unknown) => string };

type Row = Record<string, unknown>;
type Entry = 'wizard' | 'recipe';
const BASE = 'Frameworks/mine';
const TRACKING = ['Owner', 'Last Reviewed'];

function makeApp() {
	const files = new Map<string, string>();
	const folders = new Set<string>(['']);
	const unindexed = new Set<string>();
	const app = {
		vault: {
			getMarkdownFiles: () => [...files.keys()].filter((path) => path.endsWith('.md')).map((path) => new TFile(path)),
			getAbstractFileByPath: (path: string) => files.has(path) ? new TFile(path) : folders.has(path) ? new TFolder(path) : null,
			create: async (path: string, content: string) => { files.set(path, content); return new TFile(path); },
			modify: async (file: { path: string }, content: string) => { files.set(file.path, content); },
			read: async (file: { path: string }) => files.get(file.path) ?? '',
			cachedRead: jest.fn(async (file: { path: string }) => files.get(file.path) ?? ''),
			createFolder: async (path: string) => { folders.add(path); },
		},
		fileManager: {
			renameFile: async (file: TFile, path: string) => { files.set(path, files.get(file.path)!); files.delete(file.path); file.path = path; },
		},
		metadataCache: {
			getFileCache: (file: { path: string }) => {
				const text = files.get(file.path);
				if (!text || unindexed.has(file.path)) return null;
				const match = /^---\n([\s\S]*?)\n---/.exec(text);
				return match ? { frontmatter: yaml.load(match[1]) as Row, sections: [{}] } : { sections: [{}] };
			},
		},
	};
	return { app: app as any, files, unindexed };
}
type Vault = ReturnType<typeof makeApp>;

const LIST: Row[] = ['Review access', 'Remove leavers', 'Lock screens', 'Encrypt laptops'].map((name, i) => ({
	'Control ID': `AC-${i + 1}`, 'Control Name': name, Requirement: `${name} every month.`, Owner: 'IT', 'Last Reviewed': '2026-01-05',
}));
/** The list with some rows edited, by control number. */
const edited = (changes: Record<number, Row>): Row[] => LIST.map((row, i) => ({ ...row, ...changes[i + 1] }));

const RECIPE: Recipe = {
	recipe: 'mine',
	source: { ontology: 'mine', levels: ['control'] },
	target: {
		layout: [{ level: 'control', mechanism: 'file', template: '{Control Name}.md' }],
		also_emit: {
			body: [{ template: '{Requirement|optional}', position: 'append' }],
			frontmatter: { managed: { control_name: '{Control Name}', owner: '{Owner|optional}', last_reviewed: '{Last Reviewed|optional}' } },
		},
	},
};

async function run(app: any, rows: Row[], options: {
	entry?: Entry; importSet?: ImportSetOption; tracking?: string[]; identityColumn?: string | null; overwriteMode?: 'replace' | 'skip';
} = {}): Promise<GenerationResult> {
	const data: ParsedData = { columns: [...new Set(rows.flatMap((row) => Object.keys(row)))], rows: rows.map((row) => ({ ...row })), rowCount: rows.length };
	const identityColumn = options.identityColumn === undefined ? 'Control ID' : options.identityColumn;
	const common = {
		basePath: BASE, importSet: options.importSet ?? ('new' as const), overwriteMode: options.overwriteMode ?? ('replace' as const),
		createFolders: true, sourceFileName: 'mine.csv',
		...(identityColumn ? { identityColumn } : {}),
		...(options.tracking ? { trackingColumns: options.tracking } : {}),
	};
	return options.entry === 'recipe'
		? generateFromRecipe(app, data, RECIPE, common)
		: generateNotes(app, data, {
			name: 'mine', mapping: { hierarchy: [], frontmatter: [], links: [], body: [], filename: { template: '{Control Name}', sanitize: true } },
		}, { ...common, recipeOverride: RECIPE });
}

function fm(files: Map<string, string>, path: string): Record<string, any> {
	const text = files.get(path.endsWith('.md') ? path : `${BASE}/${path}.md`);
	if (text === undefined) throw new Error(`No note ${path}; have ${[...files.keys()].join(', ')}`);
	return yaml.load(/^---\n([\s\S]*?)\n---/.exec(text)![1]) as Record<string, any>;
}
const block = (files: Map<string, string>, name: string) => fm(files, name)._crosswalker as Record<string, any>;

function editBlock(files: Map<string, string>, name: string, change: (block: Record<string, any>) => void): void {
	const path = `${BASE}/${name}.md`;
	const props = fm(files, name);
	change(props._crosswalker.import_set);
	files.set(path, files.get(path)!.replace(/^---\n[\s\S]*?\n---/, () => `---\n${yaml.dump(props)}---`));
}

/** What approving evidence in the evidence window records. */
function approve(files: Map<string, string>, name: string, extra: Row = {}, path = `Evidence/${name}.md`): void {
	const props = fm(files, name);
	files.set(path, `---\n${yaml.dump({
		kind: 'junction-note', _crosswalker: { producer: { kind: 'plugin-engine' } }, curie: `cwk:${name.replace(/ /g, '-')}`, subject: '[[somewhere else entirely]]', subject_curie: props.curie,
		predicate: 'has_evidence', object: '[[Log]]', coverage: 'full', status: 'approved',
		reviewed_against: { curie: props.curie, review_cid: props._crosswalker.review_cid }, ...extra,
	})}---\n`);
}
const NAMES = LIST.map((row) => row['Control Name'] as string);
const stands = (files: Map<string, string>, name: string): boolean =>
	fm(files, `Evidence/${name}.md`).reviewed_against.review_cid === block(files, name).review_cid;

async function imported(options: Parameters<typeof run>[2] = {}): Promise<Vault & { id: string }> {
	const vault = makeApp();
	const result = await run(vault.app, LIST, { tracking: TRACKING, ...options });
	expect(result.errors).toEqual([]);
	for (const name of NAMES) approve(vault.files, name);
	return { ...vault, id: result.importSetId! };
}

describe.each<[Entry, string | null]>([
	['wizard', 'Control ID'], ['wizard', null], ['recipe', 'Control ID'], ['recipe', null],
])('a list that recorded its tracking columns (%s, ID column %s)', (entry, identityColumn) => {
	it('keeps approvals through an owner or date change, and cancels them when the requirement changes', async () => {
		const { app, files, id } = await imported({ entry, identityColumn });
		expect(block(files, NAMES[0]).import_set.tracking_columns).toEqual(TRACKING);
		const before = NAMES.map((name) => block(files, name));

		const result = await run(app, edited({
			1: { Owner: 'Facilities' }, 2: { 'Last Reviewed': '2026-06-01' }, 3: { Requirement: 'Lock screens within five minutes.' },
			4: { Owner: 'Legal', Requirement: 'Encrypt every laptop and phone.' },
		}), { entry, importSet: { id } });
		expect(result.errors).toEqual([]);
		expect(NAMES.map((name) => stands(files, name))).toEqual([true, true, false, false]);

		// The note and its exact content fingerprint still follow the file.
		expect(fm(files, NAMES[0]).owner).toBe('Facilities');
		expect(fm(files, NAMES[1]).last_reviewed).toBe('2026-06-01');
		expect(NAMES.map((name, i) => block(files, name).concept_cid === before[i].concept_cid)).toEqual([false, false, false, false]);
		// None of the three explanation groups move for a tracking change either.
		expect(block(files, NAMES[0]).review_groups).toEqual(before[0].review_groups);
		expect(block(files, NAMES[2]).review_groups).not.toEqual(before[2].review_groups);
		expect(block(files, NAMES[0]).import_set.tracking_columns).toEqual(TRACKING);

		expect(result.approvalChanges).toMatchObject({
			tracking: { count: 2, columns: TRACKING },
			affected: { links: 2, reason: 'requirement', controls: [{ curie: fm(files, NAMES[3]).curie, links: 1 }, { curie: fm(files, NAMES[2]).curie, links: 1 }].sort((a, b) => a.curie.localeCompare(b.curie)) },
		});
	});

	it('says nothing when nothing changed', async () => {
		const { app, id } = await imported({ entry, identityColumn });
		const result = await run(app, LIST, { entry, importSet: { id } });
		expect(result.updated).toEqual([]);
		expect(result.approvalChanges).toBeUndefined();
	});
});

describe('when the file\'s columns change', () => {
	it('keeps approvals when a tracking column is gone, or differs only in case and spacing', async () => {
		const { app, files, id } = await imported();
		const without = LIST.map(({ Owner: _owner, 'Last Reviewed': date, ...row }) => ({ ...row, 'LAST  reviewed': date }));
		expect((await run(app, without, { importSet: { id } })).approvalChanges?.affected).toBeUndefined();
		expect(NAMES.every((name) => stands(files, name))).toBe(true);
		expect(block(files, NAMES[0]).import_set.tracking_columns).toEqual(TRACKING);
	});

	it('counts a renamed or a new column as part of the requirement, says which name is missing, and recovers when it is renamed back', async () => {
		const { app, files, id } = await imported();
		const renamed = LIST.map(({ Owner: owner, ...row }) => ({ ...row, 'Control Owner': owner }));
		const result = await run(app, renamed, { importSet: { id } });
		expect(NAMES.some((name) => stands(files, name))).toBe(false);
		expect(result.approvalChanges?.affected).toMatchObject({ links: 4, missingColumns: ['Owner'] });
		expect(approvalChangeLines(result.approvalChanges!).join('\n')).toContain('could not find exactly one column named "Owner"');

		await run(app, LIST, { importSet: { id } });
		expect(NAMES.every((name) => stands(files, name))).toBe(true);

		const added = await run(app, LIST.map((row) => ({ ...row, Baseline: 'High' })), { importSet: { id } });
		expect(added.approvalChanges?.affected?.links).toBe(4);
	});

	it('leaves a column out only when it is sure which one was meant', () => {
		const tracked = (columns: string[]) => trackedHeaders(['Owner'], columns, RECIPE, 'Control ID');
		expect(tracked(['OWNER', 'owner '])).toEqual({ headers: new Set(), missing: ['Owner'] });
		expect(tracked(['Owner', 'OWNER']).headers).toEqual(new Set(['Owner']));
		expect(tracked(['Control Owner'])).toEqual({ headers: new Set(), missing: ['Owner'] });
	});
});

describe('when the record cannot be trusted', () => {
	it.each(['Requirement', 'Control Name', 'Control ID'])('never tracks %s, even when every note lists it', async (column) => {
		const { app, files, id } = await imported();
		for (const name of NAMES) editBlock(files, name, (set) => { set.tracking_columns = [...TRACKING, column]; });
		const columns = Object.keys(LIST[0]);
		expect(trackedHeaders([...TRACKING, column], columns, RECIPE, 'Control ID').headers).toEqual(new Set(TRACKING));
		const result = await run(app, edited({ 1: { Requirement: 'Something else entirely.', Owner: 'Facilities' } }), { importSet: { id } });
		expect(stands(files, NAMES[0])).toBe(false);
		expect(NAMES.slice(1).every((name) => stands(files, name))).toBe(true);
		expect(result.approvalChanges).toMatchObject({ affected: { links: 1 } });
		expect(result.approvalChanges?.tracking).toBeUndefined();
	});

	it.each<[string, (set: Record<string, any>) => void]>([
		['a different list', (set) => { set.tracking_columns = ['Owner']; }],
		['no list', (set) => { delete set.tracking_columns; }],
		['text instead of a list', (set) => { set.tracking_columns = 'Owner'; }],
		['a list holding something else', (set) => { set.tracking_columns = ['Owner', 3]; }],
	])('one note with %s: imports, counts every column and says so', async (_label, damage) => {
		const { app, files, id } = await imported();
		editBlock(files, NAMES[2], damage);
		const result = await run(app, edited({ 1: { Owner: 'Facilities' } }), { importSet: { id } });
		expect(result.errors).toEqual([]);
		expect(NAMES.some((name) => stands(files, name))).toBe(false);
		expect(block(files, NAMES[0])).not.toHaveProperty('import_set.tracking_columns');
		expect(result.approvalChanges).toMatchObject({ columnsUnclear: true, affected: { links: 4, reason: 'unclear-columns' } });
		expect(result.approvalChanges?.tracking).toBeUndefined();
		expect(approvalChangeLines(result.approvalChanges!).join('\n')).toContain('could not tell which columns are tracking details');
	});

	it('says so even when no approval is affected, and in every note being damaged alike', async () => {
		const vault = makeApp();
		const first = await run(vault.app, LIST, { tracking: TRACKING });
		for (const name of NAMES) editBlock(vault.files, name, (set) => { set.tracking_columns = 'Owner'; });
		const result = await run(vault.app, LIST, { importSet: { id: first.importSetId! } });
		expect(result.approvalChanges).toMatchObject({ columnsUnclear: true });
		expect(result.approvalChanges?.affected).toBeUndefined();
	});

	it('reads only a list of distinct names', () => {
		expect(readTrackingColumns(undefined)).toEqual({ columns: null, damaged: false });
		expect(readTrackingColumns(['Owner'])).toEqual({ columns: ['Owner'], damaged: false });
		for (const bad of ['Owner', [], [''], ['Owner', 'Owner'], [['Owner']], { a: 1 }, null]) expect(readTrackingColumns(bad)).toEqual({ columns: null, damaged: true });
	});
});

describe('what the set records', () => {
	it('is fixed when the set is made: a refresh neither adds nor changes it', async () => {
		const { app, files, id } = await imported();
		await run(app, edited({ 1: { Owner: 'X' } }), { importSet: { id }, tracking: ['Requirement'] });
		expect(block(files, NAMES[0]).import_set.tracking_columns).toEqual(TRACKING);

		const plain = makeApp();
		const first = await run(plain.app, LIST);
		await run(plain.app, edited({ 1: { Owner: 'X' } }), { importSet: { id: first.importSetId! }, tracking: TRACKING });
		expect(block(plain.files, NAMES[0]).import_set).not.toHaveProperty('tracking_columns');
	});

	it('never includes the ID, title or body column, or one the file does not have', async () => {
		const vault = makeApp();
		await run(vault.app, LIST, { tracking: ['control id', 'Control Name', 'Requirement', 'Nowhere', 'Owner'] });
		expect(block(vault.files, NAMES[0]).import_set.tracking_columns).toEqual(['Owner']);
	});

	it('is not recorded for nested, outline or mapping sources', async () => {
		const { app } = makeApp();
		const nest = [{ level: 'part', id: '{id}' }] as any;
		expect(await resolveImportSet(app, BASE, 'new', 'mine', nest, undefined, undefined, undefined, TRACKING)).not.toHaveProperty('tracking_columns');
		expect(await resolveImportSet(app, BASE, 'new', 'mine', { id: '{id}', levels: ['a'] }, undefined, undefined, undefined, TRACKING)).not.toHaveProperty('tracking_columns');
		expect(await resolveImportSet(app, BASE, 'new', 'mine', undefined, undefined, undefined, undefined, TRACKING)).toMatchObject({ tracking_columns: TRACKING });
	});

	it('is valid in the schema, and a damaged one is not', async () => {
		const { files } = await imported();
		const props = fm(files, NAMES[0]);
		expect(validateTier1Frontmatter(props).valid).toBe(true);
		for (const bad of ['Owner', [], ['Owner', 'Owner']]) {
			props._crosswalker.import_set.tracking_columns = bad;
			expect(validateTier1Frontmatter(props).valid).toBe(false);
		}
	});

	it('is found again by discovery', async () => {
		const { app } = await imported();
		expect((await discoverImportSets(app))[0]).toMatchObject({ tracking_columns: TRACKING });
	});
});

describe('sets without tracking columns', () => {
	const record = { curie: 'mine:AC-1', scope: { 'Control ID': 'AC-1', 'Control Name': 'Review access', Description: 'Review access every quarter.', Owner: 'IT', 'Last Reviewed': '2026-01-05' } };
	const recipe = { target: { layout: [], also_emit: { body: [{ template: '{Description}', position: 'append' }], frontmatter: { managed: { control_id: '{Control ID}', owner: '{Owner|optional}' } } } } } as unknown as Recipe;

	it('hash exactly as 0.1.9 did', () => {
		expect(requirementScope(record.scope, new Set())).toBe(record.scope);
		// Written down from the released code, before tracking columns existed.
		expect(computeConceptCid(record)).toBe('sha256-b382ccbf957e23cc9b4f83814c371445c58f5dc42a81555c3776e4d39d391f63');
		expect(computeReviewCid(record)).toBe('sha256-b382ccbf957e23cc9b4f83814c371445c58f5dc42a81555c3776e4d39d391f63');
		expect(computeReviewGroupCids(record, recipe)).toEqual({
			wording: 'sha256-f9696fb5af7f02bc72de2fce15fa4b6ba793abc3da9c9fcdb70e6dd4ca9a9dbd',
			scope: 'sha256-cde8742893288523515d07e2e4d0ec7fe8e6655b2f28217fc9d2cd23a1303323',
			housekeeping: 'sha256-ee6db4e2c9fb212c841a3c906df27187eee75f466c67b0a48fc7c1c17c528953',
		});
	});

	it('still cancel an approval for any column, and now say so', async () => {
		const { app, files, id } = await imported({ tracking: undefined });
		const result = await run(app, edited({ 1: { Owner: 'Facilities' } }), { importSet: { id } });
		expect(NAMES.map((name) => stands(files, name))).toEqual([false, true, true, true]);
		expect(result.approvalChanges).toEqual({ affected: {
			links: 1, reason: 'every-column', missingColumns: [], controls: [{ curie: 'mine:AC-1', title: 'Review access', path: `${BASE}/Review access.md`, links: 1 }],
		} });
	});
});

describe('which approvals a refresh counts', () => {
	const change = edited({ 1: { Requirement: 'Changed.' }, 2: { Requirement: 'Changed too.' } });

	it('only links that were approved, current and complete before it', async () => {
		const vault = makeApp();
		const { importSetId } = await run(vault.app, LIST, { tracking: TRACKING });
		const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
		const [name] = NAMES;
		const add = (label: string, extra: Row) => approve(vault.files, name, extra, `Evidence/${label}.md`);
		add('counts', {});
		add('counts dated', { review_date: day(-10), expires_at: day(10), coverage: 'partial' });
		add('proposed', { status: 'proposed' });
		add('listed status', { status: ['approved'] });
		add('no coverage', { coverage: 'none' });
		add('another relationship', { predicate: 'related_to' });
		add('expired', { expires_at: day(-1) });
		add('stale', { review_date: day(-200) });
		add('no baseline', { reviewed_against: undefined });
		add('no Crosswalker record', { _crosswalker: undefined });
		add('no ID', { curie: undefined });
		add('no document', { object: undefined });
		add('already changed', { reviewed_against: { curie: 'mine:AC-1', review_cid: `sha256-${'0'.repeat(64)}` } });
		add('approved for another control', { reviewed_against: { curie: 'mine:AC-9', review_cid: block(vault.files, name).review_cid } });
		add('of another control', { subject_curie: 'mine:AC-9' });
		const result = await run(vault.app, change, { importSet: { id: importSetId! } });
		expect(result.approvalChanges?.affected).toMatchObject({ links: 2, controls: [{ curie: 'mine:AC-1', links: 2 }] });
	});

	it('reads a link Obsidian has not indexed yet, and says when one could not be read', async () => {
		const { app, files, unindexed, id } = await imported();
		unindexed.add(`Evidence/${NAMES[0]}.md`);
		expect((await run(app, change, { importSet: { id } })).approvalChanges?.affected?.links).toBe(2);

		const again = await imported();
		again.unindexed.add(`Evidence/${NAMES[0]}.md`);
		const read = again.app.vault.cachedRead;
		again.app.vault.cachedRead = async (file: TFile) => { if (file.path.startsWith('Evidence/')) throw new Error('busy'); return read(file); };
		const partial = await run(again.app, change, { importSet: { id: again.id } });
		expect(partial.success).toBe(true);
		expect(partial.approvalChanges).toMatchObject({ affected: { links: 1 }, unread: 1 });
		expect(approvalChangeLines(partial.approvalChanges!).join('\n')).toContain('1 note could not be read');
	});

	it('never fails the refresh, and never looks at links when no control changed', async () => {
		const { app, files, id } = await imported();
		const list = app.vault.getMarkdownFiles;
		const cache = app.metadataCache.getFileCache;
		let evidenceReads = 0;
		app.metadataCache.getFileCache = (file: TFile) => { if (file.path.startsWith('Evidence/')) evidenceReads++; return cache(file); };
		await run(app, LIST, { importSet: { id } });
		const baseline = evidenceReads;
		await run(app, edited({ 1: { Owner: 'X' } }), { importSet: { id } });
		expect(evidenceReads).toBe(baseline * 2);

		files.set('Evidence/broken.md', '---\nkind: junction-note\nsubject_curie: [\n---\n');
		app.metadataCache.getFileCache = (file: TFile) => { if (file.path === 'Evidence/broken.md') return null; return cache(file); };
		app.vault.getMarkdownFiles = list;
		const result = await run(app, change, { importSet: { id } });
		expect(result.success).toBe(true);
		expect(result.approvalChanges).toMatchObject({ affected: { links: 2 }, unread: 1 });
	});

	it('counts nothing for notes the refresh left alone', async () => {
		const { app, id } = await imported();
		expect((await run(app, change, { importSet: { id }, overwriteMode: 'skip' })).approvalChanges).toBeUndefined();
	});

	it('does not call a formatting change a tracking change', async () => {
		const { app, files, id } = await imported();
		const result = await run(app, edited({ 1: { Requirement: 'Review  access every month.' } }), { importSet: { id } });
		expect(stands(files, NAMES[0])).toBe(true);
		expect(result.approvalChanges).toBeUndefined();
	});

	it('names at most 20 controls on the command line and says where the rest are', async () => {
		const vault = makeApp();
		const many = Array.from({ length: 23 }, (_, i) => ({ 'Control ID': `B-${i}`, 'Control Name': `Rule ${i}`, Requirement: 'Old', Owner: 'IT', 'Last Reviewed': '' }));
		const { importSetId } = await run(vault.app, many, { tracking: TRACKING });
		for (const row of many) approve(vault.files, row['Control Name']);
		const result = await run(vault.app, many.map((row) => ({ ...row, Requirement: 'New' })), { importSet: { id: importSetId! } });
		const lines = approvalChangeLines(result.approvalChanges!);
		expect(lines[0]).toBe('23 approved evidence links need another look because the requirement changed on 23 controls:');
		expect(lines.filter((line) => line.startsWith('- '))).toHaveLength(20);
		expect(lines.join('\n')).toContain('And 3 more controls.');
	});
});

describe('suggesting tracking columns', () => {
	const suggested = async (header: string, values: unknown[]): Promise<boolean> => {
		const rows = values.map((value, i) => ({ 'Control ID': `AC-${i}`, 'Control Name': `Rule ${i}`, [header]: value }));
		return (await suggestTrackingColumns({ columns: ['Control ID', 'Control Name', header], rows, rowCount: rows.length })).includes(header);
	};
	const DATES = ['2026-01-05', '2026-02-10', ''];
	const PEOPLE = ['Dana Lee', 'Facilities', ''];

	it.each<[string, unknown[]]>([
		['Owner', PEOPLE], ['Control Owner', PEOPLE], ['control_owner', PEOPLE], ['Assigned To', PEOPLE], ['Assignee', ['dana@example.com']],
		['Responsible Person', PEOPLE], ['Reviewer', PEOPLE], ['Owner', ['', '']],
		['Last Reviewed', DATES], ['LastUpdated', ['1/5/2026', '12 Mar 2026']], ['Last Modified', ['Mar 4, 2026', 'n/a']], ['Last Review Date', [46027, 46100]],
		['Review Date', DATES], ['Next Review', DATES], ['Next Review Date', ['', '']], ['Due Date', ['2026-01-05T00:00:00Z', 'TBD']],
		['Status', ['In progress', 'Done', 'Not started']], ['Implementation Status', ['Implemented', 'Partially implemented', 'Planned']], ['Remediation status', ['Open', 'Closed', '']],
	])('starts on "%s" holding %j', async (header, values) => {
		expect(await suggested(header, values)).toBe(true);
	});

	it.each<[string, unknown[]]>([
		['Review Frequency', ['Annual', 'Quarterly']], ['Review Cadence', DATES], ['Review Interval', ['90 days']], ['Next Review', ['Annually', 'Every quarter']], ['Review Date', ['Every January']],
		['Last Reviewed', ['Quarterly', '2026-01-05']], ['Effective Date', DATES], ['Withdrawal Date', DATES], ['Version', ['1.0', '1.1']], ['Last Version', DATES],
		['Applicability', ['Yes', 'No']], ['Priority', ['P1', 'P2']], ['Baseline', ['Low', 'High']], ['Severity', ['High']], ['Notes', ['Ask Dana']], ['Comments', ['']],
		['Status', ['Active', 'Withdrawn']], ['Status', ['Done', 'Deprecated']], ['Control Status', ['Superseded by AC-3', 'Done']], ['Status', ['Retired']], ['Status', ['Replaced', 'Done']],
		['Status', ['', '']], ['Status', ['Final', 'Draft']], ['Status', ['Not applicable', 'Done']], ['Implementation Status', ['See the requirement text']],
		['Owner', ['Customer', 'Provider', 'Shared']], ['Owner', ['Dana', 'Cloud Provider']], ['Control Owner', ['Customer-Managed']], ['Owner', ['Third Party']], ['Owner', ['Organization-Defined']], ['Owner', ['The system owner must review access every quarter and record the result in the log.']], ['Owner', ['Annually']],
		['Responsibility', PEOPLE], ['Owner Approval Required', ['Yes']], ['Reviewer Requirements', ['Two people']], ['Description', ['Review access']], ['Requirement', ['Review access']],
		['Propriétaire', PEOPLE], ['Владелец Owner', PEOPLE], ['Reviewed', ['Yes', 'No']], ['Updated', DATES], ['Date', DATES],
	])('never starts on "%s" holding %j', async (header, values) => {
		expect(await suggested(header, values)).toBe(false);
	});

	it('reads every row, so one withdrawn requirement near the end is enough', async () => {
		expect(await suggested('Status', [...Array.from({ length: 900 }, () => 'Done'), 'Withdrawn'])).toBe(false);
	});

	it('suggests nothing when the rows can be read only once, or for a mapping', async () => {
		const once = { async *[Symbol.asyncIterator]() { yield { Owner: 'IT' }; } };
		expect(await suggestTrackingColumns({ columns: ['Owner'], rows: once, rowCount: 1 } as unknown as ParsedData)).toEqual([]);
		expect(await suggestTrackingColumns({ columns: ['subject_id', 'object_id', 'Owner'], rows: [{ subject_id: 'a:1', object_id: 'b:1', Owner: 'IT' }], rowCount: 1 })).toEqual([]);
	});
});
