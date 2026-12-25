/**
 * Controls that left the source on refresh: pure matcher + both generation paths.
 *
 * Covers:
 * - Pure matcher rules: A-1 to A-01 (title + number), punctuation/case variants,
 *   same title with new number, same number with different title (and blank-title
 *   wording), repeated refresh idempotency, shifted numbers (old A-2 becomes A-3
 *   and a new A-2 appears, plus existedBeforeRun suppression under reason 3),
 *   split and merge, duplicate titles, blank titles, multiple candidates capped at 3,
 *   same-file-name refusals, hub notes excluded from matching, and 2,000 controls quickly.
 * - Both generation paths (`generateNotes` and `generateFromRecipe`) and both file
 *   name patterns (named by id, named by title), verifying read-only behavior (old notes
 *   and evidence links untouched) and `orphansChecked === false` handling.
 */

import { TFile, TFolder } from 'obsidian';
import {
	extractControlTitle,
	formatLeftControlsCliLines,
	LEFT_CONTROL_NONE_TEXT,
	LEFT_CONTROLS_GUIDANCE,
	leftControlMultipleText,
	leftControlReasonText,
	matchLeftControls,
	normalizeControlNumber,
	normalizeTitle,
	type LeftControlInput,
	type SourceControlInput,
} from '../src/generation/left-controls';
import { generateFromRecipe, generateNotes } from '../src/generation/generation-engine';
import { ImportFlow } from '../src/import/import-wizard';
import { DEFAULT_SETTINGS } from '../src/settings/settings-data';
import type { Recipe } from '../src/render';
import type { ImportRecipe, ParsedData } from '../src/types/config';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml = require('js-yaml') as { load: (s: string) => unknown };

function makeVault() {
	const files = new Map<string, string>();
	const folders = new Set<string>(['']);
	const renameFile = jest.fn(async (file: TFile, newPath: string) => {
		const content = files.get(file.path);
		if (content === undefined) throw new Error(`Missing source file: ${file.path}`);
		if (files.has(newPath)) throw new Error(`Destination file already exists: ${newPath}`);
		files.delete(file.path);
		files.set(newPath, content);
		file.path = newPath;
	});
	const app = {
		vault: {
			getMarkdownFiles: () => [...files.keys()].map((path) => new TFile(path)),
			getAbstractFileByPath: (path: string) => {
				if (files.has(path)) return new TFile(path);
				if (folders.has(path)) return new TFolder(path);
				return null;
			},
			create: async (path: string, content: string) => {
				if (files.has(path)) throw new Error(`File already exists: ${path}`);
				files.set(path, content);
				return new TFile(path);
			},
			modify: async (file: { path: string }, content: string) => { files.set(file.path, content); },
			read: async (file: { path: string }) => files.get(file.path) ?? '',
			cachedRead: async (file: { path: string }) => files.get(file.path) ?? '',
			createFolder: async (path: string) => { folders.add(path); },
		},
		fileManager: { renameFile },
		metadataCache: {
			getFileCache: (file: { path: string }) => {
				const text = files.get(file.path);
				if (!text) return null;
				const match = /^---\n([\s\S]*?)\n---/.exec(text.replace(/\r\n/g, '\n'));
				if (!match) return { frontmatter: {} };
				return { frontmatter: (yaml.load(match[1]) as Record<string, unknown>) ?? {} };
			},
		},
	};
	return { app: app as any, files, renameFile };
}

