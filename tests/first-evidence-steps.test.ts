/**
 * Regression suite for the four first-user evidence and connections fixes:
 * 1. Explore framework connections ignores Crosswalker helper files and ordinary
 *    notes while still flagging genuinely unreadable records.
 * 2. Evidence link notes never stamp static "Counted" or "Not yet counted" boxes
 *    and refresh unedited legacy boxes when saved through the window.
 * 3. Opening "Link evidence to a control" from a proposed link note opens on
 *    that link and records the review baseline when approved; hand-set approvals
 *    still count with a warning.
 * 4. Optional reviewer and expiry date fields in the evidence link window read
 *    and write via `evidence-dates.ts` and never clear unshown properties.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { TFile, TFolder, type App } from 'obsidian';
import { createFsApp } from '../cli/fs-app';
import { loadConnectionsSnapshot, selectConnections } from '../src/graph/connections-query';
import {
	buildEvidenceLink,
	evidenceLinkCurie,
	evidenceLinkPath,
	legacyEvidenceLinkBody,
} from '../src/views/evidence-link';
import {
	EvidenceLinkModal,
	isEvidenceLinkFrontmatter,
	type ControlCandidate,
} from '../src/views/evidence-link-modal';
import { validateTier1Frontmatter } from '../src/validation/validator';
import { SOURCE, TARGET, assertion, fixture, note, provenance } from './helpers/connections-fixture';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml = require('js-yaml') as { load: (s: string, opts?: Record<string, unknown>) => unknown; CORE_SCHEMA: unknown };
// eslint-disable-next-line @typescript-eslint/no-var-requires
const obsidianModule = require('obsidian') as { Notice: new (message: string, timeout?: number) => unknown };
const RealNotice = obsidianModule.Notice;
const notices: string[] = [];

beforeAll(() => {
	obsidianModule.Notice = class {
		constructor(message: string) { notices.push(message); }
	} as unknown as typeof RealNotice;
});
afterAll(() => { obsidianModule.Notice = RealNotice; });
beforeEach(() => { notices.length = 0; });

const said = (): string => notices.join('\n');

const roots: string[] = [];
afterEach(() => {
	roots.splice(0).forEach((r) => fs.rmSync(r, { recursive: true, force: true }));
});

describe('1. Explore framework connections: no false warning on helper or ordinary notes', () => {
	it('reports complete coverage in a fresh vault with _crosswalker/SKILL.md, queries, reports, and ordinary notes', async () => {
		const root = fixture();
		roots.push(root);
		assertion(root, 'Mappings/one.md', 'edge:one');
		fs.mkdirSync(path.join(root, '_crosswalker/queries/q1/snapshots/2026-12-30'), { recursive: true });
		fs.writeFileSync(
			path.join(root, '_crosswalker/SKILL.md'),
			'---\nname: crosswalker-bases\ndescription: Authoring guide.\n---\n\n# Guide\n',
		);
		fs.writeFileSync(
			path.join(root, '_crosswalker/queries/q1/index.md'),
			'---\ncrosswalker_query:\n  slug: q1\n---\n',
		);
		fs.writeFileSync(
			path.join(root, '_crosswalker/queries/q1/snapshots/2026-12-30/snap.md'),
			'---\ndo_not_edit: true\nmaterialized: true\n---\n\n# Snapshot\n',
		);
		fs.mkdirSync(path.join(root, 'Reports'), { recursive: true });
		fs.writeFileSync(
			path.join(root, 'Reports/Evidence coverage - policy.md'),
			'---\ncrosswalker_generated: true\nontology: policy\n---\n\n# Report\n',
		);
		fs.mkdirSync(path.join(root, 'Notes'), { recursive: true });
		fs.writeFileSync(path.join(root, 'Notes/Plain.md'), '# Just notes\n\nNo properties here.\n');
		fs.writeFileSync(path.join(root, 'Notes/Policy.md'), '---\nauthor: Alex Kim\ntags: [policy]\n---\n\n# Policy\n');

		const snap = await loadConnectionsSnapshot(createFsApp(root) as never);
		const result = await selectConnections(snap, { sourceSet: SOURCE, targetSet: TARGET });

		expect(result.totals).toMatchObject({ assertions: 1, positive: 1, unresolved: 0 });
		expect(result.coverage.complete).toBe(true);
		expect(result.coverage.unclassifiedSkips).toEqual([]);
		expect(result.coverage.mappingExclusions).toEqual([]);
		expect(result.coverage.metadataWarnings).toEqual([]);
	});

	it('still flags genuinely unreadable records and damaged Crosswalker records', async () => {
		const root = fixture();
		roots.push(root);
		assertion(root, 'Mappings/one.md', 'edge:one');
		// Broken YAML frontmatter cannot be read.
		fs.writeFileSync(path.join(root, 'Broken.md'), '---\n: : :\n  - invalid\n---\n');
		// Managed note whose curie was deleted.
		note(root, 'Damaged-concept.md', { title: 'Lost id', _crosswalker: provenance(SOURCE) });
		// Crosswalk-edge note missing its curie.
		note(root, 'Mappings/missing-id.md', { kind: 'crosswalk-edge', subject_id: 'same:A', predicate_id: 'is_equivalent_to', object_id: 'same:B' });

		const snap = await loadConnectionsSnapshot(createFsApp(root) as never);
		expect(snap.coverage.complete).toBe(false);
		expect(snap.coverage.unclassifiedSkips.map((s) => s.path).sort()).toEqual(['Broken.md', 'Damaged-concept.md']);
		expect(snap.coverage.mappingExclusions.map((s) => s.path)).toEqual(['Mappings/missing-id.md']);
	});
});

function makeVault() {
	const files = new Map<string, string>();
	const folders = new Set<string>(['']);
	const app = {
		vault: {
			getMarkdownFiles: () => [...files.keys()].filter((p) => p.endsWith('.md')).map((p) => new TFile(p)),
			getFiles: () => [...files.keys()].map((p) => new TFile(p)),
			getAbstractFileByPath: (p: string) => {
				if (files.has(p)) return new TFile(p);
				if (folders.has(p)) return new TFolder(p);
				return null;
			},
			create: async (p: string, content: string) => { files.set(p, content); return new TFile(p); },
			modify: async (file: { path: string }, content: string) => { files.set(file.path, content); },
			read: async (file: { path: string }) => files.get(file.path) ?? '',
			cachedRead: async (file: { path: string }) => files.get(file.path) ?? '',
			createFolder: async (p: string) => { folders.add(p); },
		},
		metadataCache: {
			getFileCache: (file: { path: string }) => {
				const text = files.get(file.path);
				if (text === undefined) return null;
				const match = /^---\n([\s\S]*?)\n---/.exec(text.replace(/\r\n/g, '\n'));
				if (!match) return { frontmatter: undefined };
				try { return { frontmatter: (yaml.load(match[1]) ?? {}) as Record<string, unknown> }; }
				catch { return { frontmatter: undefined }; }
			},
			getFirstLinkpathDest: (linkpath: string) => {
				if (files.has(linkpath)) return new TFile(linkpath);
				const withMd = linkpath.endsWith('.md') ? linkpath : `${linkpath}.md`;
				if (files.has(withMd)) return new TFile(withMd);
				const base = (linkpath.split('/').pop() ?? linkpath).replace(/\.md$/, '');
				const matches = [...files.keys()].filter((p) => p.split('/').pop() === `${base}.md`);
				return matches.length === 1 ? new TFile(matches[0]) : null;
			},
		},
		workspace: { getLeaf: () => ({ openFile: async () => undefined }) },
	};
	return { app: app as unknown as App, files };
}

const fmTextOf = (text: string): string => /^---\r?\n([\s\S]*?)\r?\n---/.exec(text.replace(/\r\n/g, '\n'))?.[1] ?? '';
const fmOf = (text: string): Record<string, unknown> => (yaml.load(fmTextOf(text), { schema: yaml.CORE_SCHEMA }) ?? {}) as Record<string, unknown>;

const FOLDER = 'Evidence/Junctions';
const CID = `sha256-${'c'.repeat(64)}`;
const CONTROL_A: ControlCandidate = { path: 'Controls/A-01.md', title: 'Control A', curie: 'cobalt:A-01', reviewCid: `sha256-${'a'.repeat(64)}` };
const CONTROL_B: ControlCandidate = { path: 'Controls/B-02.md', title: 'Control B', curie: 'cobalt:B-02', reviewCid: CID };
const EVIDENCE = 'Evidence/Access SOP.md';

interface ModalInternals {
	control: ControlCandidate | null;
	evidencePath: string;
	coverage: string;
	status: string;
	evidenceScope: string;
	reviewer: string;
	reviewerEdited: boolean;
	expiresAt: string;
	expiresAtEdited: boolean;
	recordedExpiresAtNote: string | null;
	recordedReviewerUnrepresentable: boolean;
	expiresAtText: { inputEl?: { validity?: { badInput?: boolean } } } | null;
	statusSetInThisWindow: boolean;
	approveAgain: boolean;
	invokedFromLink: { state: string; controlPath?: string; evidencePath?: string; linkPath?: string } | null;
	loadControls(): Promise<void>;
	resolvePair(control: ControlCandidate, evidencePath: string): Promise<void>;
	create(): Promise<void>;
}

describe('2 & 3. Opening the command from a proposed link note and replacing stale boxes', () => {
	it('preselects the link note control and evidence, approves with a baseline, and refreshes an unedited legacy box', async () => {
		const { app, files } = makeVault();
		files.set(CONTROL_A.path, `---\ncurie: ${CONTROL_A.curie}\ntitle: Control A\n_crosswalker:\n  review_cid: ${CONTROL_A.reviewCid}\n---\n`);
		files.set(CONTROL_B.path, `---\ncurie: ${CONTROL_B.curie}\ntitle: Control B\n_crosswalker:\n  review_cid: ${CID}\n---\n`);
		files.set(EVIDENCE, '# Access SOP\n');

		// Seed an unedited legacy 0.1.11 proposed link note for Control B (not the first control!).
		const linkPath = evidenceLinkPath(FOLDER, CONTROL_B.curie, CONTROL_B.path, EVIDENCE);
		const linkCurie = evidenceLinkCurie(CONTROL_B.curie, CONTROL_B.path, EVIDENCE);
		const legacyInput = {
			controlPath: CONTROL_B.path,
			controlCurie: CONTROL_B.curie,
			evidencePath: EVIDENCE,
			coverage: 'full' as const,
			status: 'proposed' as const,
			folder: FOLDER,
			curie: linkCurie,
		};
		const fresh = buildEvidenceLink(legacyInput);
		const legacyMarkdown = `---\n${fmTextOf(fresh.markdown)}\n---\n\n${legacyEvidenceLinkBody(legacyInput)}`;
		expect(legacyMarkdown).toContain('[!warning] Not yet counted');
		expect(legacyMarkdown).toContain('Change `status` to `approved`');
		files.set(linkPath, legacyMarkdown);

		const modal = new EvidenceLinkModal({ app, folder: FOLDER, initialControlPath: linkPath }) as unknown as ModalInternals;
		await modal.loadControls();

		expect(modal.invokedFromLink).toMatchObject({ state: 'ready', controlPath: CONTROL_B.path, evidencePath: EVIDENCE });
		expect(modal.control?.path).toBe(CONTROL_B.path);
		expect(modal.evidencePath).toBe(EVIDENCE);

		await modal.resolvePair(CONTROL_B, EVIDENCE);
		expect(modal.status).toBe('proposed');

		// Approve through the window.
		modal.status = 'approved';
		modal.statusSetInThisWindow = true;
		modal.reviewer = 'Morgan Diaz';
		modal.reviewerEdited = true;
		modal.expiresAt = '2027-06-30';
		modal.expiresAtEdited = true;
		await modal.create();

		const updated = files.get(linkPath)!;
		const fm = fmOf(updated);
		expect(fm.status).toBe('approved');
		expect(fm.reviewer).toBe('Morgan Diaz');
		expect(fm.expires_at).toBe('2027-06-30');
		expect(fm.reviewed_against).toEqual({ curie: CONTROL_B.curie, review_cid: CID });
		expect(validateTier1Frontmatter(fm).valid).toBe(true);
		// Unedited legacy box was replaced by the always-true note.
		expect(updated).toContain('[!note] How coverage is checked');
		expect(updated).not.toContain('[!warning] Not yet counted');
		expect(updated).not.toContain('Change `status` to `approved`');
	});

	it('refuses by name when opened from a link note whose control is withdrawn or missing', async () => {
		const { app, files } = makeVault();
		files.set(CONTROL_A.path, `---\ncurie: ${CONTROL_A.curie}\ntitle: Control A\n---\n`);
		files.set('Controls/W-01.md', '---\ncurie: cobalt:W-01\ntitle: Old\n_crosswalker:\n  withdrawn_in_source: true\n---\n');
		const withdrawnLink = 'Evidence/Junctions/W-01.md';
		files.set(withdrawnLink, '---\ncurie: cwk:w1\nkind: junction-note\nsubject: "[[Controls/W-01.md]]"\nsubject_curie: cobalt:W-01\npredicate: has_evidence\nobject: "[[Evidence/Access SOP.md]]"\nstatus: proposed\n---\n');

		const modal = new EvidenceLinkModal({ app, folder: FOLDER, initialControlPath: withdrawnLink }) as unknown as ModalInternals;
		await modal.loadControls();
		expect(modal.invokedFromLink?.state).toBe('withdrawn');
		expect(modal.control).toBeNull();
	});

	it('recognizes canonical evidence link frontmatter and rejects other note kinds', () => {
		expect(isEvidenceLinkFrontmatter({ kind: 'junction-note', predicate: 'has_evidence' })).toBe(true);
		expect(isEvidenceLinkFrontmatter({ kind: 'junction-note' })).toBe(true);
		expect(isEvidenceLinkFrontmatter({ kind: 'junction-note', predicate: 'supports' })).toBe(false);
		expect(isEvidenceLinkFrontmatter({ kind: 'crosswalk-edge', predicate: 'has_evidence' })).toBe(false);
		expect(isEvidenceLinkFrontmatter({ curie: 'cobalt:A-01' })).toBe(false);
		expect(isEvidenceLinkFrontmatter(null)).toBe(false);
	});
});

describe('4. Optional reviewer and expiry date fields in the evidence link window', () => {
	it('writes reviewer and a valid expiry date on create and rejects unreadable dates via evidence-dates.ts', async () => {
		const { app, files } = makeVault();
		files.set(CONTROL_B.path, `---\ncurie: ${CONTROL_B.curie}\n_crosswalker:\n  review_cid: ${CID}\n---\n`);
		files.set(EVIDENCE, '# Access SOP\n');

		const modal = new EvidenceLinkModal({ app, folder: FOLDER }) as unknown as ModalInternals;
		modal.control = CONTROL_B;
		modal.evidencePath = EVIDENCE;
		await modal.resolvePair(CONTROL_B, EVIDENCE);

		// Invalid calendar date must be rejected before creating the file.
		modal.expiresAt = '2027-02-30';
		modal.expiresAtEdited = true;
		await modal.create();
		const linkPath = evidenceLinkPath(FOLDER, CONTROL_B.curie, CONTROL_B.path, EVIDENCE);
		expect(files.has(linkPath)).toBe(false);
		expect(said()).toContain('Enter a valid expiry date');

		// Browser badInput (partial/impossible date in <input type="date">) must also be rejected.
		notices.length = 0;
		modal.expiresAt = '';
		modal.expiresAtText = { inputEl: { validity: { badInput: true } } };
		await modal.create();
		expect(files.has(linkPath)).toBe(false);
		expect(said()).toContain('Enter a valid expiry date');

		// Valid date + reviewer succeeds and passes Tier 1 schema validation.
		notices.length = 0;
		modal.expiresAtText = { inputEl: { validity: { badInput: false } } };
		modal.reviewer = 'Alex Kim';
		modal.reviewerEdited = true;
		modal.expiresAt = '2027-12-31';
		modal.expiresAtEdited = true;
		modal.status = 'approved';
		modal.statusSetInThisWindow = true;
		await modal.create();

		const fm = fmOf(files.get(linkPath)!);
		expect(fm.reviewer).toBe('Alex Kim');
		expect(fm.expires_at).toBe('2027-12-31');
		expect(validateTier1Frontmatter(fm).valid).toBe(true);
	});

	it('shows present values when editing, updates or clears them when changed, and never clears unshown or timestamp values', async () => {
		const { app, files } = makeVault();
		files.set(CONTROL_B.path, `---\ncurie: ${CONTROL_B.curie}\n_crosswalker:\n  review_cid: ${CID}\n---\n`);
		files.set(EVIDENCE, '# Access SOP\n');
		const linkPath = evidenceLinkPath(FOLDER, CONTROL_B.curie, CONTROL_B.path, EVIDENCE);
		const linkCurie = evidenceLinkCurie(CONTROL_B.curie, CONTROL_B.path, EVIDENCE);

		// Case A: timestamp expires_at + non-string reviewer + unshown review_date/confidence/notes.
		files.set(linkPath, [
			'---',
			`curie: ${linkCurie}`,
			'kind: junction-note',
			`subject: "[[${CONTROL_B.path}|B-02]]"`,
			`subject_curie: "${CONTROL_B.curie}"`,
			'predicate: has_evidence',
			`object: "[[${EVIDENCE}|Access SOP]]"`,
			'coverage: full',
			'status: approved',
			'reviewer:',
			'  - Alex Kim',
			'  - Pat Lee',
			'review_date: 2026-12-15',
			'expires_at: "2027-06-30T17:00:00Z"',
			'confidence: 0.95',
			'notes: Keep this note intact',
			'---',
			'',
			'User paragraph.',
			'',
		].join('\n'));

		const modal = new EvidenceLinkModal({ app, folder: FOLDER }) as unknown as ModalInternals;
		modal.control = CONTROL_B;
		modal.evidencePath = EVIDENCE;
		await modal.resolvePair(CONTROL_B, EVIDENCE);

		// Window notes what it could not put into the date/text inputs and leaves them blank.
		expect(modal.expiresAt).toBe('');
		expect(modal.recordedExpiresAtNote).toContain('2027-06-30T17:00:00Z');
		expect(modal.reviewer).toBe('');
		expect(modal.recordedReviewerUnrepresentable).toBe(true);

		// Approving again without touching Reviewer or Expiry date must preserve ALL recorded values.
		modal.approveAgain = true;
		await modal.create();

		const afterReapprove = files.get(linkPath)!;
		expect(afterReapprove).toContain('expires_at: "2027-06-30T17:00:00Z"');
		expect(afterReapprove).toContain('  - Alex Kim\n  - Pat Lee');
		expect(afterReapprove).toContain('review_date: 2026-12-15');
		expect(afterReapprove).toContain('confidence: 0.95');
		expect(afterReapprove).toContain('notes: Keep this note intact');
		expect(afterReapprove).toContain('User paragraph.');
		expect(fmOf(afterReapprove).reviewed_against).toEqual({ curie: CONTROL_B.curie, review_cid: CID });

		// Case B: explicitly replacing reviewer and expiry date updates them; later clearing removes them.
		const modal2 = new EvidenceLinkModal({ app, folder: FOLDER }) as unknown as ModalInternals;
		modal2.control = CONTROL_B;
		modal2.evidencePath = EVIDENCE;
		await modal2.resolvePair(CONTROL_B, EVIDENCE);
		modal2.reviewer = 'Jordan Patel';
		modal2.reviewerEdited = true;
		modal2.expiresAt = '2028-01-15';
		modal2.expiresAtEdited = true;
		await modal2.create();

		const afterReplace = files.get(linkPath)!;
		expect(fmOf(afterReplace).reviewer).toBe('Jordan Patel');
		expect(fmOf(afterReplace).expires_at).toBe('2028-01-15');
		expect(afterReplace).toContain('review_date: 2026-12-15');

		// Case C: reopen shows the present values, and explicitly clearing removes them.
		const modal3 = new EvidenceLinkModal({ app, folder: FOLDER }) as unknown as ModalInternals;
		modal3.control = CONTROL_B;
		modal3.evidencePath = EVIDENCE;
		await modal3.resolvePair(CONTROL_B, EVIDENCE);
		expect(modal3.reviewer).toBe('Jordan Patel');
		expect(modal3.expiresAt).toBe('2028-01-15');
		modal3.reviewer = '';
		modal3.reviewerEdited = true;
		modal3.expiresAt = '';
		modal3.expiresAtEdited = true;
		await modal3.create();

		const afterClear = fmOf(files.get(linkPath)!);
		expect(afterClear.reviewer).toBeUndefined();
		expect(afterClear.expires_at).toBeUndefined();
		expect(afterClear.review_date).toBe('2026-12-15');
	});
});
