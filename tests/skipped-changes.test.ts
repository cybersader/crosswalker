/**
 * Behavior tests for Fix 2 (issue #343):
 * - Both generation paths (generateNotes wizard path and generateFromRecipe recipe path)
 *   detect skipped controls that differ in the incoming file using recorded fingerprints
 *   (review_cid and concept_cid, respecting recorded tracking_columns).
 * - Requirement changes are reported first; tracking-only differences are never called
 *   requirement changes; unchanged notes are never listed; notes without fingerprints
 *   are explicitly reported as uncomparable (never guessed).
 * - Matching uses recorded identity, never path (a moved/renamed note is still matched
 *   and compared by identity, and remains untouched on disk).
 * - Skip mode writes nothing to skipped notes.
 * - Bounded lists (20 items) sorted by ID.
 */

import { TFile, TFolder, type App } from 'obsidian';
import { generateFromRecipe, generateNotes } from '../src/generation/generation-engine';
import {
	SKIPPED_CHANGES_DISPLAY_LIMIT,
	SkippedChangeTracker,
	skippedChangedSummaryText,
	skippedChangeLines,
	skippedDetailsOnlySummaryText,
	skippedUncomparableGuidance,
	skippedUncomparableSummaryText,
} from '../src/generation/skipped-changes';
import type { Recipe } from '../src/render';
import type { ImportRecipe, ParsedData } from '../src/types/config';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml = require('js-yaml') as { load: (s: string) => unknown };

function makeVault() {
	const files = new Map<string, string>();
	const folders = new Set<string>(['']);
	const writes: string[] = [];

	const app = {
		vault: {
			getMarkdownFiles: () => [...files.keys()].map((p) => new TFile(p)),
			getFiles: () => [...files.keys()].map((p) => new TFile(p)),
			getAbstractFileByPath: (p: string) => {
				if (files.has(p)) return new TFile(p);
				if (folders.has(p)) return new TFolder(p);
				return null;
			},
			create: async (p: string, content: string) => {
				files.set(p, content);
				writes.push(`create:${p}`);
				return new TFile(p);
			},
			modify: async (file: { path: string }, content: string) => {
				files.set(file.path, content);
				writes.push(`modify:${file.path}`);
			},
			read: async (file: { path: string }) => files.get(file.path) ?? '',
			cachedRead: async (file: { path: string }) => files.get(file.path) ?? '',
			createFolder: async (p: string) => { folders.add(p); },
		},
		metadataCache: {
			getFileCache: (file: { path: string }) => {
				const text = files.get(file.path);
				if (!text) return null;
				const m = /^---\n([\s\S]*?)\n---/.exec(text.replace(/\r\n/g, '\n'));
				if (!m) return { frontmatter: {} };
				return { frontmatter: (yaml.load(m[1]) as Record<string, unknown>) ?? {} };
			},
		},
		fileManager: {
			renameFile: async (file: { path: string }, to: string) => {
				const text = files.get(file.path)!;
				files.delete(file.path);
				files.set(to, text);
				file.path = to;
				writes.push(`rename:${to}`);
			},
		},
	};
	return { app: app as unknown as App, files, writes };
}

function makeParsed(rows: Record<string, unknown>[]): ParsedData {
	return {
		columns: ['Control ID', 'Title', 'Requirement', 'Owner'],
		rows,
		rowCount: rows.length,
	};
}

const WIZARD_CONFIG: Partial<ImportRecipe> = {
	name: 'skip-check',
	mapping: {
		hierarchy: [],
		frontmatter: [
			{ column: 'Control ID', key: 'control_id' },
			{ column: 'Title', key: 'title' },
			{ column: 'Owner', key: 'owner' },
		],
		links: [],
		body: [{ column: 'Requirement', heading: 'Requirement' }],
		filename: { template: '{Control ID}', sanitize: true },
	},
};

const RECIPE: Recipe = {
	recipe: 'skip-check-recipe',
	source: { ontology: 'skipcheck' },
	target: {
		layout: [{ level: 'control', mechanism: 'file', template: '{Control ID}.md' }],
		also_emit: {
			frontmatter: {
				managed: {
					control_id: '{Control ID}',
					title: '{Title}',
					owner: '{Owner}',
				},
			},
			body: [{ heading: 'Requirement', template: '{Requirement}' }],
		},
	},
};

function stripFingerprints(markdown: string): string {
	return markdown
		.replace(/^ {2}review_cid:.*\n/m, '')
		.replace(/^ {2}concept_cid:.*\n/m, '')
		.replace(/^ {2}review_groups:\n(?: {4}.*\n)*/m, '');
}