describe('left-controls normalizers', () => {
	it('normalizes titles case- and whitespace-insensitively and ignores blanks', () => {
		expect(normalizeTitle('  Access   Control \t Policy  ')).toBe('access control policy');
		expect(normalizeTitle('')).toBeNull();
		expect(normalizeTitle('   \n\t  ')).toBeNull();
		expect(normalizeTitle(null)).toBeNull();
	});

	it('normalizes control numbers across zero padding, punctuation, and case without conflating distinct integers', () => {
		expect(normalizeControlNumber('policy:A-1')).toBe(normalizeControlNumber('policy:A-01'));
		expect(normalizeControlNumber('policy:A-1')).toBe(normalizeControlNumber('policy:a_001'));
		expect(normalizeControlNumber('policy:A-1')).toBe(normalizeControlNumber('policy:A.1'));
		expect(normalizeControlNumber('policy:A-1')).toBe(normalizeControlNumber('policy:A1'));
		expect(normalizeControlNumber('nist:AC-2(1)')).toBe(normalizeControlNumber('nist:AC-02.01'));
		expect(normalizeControlNumber('csf:GV.OC-1')).toBe(normalizeControlNumber('csf:GVOC-01'));
		expect(normalizeControlNumber('policy:A-0')).toBe(normalizeControlNumber('policy:A-00'));

		// Separate numbers must stay distinct.
		expect(normalizeControlNumber('policy:A-1.2')).not.toBe(normalizeControlNumber('policy:A-12'));
		expect(normalizeControlNumber('policy:A-1.02')).not.toBe(normalizeControlNumber('policy:A-102'));
		expect(normalizeControlNumber('policy:A-10')).not.toBe(normalizeControlNumber('policy:A-1'));
		expect(normalizeControlNumber('policy:---')).toBeNull();
	});

	it('extracts title from title or name frontmatter without falling back to path', () => {
		expect(extractControlTitle({ title: '  Access control  ' })).toBe('Access control');
		expect(extractControlTitle({ name: 'Account management' })).toBe('Account management');
		expect(extractControlTitle({ title: '   ', name: 'Ignored when title is explicitly blank' })).toBeNull();
		expect(extractControlTitle({})).toBeNull();
		expect(extractControlTitle({ control_name: 'Access policy' })).toBe('Access policy');
		expect(extractControlTitle({ family_name: 'Access', owner_name: 'IT', control_owner: 'IT' })).toBeNull();
	});
});