describe.each([
	{
		name: 'wizard path (generateNotes)',
		run: (app: App, data: ParsedData, opts: { overwriteMode: 'skip' | 'replace'; importSet: 'new' | { id: string }; trackingColumns?: string[] }) =>
			generateNotes(app, data, WIZARD_CONFIG, {
				basePath: 'Frameworks/SkipCheck',
				overwriteMode: opts.overwriteMode,
				createFolders: true,
				sourceFileName: 'controls.csv',
				importSet: opts.importSet,
				identityColumn: 'Control ID',
				...(opts.trackingColumns ? { trackingColumns: opts.trackingColumns } : {}),
			}),
	},
	{
		name: 'recipe path (generateFromRecipe)',
		run: (app: App, data: ParsedData, opts: { overwriteMode: 'skip' | 'replace'; importSet: 'new' | { id: string }; trackingColumns?: string[] }) =>
			generateFromRecipe(app, data, RECIPE, {
				basePath: 'Frameworks/SkipCheck',
				overwriteMode: opts.overwriteMode,
				createFolders: true,
				sourceFileName: 'controls.csv',
				importSet: opts.importSet,
				identityColumn: 'Control ID',
				...(opts.trackingColumns ? { trackingColumns: opts.trackingColumns } : {}),
			}),
	},
])('Skip-existing change detection on $name', ({ run }) => {
	it('separates requirement changes, tracking-only changes, unchanged notes, and missing fingerprints without writing to skipped notes', async () => {
		const { app, files, writes } = makeVault();
		const v1 = makeParsed([
			{ 'Control ID': 'AC-10', Title: 'Session lock', Requirement: 'Lock idle sessions after 15 minutes.', Owner: 'IT' },
			{ 'Control ID': 'AC-2', Title: 'Account review', Requirement: 'Review user accounts quarterly.', Owner: 'IT' },
			{ 'Control ID': 'AC-3', Title: 'Least privilege', Requirement: 'Grant minimum required access.', Owner: 'IT' },
			{ 'Control ID': 'AC-4', Title: 'Audit log', Requirement: 'Retain audit logs for 90 days.', Owner: 'IT' },
			{ 'Control ID': 'AC-5', Title: 'Legacy note', Requirement: 'Keep backups encrypted.', Owner: 'IT' },
		]);

		const seed = await run(app, v1, { overwriteMode: 'replace', importSet: 'new', trackingColumns: ['Owner'] });
		expect(seed.success).toBe(true);
		expect(seed.created).toHaveLength(5);
		const setId = seed.importSetId!;

		// Move AC-10 to a completely different path to prove matching is by recorded identity, never path.
		const ac10OriginalPath = 'Frameworks/SkipCheck/AC-10.md';
		const ac10MovedPath = 'Relocated/Custom Session Lock Note.md';
		const ac10Content = files.get(ac10OriginalPath)!;
		files.delete(ac10OriginalPath);
		files.set(ac10MovedPath, ac10Content);

		// Remove fingerprints from AC-5 so it cannot be compared.
		const ac5Path = 'Frameworks/SkipCheck/AC-5.md';
		files.set(ac5Path, stripFingerprints(files.get(ac5Path)!));

		// Snapshot exact bytes before skip-mode refresh.
		const snapshotBefore = new Map(files);
		writes.length = 0;

		const v2 = makeParsed([
			// AC-10 (moved): requirement changed
			{ 'Control ID': 'AC-10', Title: 'Session lock', Requirement: 'Lock idle sessions after 5 minutes with no exceptions.', Owner: 'IT' },
			// AC-2: requirement changed
			{ 'Control ID': 'AC-2', Title: 'Account review', Requirement: 'Review user accounts monthly and revoke stale accounts.', Owner: 'IT' },
			// AC-3: ONLY tracking column (Owner) changed -> must NOT be reported as requirement change
			{ 'Control ID': 'AC-3', Title: 'Least privilege', Requirement: 'Grant minimum required access.', Owner: 'Security Ops' },
			// AC-4: completely unchanged -> must NOT be listed at all
			{ 'Control ID': 'AC-4', Title: 'Audit log', Requirement: 'Retain audit logs for 90 days.', Owner: 'IT' },
			// AC-5: no fingerprint recorded -> must be reported as uncomparable, never guessed
			{ 'Control ID': 'AC-5', Title: 'Legacy note', Requirement: 'Keep backups encrypted.', Owner: 'IT' },
		]);

		const refresh = await run(app, v2, { overwriteMode: 'skip', importSet: { id: setId } });
		expect(refresh.success).toBe(true);
		expect(refresh.skipped).toHaveLength(5);

		// Skip mode must write NOTHING to skipped notes (only _crosswalker/import-sets kept recipe is allowed, never skipped notes).
		for (const [notePath, beforeText] of snapshotBefore) {
			if (notePath.startsWith('_crosswalker/')) continue;
			expect(files.get(notePath)).toBe(beforeText);
		}
		expect(writes.filter((w) => !w.includes('_crosswalker/'))).toEqual([]);

		expect(refresh.skippedChanges).toBeDefined();
		const changes = refresh.skippedChanges!;
		expect(changes.reason).toBe('requirement');

		// Sorted numerically by ID: AC-2 before AC-10, and AC-10 matched at its relocated path!
		expect(changes.changed.map((c) => c.curie)).toEqual([
			expect.stringMatching(/:AC-2$/),
			expect.stringMatching(/:AC-10$/),
		]);
		expect(changes.changed[1].path).toBe(ac10MovedPath);

		// Tracking-only change is separate and never called a requirement change.
		expect(changes.detailsOnly.map((c) => c.curie)).toEqual([expect.stringMatching(/:AC-3$/)]);
		expect(skippedDetailsOnlySummaryText(changes)).toContain('did not change');
		expect(skippedDetailsOnlySummaryText(changes)).not.toContain('requirement changed');

		// Uncomparable note (no fingerprint) is explicitly reported without misstating the cause.
		expect(changes.uncomparable.map((c) => c.curie)).toEqual([expect.stringMatching(/:AC-5$/)]);
		expect(skippedUncomparableSummaryText(changes)).toBe('Could not compare 1 skipped control with the new file.');
		expect(skippedUncomparableGuidance({ surface: 'ui' })).toContain('no recorded fingerprint');
		expect(skippedUncomparableGuidance({ surface: 'ui' })).toContain('not matched by recorded identity');
		expect(skippedUncomparableGuidance({ surface: 'ui' })).toContain('could not be read');

		// Unchanged note (AC-4) is never listed anywhere.
		const allListed = [...changes.changed, ...changes.detailsOnly, ...changes.uncomparable].map((c) => c.curie);
		expect(allListed.some((curie) => curie.endsWith(':AC-4'))).toBe(false);

		// Summary wording says how many and how to bring up to date.
		expect(skippedChangedSummaryText(changes)).toContain('2 controls');
		const cliLines = skippedChangeLines(changes, { surface: 'cli', setId }).join('\n');
		expect(cliLines).toContain('without --skip-existing');
		expect(cliLines).toContain(setId);
	});

	it('leaves skippedChanges undefined when every skipped note is unchanged', async () => {
		const { app } = makeVault();
		const v1 = makeParsed([
			{ 'Control ID': 'AC-1', Title: 'Policy', Requirement: 'Maintain policy.', Owner: 'IT' },
			{ 'Control ID': 'AC-2', Title: 'Review', Requirement: 'Review quarterly.', Owner: 'IT' },
		]);
		const seed = await run(app, v1, { overwriteMode: 'replace', importSet: 'new', trackingColumns: ['Owner'] });
		const refresh = await run(app, v1, { overwriteMode: 'skip', importSet: { id: seed.importSetId! } });
		expect(refresh.skipped).toHaveLength(2);
		expect(refresh.skippedChanges).toBeUndefined();
	});

	it('bounds formatted CLI output to 20 controls sorted by ID when more than 20 skipped controls change', async () => {
		const { app } = makeVault();
		const v1Rows = Array.from({ length: 25 }, (_, i) => ({
			'Control ID': `CTL-${i + 1}`,
			Title: `Control ${i + 1}`,
			Requirement: `Original wording ${i + 1}.`,
			Owner: 'IT',
		}));
		const seed = await run(app, makeParsed(v1Rows), { overwriteMode: 'replace', importSet: 'new' });
		const v2Rows = v1Rows.map((row, i) => ({ ...row, Requirement: `Updated stricter wording ${i + 1}.` }));
		const refresh = await run(app, makeParsed(v2Rows), { overwriteMode: 'skip', importSet: { id: seed.importSetId! } });

		expect(refresh.skippedChanges?.changed).toHaveLength(25);
		expect(refresh.skippedChanges?.changed[0].curie).toMatch(/:CTL-1$/);
		expect(refresh.skippedChanges?.changed[1].curie).toMatch(/:CTL-2$/);
		expect(refresh.skippedChanges?.changed[9].curie).toMatch(/:CTL-10$/);

		const lines = skippedChangeLines(refresh.skippedChanges!, { surface: 'cli', setId: seed.importSetId });
		const bullets = lines.filter((l) => l.startsWith('- '));
		expect(bullets).toHaveLength(SKIPPED_CHANGES_DISPLAY_LIMIT);
		expect(lines.join('\n')).toContain('And 5 more controls.');
	});

	it('never reports unrelated notes (non-controls or notes outside this set) with a wrong reason', async () => {
		const { app, files } = makeVault();
		const v1 = makeParsed([
			{ 'Control ID': 'AC-1', Title: 'Policy', Requirement: 'Maintain policy.', Owner: 'IT' },
			{ 'Control ID': 'AC-2', Title: 'Review', Requirement: 'Review quarterly.', Owner: 'IT' },
		]);
		const seed = await run(app, v1, { overwriteMode: 'replace', importSet: 'new', trackingColumns: ['Owner'] });
		const setId = seed.importSetId!;

		// Replace AC-2 with an unrelated hand-written note (not owned by this set).
		files.set('Frameworks/SkipCheck/AC-2.md', '---\ntitle: Personal note\n---\nHand-written note.\n');

		// Add a same-set note at AC-3 carrying the set's valid provenance block but NO curie
		// (so it is skipped at its path rather than matched by recorded identity).
		const ac1Text = files.get('Frameworks/SkipCheck/AC-1.md')!;
		files.set('Frameworks/SkipCheck/AC-3.md', ac1Text.replace(/^curie:.*\n/m, ''));

		const v2 = makeParsed([
			{ 'Control ID': 'AC-1', Title: 'Policy', Requirement: 'Maintain policy.', Owner: 'IT' },
			{ 'Control ID': 'AC-2', Title: 'Review', Requirement: 'Review monthly.', Owner: 'IT' },
			{ 'Control ID': 'AC-3', Title: 'Unstamped legacy note', Requirement: 'Updated wording.', Owner: 'IT' },
		]);
		const refresh = await run(app, v2, { overwriteMode: 'skip', importSet: { id: setId } });

		// AC-2 (unrelated note not owned by this set) is refused by ownership, never reported in skippedChanges.
		expect(refresh.errors.some((e) => e.message.includes('Frameworks/SkipCheck/AC-2.md'))).toBe(true);
		// AC-1 is unchanged -> omitted.
		// AC-3 is owned by this set with no recorded curie (not matched by identity) -> uncomparable,
		// and its summary does NOT falsely claim only "no recorded fingerprint".
		expect(refresh.skippedChanges).toBeDefined();
		expect(refresh.skippedChanges!.changed).toEqual([]);
		expect(refresh.skippedChanges!.detailsOnly).toEqual([]);
		expect(refresh.skippedChanges!.uncomparable.map((c) => c.curie)).toEqual([expect.stringMatching(/:AC-3$/)]);
		const summary = skippedUncomparableSummaryText(refresh.skippedChanges!)!;
		expect(summary).toBe('Could not compare 1 skipped control with the new file.');
		expect(summary).not.toContain('no recorded fingerprint');
	});
});

describe('SkippedChangeTracker non-control exclusion and unreadable / unmatched handling', () => {
	it('ignores skipped crosswalk-edge and junction-note records', () => {
		const tracker = new SkippedChangeTracker({ tracking_columns: ['Owner'] });
		tracker.record({
			curie: 'sssom:edge-1',
			path: '_crosswalker/mappings/a-to-b/edge-1.md',
			matchedByIdentity: false,
			existingState: 'unreadable',
			incomingFrontmatter: { kind: 'crosswalk-edge', curie: 'sssom:edge-1' },
		});
		tracker.record({
			curie: 'ev:link-1',
			path: '_crosswalker/evidence/link-1.md',
			matchedByIdentity: false,
			existingState: 'none',
			incomingFrontmatter: { kind: 'junction-note', curie: 'ev:link-1' },
		});
		expect(tracker.finish()).toBeUndefined();
	});

	it('reports unreadable notes and identity-unmatched notes with accurate multi-cause guidance', () => {
		const tracker = new SkippedChangeTracker({});
		tracker.record({
			curie: 'demo:AC-1',
			path: 'Frameworks/AC-1.md',
			matchedByIdentity: true,
			existingState: 'unreadable',
			incomingFrontmatter: { curie: 'demo:AC-1', title: 'Policy', _crosswalker: { review_cid: 'r1', concept_cid: 'c1' } },
		});
		tracker.record({
			curie: 'demo:AC-2',
			path: 'Frameworks/AC-2.md',
			matchedByIdentity: false,
			existingState: 'ok',
			existingFrontmatter: { _crosswalker: { review_cid: 'r2', concept_cid: 'c2' } },
			incomingFrontmatter: { curie: 'demo:AC-2', title: 'Review', _crosswalker: { review_cid: 'r2', concept_cid: 'c2' } },
		});
		const result = tracker.finish();
		expect(result?.uncomparable.map((c) => c.curie)).toEqual(['demo:AC-1', 'demo:AC-2']);
		expect(skippedUncomparableSummaryText(result!)).toBe('Could not compare 2 skipped controls with the new file.');
		const guidance = skippedUncomparableGuidance({ surface: 'ui' });
		expect(guidance).toContain('no recorded fingerprint');
		expect(guidance).toContain('not matched by recorded identity');
		expect(guidance).toContain('could not be read');
	});
});