describe('matchLeftControls (pure matcher)', () => {
	it('matches A-1 to A-01 under the strongest reason (same title and normalized number)', () => {
		const entries = matchLeftControls({
			leftControls: [{ curie: 'policy:A-1', path: 'Frameworks/A-1.md', title: 'Account Management' }],
			sourceControls: [
				{ curie: 'policy:A-01', path: 'Frameworks/A-01.md', title: '  account   management ', existedBeforeRun: false },
				{ curie: 'policy:A-02', path: 'Frameworks/A-02.md', title: 'Access Enforcement', existedBeforeRun: true },
			],
		});

		expect(entries).toEqual([
			{
				curie: 'policy:A-1',
				path: 'Frameworks/A-1.md',
				title: 'Account Management',
				status: 'match',
				reason: 'same-title-and-number',
				match: { curie: 'policy:A-01', path: 'Frameworks/A-01.md', title: 'account   management' },
			},
		]);
		expect(leftControlReasonText(entries[0])).toContain('Same title');
		expect(leftControlReasonText(entries[0])).toContain('zero padding');
	});

	it('gives the same answer when repeating a refresh (existing source controls still match under reasons 1 and 2)', () => {
		const entries = matchLeftControls({
			leftControls: [
				{ curie: 'policy:A-1', path: 'Frameworks/A-1.md', title: 'Account Management' },
				{ curie: 'policy:A-2', path: 'Frameworks/A-2.md', title: 'Access Enforcement' },
			],
			sourceControls: [
				{ curie: 'policy:A-01', path: 'Frameworks/A-01.md', title: 'Account Management', existedBeforeRun: true },
				{ curie: 'policy:B-9', path: 'Frameworks/B-9.md', title: 'Access Enforcement', existedBeforeRun: true },
			],
		});

		expect(entries[0].reason).toBe('same-title-and-number');
		expect(entries[0].match?.curie).toBe('policy:A-01');
		expect(entries[1].reason).toBe('same-title');
		expect(entries[1].match?.curie).toBe('policy:B-9');
	});

	it('matches same title with a new number (reason 2)', () => {
		const entries = matchLeftControls({
			leftControls: [{ curie: 'policy:A-4', path: 'Frameworks/A-4.md', title: 'Audit Logging' }],
			sourceControls: [
				{ curie: 'policy:AU-12', path: 'Frameworks/AU-12.md', title: 'audit logging', existedBeforeRun: false },
			],
		});

		expect(entries).toHaveLength(1);
		expect(entries[0].status).toBe('match');
		expect(entries[0].reason).toBe('same-title');
		expect(entries[0].match?.curie).toBe('policy:AU-12');
	});

	it('matches normalized number when titles differ on a new control and explicitly states the titles differ', () => {
		const entries = matchLeftControls({
			leftControls: [{ curie: 'policy:A-1', path: 'Frameworks/A-1.md', title: 'Account Management' }],
			sourceControls: [
				{ curie: 'policy:A-01', path: 'Frameworks/A-01.md', title: 'Identity and Account Lifecycle', existedBeforeRun: false },
			],
		});

		expect(entries[0].status).toBe('match');
		expect(entries[0].reason).toBe('same-number-different-title');
		expect(entries[0].match?.curie).toBe('policy:A-01');
		expect(leftControlReasonText(entries[0])).toContain('titles differ');
	});

	it('handles shifted numbers: old A-2 becomes A-3 (or A-03) and a new A-2 (or A-02) appears', () => {
		// Case 1: renumbered + shifted (old A-2 -> A-03, new A-02 inserted with different title, old A-3 removed).
		const shifted = matchLeftControls({
			leftControls: [
				{ curie: 'policy:A-1', path: 'Frameworks/A-1.md', title: 'Policy' },
				{ curie: 'policy:A-2', path: 'Frameworks/A-2.md', title: 'Account Management' },
				{ curie: 'policy:A-3', path: 'Frameworks/A-3.md', title: 'Access Enforcement' },
			],
			sourceControls: [
				{ curie: 'policy:A-01', path: 'Frameworks/A-01.md', title: 'Policy', existedBeforeRun: false },
				{ curie: 'policy:A-02', path: 'Frameworks/A-02.md', title: 'New Inserted Control', existedBeforeRun: false },
				{ curie: 'policy:A-03', path: 'Frameworks/A-03.md', title: 'Account Management', existedBeforeRun: false },
			],
		});

		const byCurie = new Map(shifted.map((e) => [e.curie, e]));
		expect(byCurie.get('policy:A-1')?.match?.curie).toBe('policy:A-01');
		expect(byCurie.get('policy:A-1')?.reason).toBe('same-title-and-number');
		// Old A-2 matches A-03 by same title, NOT the newly inserted A-02.
		expect(byCurie.get('policy:A-2')?.match?.curie).toBe('policy:A-03');
		expect(byCurie.get('policy:A-2')?.reason).toBe('same-title');
		// Old A-3 stays silent rather than falsely matching A-03 (already claimed by A-2).
		expect(byCurie.get('policy:A-3')?.status).toBe('none');
	});

	it('never suggests a control that already had a note before this run under reason 3 alone', () => {
		const entries = matchLeftControls({
			leftControls: [{ curie: 'policy:A-02', path: 'Frameworks/A-02.md', title: 'Removed Control' }],
			sourceControls: [
				{ curie: 'policy:A-2', path: 'Frameworks/A-2.md', title: 'Existing Different Control', existedBeforeRun: true },
			],
		});

		expect(entries[0].status).toBe('none');
		expect(entries[0].match).toBeUndefined();
		// A second refresh looks the same, so it names the control instead of claiming there is none.
		expect(formatLeftControlsCliLines(entries, true).join('\n')).toContain('policy:A-2 (Existing Different Control) has the same number written differently, but it was already in your vault');
	});

	it('chooses silence on split and merge rather than guessing a one-to-one replacement', () => {
		// Split: A-1 splits into A-1a and A-1b (different titles and numbers).
		const splitDiff = matchLeftControls({
			leftControls: [{ curie: 'policy:A-1', path: 'Frameworks/A-1.md', title: 'Encryption' }],
			sourceControls: [
				{ curie: 'policy:A-1a', path: 'Frameworks/A-1a.md', title: 'Encryption at Rest', existedBeforeRun: false },
				{ curie: 'policy:A-1b', path: 'Frameworks/A-1b.md', title: 'Encryption in Transit', existedBeforeRun: false },
			],
		});
		expect(splitDiff[0].status).toBe('none');

		// Split sharing the same title: title is shared by several controls, so ignored.
		const splitSameTitle = matchLeftControls({
			leftControls: [{ curie: 'policy:A-1', path: 'Frameworks/A-1.md', title: 'Encryption' }],
			sourceControls: [
				{ curie: 'policy:A-1a', path: 'Frameworks/A-1a.md', title: 'Encryption', existedBeforeRun: false },
				{ curie: 'policy:A-1b', path: 'Frameworks/A-1b.md', title: 'Encryption', existedBeforeRun: false },
			],
		});
		expect(splitSameTitle[0].status).toBe('none');

		// Merge: A-1 and A-2 both leave, replaced by one control A-10 with the same title.
		const mergeSameTitle = matchLeftControls({
			leftControls: [
				{ curie: 'policy:A-1', path: 'Frameworks/A-1.md', title: 'Logging' },
				{ curie: 'policy:A-2', path: 'Frameworks/A-2.md', title: 'Logging' },
			],
			sourceControls: [
				{ curie: 'policy:A-10', path: 'Frameworks/A-10.md', title: 'Logging', existedBeforeRun: false },
			],
		});
		expect(mergeSameTitle.every((e) => e.status === 'none')).toBe(true);

		// Many-to-one on normalized number: both A-1 and A_1 left, only A-01 in source -> silence.
		const mergeNumber = matchLeftControls({
			leftControls: [
				{ curie: 'policy:A-1', path: 'Frameworks/A-1.md', title: 'Alpha' },
				{ curie: 'policy:A_1', path: 'Frameworks/A_1.md', title: 'Beta' },
			],
			sourceControls: [
				{ curie: 'policy:A-01', path: 'Frameworks/A-01.md', title: 'Gamma', existedBeforeRun: false },
			],
		});
		expect(mergeNumber.every((e) => e.status === 'none')).toBe(true);
	});

	it('ignores duplicate titles for title-only matches, while still allowing exact title+number matches', () => {
		const entries = matchLeftControls({
			leftControls: [
				{ curie: 'nist:AC-1', path: 'Frameworks/AC-1.md', title: 'Policy and Procedures' },
				{ curie: 'nist:CM-1', path: 'Frameworks/CM-1.md', title: 'Policy and Procedures' },
			],
			sourceControls: [
				{ curie: 'nist:AC-01', path: 'Frameworks/AC-01.md', title: 'Policy and Procedures', existedBeforeRun: false },
				{ curie: 'nist:AU-1', path: 'Frameworks/AU-1.md', title: 'Policy and Procedures', existedBeforeRun: true },
				{ curie: 'nist:XX-9', path: 'Frameworks/XX-9.md', title: 'Policy and Procedures', existedBeforeRun: false },
			],
		});

		const byCurie = new Map(entries.map((e) => [e.curie, e]));
		// AC-1 -> AC-01 matches on BOTH title and normalized number.
		expect(byCurie.get('nist:AC-1')?.status).toBe('match');
		expect(byCurie.get('nist:AC-1')?.reason).toBe('same-title-and-number');
		expect(byCurie.get('nist:AC-1')?.match?.curie).toBe('nist:AC-01');
		// CM-1 must NOT guess AU-1 or XX-9 because "Policy and Procedures" is shared by several controls.
		expect(byCurie.get('nist:CM-1')?.status).toBe('none');
	});

	it('ignores blank titles so two untitled controls with different numbers never match', () => {
		const entries = matchLeftControls({
			leftControls: [
				{ curie: 'policy:A-1', path: 'Frameworks/A-1.md', title: '' },
				{ curie: 'policy:A-2', path: 'Frameworks/A-2.md', title: '   ' },
			],
			sourceControls: [
				{ curie: 'policy:B-1', path: 'Frameworks/B-1.md', title: '', existedBeforeRun: false },
				{ curie: 'policy:A-02', path: 'Frameworks/A-02.md', title: null, existedBeforeRun: false },
			],
		});

		const byCurie = new Map(entries.map((e) => [e.curie, e]));
		expect(byCurie.get('policy:A-1')?.status).toBe('none');
		// A-2 -> A-02 matches by normalized number (not title), and notes no title to compare.
		expect(byCurie.get('policy:A-2')?.status).toBe('match');
		expect(byCurie.get('policy:A-2')?.reason).toBe('same-number-different-title');
		expect(leftControlReasonText(byCurie.get('policy:A-2')!)).toContain('no title to compare');
	});

	it('names up to three candidates and says Crosswalker cannot tell when several controls match', () => {
		const entries = matchLeftControls({
			leftControls: [{ curie: 'policy:A-1', path: 'Frameworks/A-1.md', title: 'Access Policy' }],
			sourceControls: [
				{ curie: 'policy:A-01', path: 'Frameworks/A-01.md', title: 'Access Policy', existedBeforeRun: false },
				{ curie: 'policy:A.1', path: 'Frameworks/A.1.md', title: 'Access Policy', existedBeforeRun: false },
				{ curie: 'policy:A_1', path: 'Frameworks/A_1.md', title: 'Access Policy', existedBeforeRun: false },
				{ curie: 'policy:a-001', path: 'Frameworks/a-001.md', title: 'Access Policy', existedBeforeRun: false },
			],
		});

		expect(entries[0].status).toBe('multiple');
		expect(entries[0].candidates).toHaveLength(3);
		expect(entries[0].candidateCount).toBe(4);
		const text = leftControlMultipleText(entries[0]);
		expect(text).toContain('Crosswalker cannot tell');
		expect(text).toContain('and 1 more');
	});

	it('lists same-file-name refusals and skips them if the occupying control is still in the source', () => {
		const entries = matchLeftControls({
			leftControls: [],
			sourceControls: [
				{ curie: 'policy:A-2', path: 'Frameworks/Access enforcement.md', title: 'Access enforcement', existedBeforeRun: true },
			],
			sameFilenameRefusals: [
				{
					oldCurie: 'policy:A-1',
					oldPath: 'Frameworks/Account management.md',
					oldTitle: 'Account management',
					newCurie: 'policy:A-01',
					newTitle: 'Account management',
					desiredPath: 'Frameworks/Account management.md',
				},
				// Swap case: A-2 IS still in sourceControls, so it did not leave.
				{
					oldCurie: 'policy:A-2',
					oldPath: 'Frameworks/Access enforcement.md',
					oldTitle: 'Access enforcement',
					newCurie: 'policy:A-02',
					newTitle: 'Access enforcement',
					desiredPath: 'Frameworks/Access enforcement.md',
				},
			],
		});

		expect(entries).toHaveLength(1);
		expect(entries[0]).toEqual({
			curie: 'policy:A-1',
			path: 'Frameworks/Account management.md',
			title: 'Account management',
			status: 'match',
			reason: 'same-filename-refusal',
			match: { curie: 'policy:A-01', path: null, title: 'Account management' },
		});
		expect(leftControlReasonText(entries[0])).toContain('same file name');
		expect(leftControlReasonText(entries[0])).toContain('not created yet');
	});

	it('never matches hub notes against source controls', () => {
		const entries = matchLeftControls({
			leftControls: [
				{ curie: 'policy:hub-ac', path: 'Frameworks/AC/AC.md', title: 'Access Control', isHub: true },
			],
			sourceControls: [
				{ curie: 'policy:AC-1', path: 'Frameworks/AC-1.md', title: 'Access Control', existedBeforeRun: false },
			],
		});

		expect(entries[0].status).toBe('none');
	});

	it('matches 2,000 controls quickly without quadratic behavior', () => {
		const leftControls: LeftControlInput[] = [];
		const sourceControls: SourceControlInput[] = [];
		for (let i = 1; i <= 2000; i++) {
			leftControls.push({
				curie: `policy:C-${i}`,
				path: `Frameworks/C-${i}.md`,
				title: `Control title number ${i}`,
			});
			sourceControls.push({
				curie: `policy:C-${String(i).padStart(4, '0')}`,
				path: `Frameworks/C-${String(i).padStart(4, '0')}.md`,
				title: `Control title number ${i}`,
				existedBeforeRun: false,
			});
		}

		const started = Date.now();
		const entries = matchLeftControls({ leftControls, sourceControls });
		const elapsedMs = Date.now() - started;

		expect(entries).toHaveLength(2000);
		expect(entries.every((e) => e.status === 'match' && e.reason === 'same-title-and-number')).toBe(true);
		expect(elapsedMs).toBeLessThan(500);
	});

	it('formats CLI lines in plain words without em dashes, middle dots, or internal terms', () => {
		const entries = matchLeftControls({
			leftControls: [
				{ curie: 'policy:A-1', path: 'Frameworks/A-1.md', title: 'Account management' },
				{ curie: 'policy:A-9', path: 'Frameworks/A-9.md', title: 'Removed control' },
			],
			sourceControls: [
				{ curie: 'policy:A-01', path: 'Frameworks/A-01.md', title: 'Account management', existedBeforeRun: false },
			],
		});
		const lines = formatLeftControlsCliLines(entries, true);
		const joined = lines.join('\n');
		expect(joined).toContain(LEFT_CONTROLS_GUIDANCE);
		expect(joined).toContain('Possible match: policy:A-01');
		expect(joined).toContain(LEFT_CONTROL_NONE_TEXT);
		expect(joined).not.toMatch(/orphan|CURIE|—|·|•/i);
	});
});

describe('both generation paths and both file name patterns', () => {
	const BASE = 'Frameworks';

	type Row = { id: string; title: string };

	function recipeFor(filenameTemplate: string): Recipe {
		return {
			recipe: 'policy',
			source: { ontology: 'policy', levels: ['control'] },
			target: {
				layout: [{ level: 'control', mechanism: 'file', template: filenameTemplate }],
				also_emit: { frontmatter: { managed: { title: '{title}' } } },
			},
		};
	}

	function legacyConfigFor(filenameTemplate: string): Partial<ImportRecipe> {
		return {
			name: 'policy',
			mapping: {
				hierarchy: [],
				frontmatter: [],
				links: [],
				body: [],
				filename: { template: filenameTemplate, sanitize: true },
			},
		};
	}

	function parsed(rows: Row[]): ParsedData {
		return { columns: ['id', 'title'], rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
	}

	async function runPath(
		pathKind: 'generateNotes' | 'generateFromRecipe',
		app: any,
		rows: Row[],
		filenameTemplate: string,
		importSet: 'new' | { id: string } = 'new',
	) {
		const recipe = recipeFor(filenameTemplate);
		if (pathKind === 'generateNotes') {
			return generateNotes(app, parsed(rows), legacyConfigFor(filenameTemplate), {
				basePath: BASE,
				importSet,
				overwriteMode: 'replace',
				createFolders: true,
				recipeOverride: recipe,
			});
		}
		return generateFromRecipe(app, parsed(rows), recipe, {
			basePath: BASE,
			importSet,
			overwriteMode: 'replace',
			createFolders: true,
		});
	}

	for (const pathKind of ['generateNotes', 'generateFromRecipe'] as const) {
		it(`${pathKind} (named by id): lists controls that left with possible matches and leaves old notes byte-identical`, async () => {
			const vault = makeVault();
			const v1: Row[] = [
				{ id: 'A-1', title: 'Account management' },
				{ id: 'A-2', title: 'Access enforcement' },
				{ id: 'A-3', title: 'Audit logging' },
				{ id: 'A-4', title: 'Retired control' },
			];
			const first = await runPath(pathKind, vault.app, v1, '{id}.md', 'new');
			expect(first.errors).toEqual([]);
			const setRef = { id: first.importSetId! };

			// Add user prose and an evidence link note referencing policy:A-1.
			const oldPath = `${BASE}/A-1.md`;
			const editedOld = `${vault.files.get(oldPath)!}\nMy compliance notes for A-1.\n`;
			vault.files.set(oldPath, editedOld);
			const evidencePath = 'Evidence/link-a1.md';
			const evidenceContent = '---\nkind: junction-note\nsubject_curie: policy:A-1\nstatus: approved\n---\nEvidence body\n';
			vault.files.set(evidencePath, evidenceContent);

			const v2: Row[] = [
				{ id: 'A-01', title: 'Account management' },
				{ id: 'B-2', title: 'Access enforcement' },
				{ id: 'A-03', title: 'Security event logging' },
			];
			const second = await runPath(pathKind, vault.app, v2, '{id}.md', setRef);
			expect(second.errors).toEqual([]);
			expect(second.orphansChecked).toBe(true);
			expect(second.leftControls).toBeDefined();

			const byCurie = new Map(second.leftControls!.map((e) => [e.curie, e]));
			expect(byCurie.get('policy:A-1')).toMatchObject({
				path: oldPath,
				status: 'match',
				reason: 'same-title-and-number',
				match: { curie: 'policy:A-01', path: `${BASE}/A-01.md` },
			});
			expect(byCurie.get('policy:A-2')).toMatchObject({
				status: 'match',
				reason: 'same-title',
				match: { curie: 'policy:B-2', path: `${BASE}/B-2.md` },
			});
			expect(byCurie.get('policy:A-3')).toMatchObject({
				status: 'match',
				reason: 'same-number-different-title',
				match: { curie: 'policy:A-03', path: `${BASE}/A-03.md` },
			});
			expect(byCurie.get('policy:A-4')).toMatchObject({
				status: 'none',
			});

			// Old note and evidence note must be byte-identical.
			expect(vault.files.get(oldPath)).toBe(editedOld);
			expect(vault.files.get(evidencePath)).toBe(evidenceContent);

			// Repeating the refresh gives the same answer for reasons 1 and 2, and stays silent for reason 3.
			const third = await runPath(pathKind, vault.app, v2, '{id}.md', setRef);
			const thirdByCurie = new Map(third.leftControls!.map((e) => [e.curie, e]));
			expect(thirdByCurie.get('policy:A-1')?.match?.curie).toBe('policy:A-01');
			expect(thirdByCurie.get('policy:A-2')?.match?.curie).toBe('policy:B-2');
			expect(thirdByCurie.get('policy:A-3')?.status).toBe('none');
			expect(vault.files.get(oldPath)).toBe(editedOld);
		});

		it(`${pathKind} (named by title): keeps refusing same-file-name overwrite, leaves orphansChecked false, and lists the structured pair`, async () => {
			const vault = makeVault();
			const v1: Row[] = [
				{ id: 'A-1', title: 'Account management' },
				{ id: 'A-2', title: 'Access enforcement' },
			];
			const first = await runPath(pathKind, vault.app, v1, '{title}.md', 'new');
			expect(first.errors).toEqual([]);
			const setRef = { id: first.importSetId! };

			const oldPath = `${BASE}/Account management.md`;
			const editedOld = `${vault.files.get(oldPath)!}\nMy notes on A-1.\n`;
			vault.files.set(oldPath, editedOld);

			const v2: Row[] = [
				{ id: 'A-01', title: 'Account management' },
				{ id: 'A-2', title: 'Access enforcement' },
			];
			const second = await runPath(pathKind, vault.app, v2, '{title}.md', setRef);

			// Engine refusal and fail-closed orphansChecked semantics stay unchanged.
			expect(second.errors).toHaveLength(1);
			expect(second.orphansChecked).toBe(false);
			expect(second.orphans).toBeUndefined();
			// Old note untouched.
			expect(vault.files.get(oldPath)).toBe(editedOld);
			// Structured same-file-name refusal pair is listed.
			expect(second.leftControls).toEqual([
				{
					curie: 'policy:A-1',
					path: oldPath,
					title: 'Account management',
					status: 'match',
					reason: 'same-filename-refusal',
					match: {
						curie: 'policy:A-01',
						path: null,
						title: 'Account management',
					},
				},
			]);
		});
	}
});

describe('ImportFlow results screen for controls that left', () => {
	function makeEl(texts: string[], clicks: Array<{ text: string; handler: () => void }>): HTMLElement {
		const proxy = (ownText?: string): HTMLElement => new Proxy(() => {}, {
			get(_t, prop) {
				if (prop === 'addEventListener') {
					return (event: string, handler: () => void) => {
						if (event === 'click' && ownText) clicks.push({ text: ownText, handler });
					};
				}
				if (prop === 'createEl' || prop === 'createDiv' || prop === 'createSpan') {
					return (first?: unknown, second?: { text?: string }) => {
						const opts = (typeof first === 'object' ? first : second) as { text?: string } | undefined;
						if (opts?.text) texts.push(opts.text);
						return proxy(opts?.text);
					};
				}
				if (prop === 'remove' || prop === 'empty') return () => {};
				return () => proxy(ownText);
			},
			set: () => true,
		}) as unknown as HTMLElement;
		return proxy();
	}

	it('opens both notes on click and reveals remaining entries past 20', async () => {
		const openFile = jest.fn(async () => {});
		const existing = new Map<string, TFile>([
			['Frameworks/A-1.md', new TFile('Frameworks/A-1.md')],
			['Frameworks/A-01.md', new TFile('Frameworks/A-01.md')],
		]);
		const app = {
			vault: { getAbstractFileByPath: (p: string) => existing.get(p) ?? null },
			workspace: { getLeaf: jest.fn(() => ({ openFile })) },
		};
		const texts: string[] = [];
		const clicks: Array<{ text: string; handler: () => void }> = [];
		const flow = new ImportFlow(
			app as any,
			{ settings: DEFAULT_SETTINGS, debug: { info: () => {}, warn: () => {}, error: () => {} } } as any,
			{ containerEl: makeEl(texts, clicks), close: jest.fn() },
		);

		const leftControls = Array.from({ length: 23 }, (_, i) => (
			i === 0
				? {
					curie: 'policy:A-1',
					path: 'Frameworks/A-1.md',
					title: 'Account management',
					status: 'match' as const,
					reason: 'same-title-and-number' as const,
					match: { curie: 'policy:A-01', path: 'Frameworks/A-01.md', title: 'Account management' },
				}
				: {
					curie: `policy:C-${String(i + 1).padStart(2, '0')}`,
					path: `Frameworks/C-${String(i + 1).padStart(2, '0')}.md`,
					title: `Control ${i + 1}`,
					status: 'none' as const,
				}
		));

		flow.renderGenerationResults({
			success: true,
			created: ['Frameworks/A-01.md'],
			skipped: [],
			errors: [],
			orphansChecked: true,
			leftControls,
		});

		expect(texts).toContain(LEFT_CONTROLS_GUIDANCE);
		expect(texts).toContain('policy:A-1 (Account management)');
		expect(texts).toContain('Possible match: policy:A-01 (Account management)');
		expect(texts).toContain('Show remaining 3 controls');
		expect(texts).not.toContain('policy:C-23 (Control 23)');

		// Open both notes via their buttons.
		clicks.find((c) => c.text === 'Open old note')!.handler();
		clicks.find((c) => c.text === 'Open possible match')!.handler();
		expect(openFile).toHaveBeenCalledTimes(2);
		expect(openFile.mock.calls.map((c: any[]) => c[0].path)).toEqual([
			'Frameworks/A-1.md',
			'Frameworks/A-01.md',
		]);

		// Click "Show remaining 3 controls" to reveal items 21..23.
		clicks.find((c) => c.text === 'Show remaining 3 controls')!.handler();
		expect(texts).toContain('policy:C-23 (Control 23)');
	});
});
