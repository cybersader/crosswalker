/**
 * Behavior tests for Fix 1 (issue #342):
 * - SSSOM header comments without a space after `#` parse the same as `# key:`.
 * - Data rows whose first cell starts with `#` are not mistaken for header comments.
 * - Crosswalker's own `.mapping-table.tsv` and `.removed-reviews.tsv` files are
 *   excluded from the SSSOM vault picker and refused by content (header), never
 *   by filename or path, before anything is written.
 * - SSSOM preview names the chosen vault file.
 * - Ordinary SSSOM files, including Crosswalker's own SSSOM export, still import
 *   and round-trip with sssom_predicate, curie_map and mapping_set_version intact.
 */

import { TFile, TFolder, type App } from 'obsidian';
import { parseSssomTsv } from '../src/import/sssom-parser';
import { importSssom } from '../src/import/sssom-importer';
import { runImportStrm } from '../src/import/strm-importer';
import { SssomImportModal } from '../src/import/sssom-import-modal';
import { exportFolderAsSssomTsv } from '../src/export/sssom-exporter';
import { MAPPING_TABLE_FORMAT, serializeMappingTable } from '../src/mappings/mapping-table';
import { REMOVED_REVIEWS_FORMAT, serializeRemovedReviews } from '../src/mappings/removed-reviews';
import type CrosswalkerPlugin from '../src/main';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml = require('js-yaml') as { load: (s: string) => unknown };

function makeVault(initial: Record<string, string> = {}) {
	const files = new Map<string, string>(Object.entries(initial));
	const folders = new Set<string>(['']);

	const app = {
		vault: {
			getFiles: () => [...files.keys()].map((p) => new TFile(p)),
			getMarkdownFiles: () => [...files.keys()].filter((p) => p.endsWith('.md')).map((p) => new TFile(p)),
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
			delete: async (file: { path: string }) => { files.delete(file.path); },
		},
		fileManager: { renameFile: async () => {} },
		metadataCache: {
			getFileCache: (file: { path: string }) => {
				const text = files.get(file.path);
				if (!text) return null;
				const m = /^---\n([\s\S]*?)\n---/.exec(text.replace(/\r\n/g, '\n'));
				if (!m) return { frontmatter: {} };
				return { frontmatter: (yaml.load(m[1]) as Record<string, unknown>) ?? {} };
			},
			on: () => ({}),
			offref: () => {},
		},
	};
	return { app: app as unknown as App, files };
}

function makeSampleMappingTableTsv(): string {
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

function makeSampleRemovedReviewsTsv(): string {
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

const VALID_SSSOM = [
	'# curie_map:',
	'#   alpha: "https://example.invalid/alpha/"',
	'#   beta: "https://example.invalid/beta/"',
	'#   skos: "http://www.w3.org/2004/02/skos/core#"',
	'# mapping_set_id: "https://example.invalid/sets/alpha-to-beta"',
	'# mapping_set_version: "2.1"',
	'# license: "https://creativecommons.org/publicdomain/zero/1.0/"',
	'# subject_source: "alpha"',
	'# object_source: "beta"',
	'subject_id\tpredicate_id\tobject_id\tmapping_justification\tconfidence\tsubject_label\tobject_label',
	'alpha:A-1\tskos:exactMatch\tbeta:B-1\tsemapv:ManualMappingCuration\t0.95\tAccess policy\tPolicy review',
	'alpha:A-2\tskos:broadMatch\tbeta:B-2\tsemapv:ManualMappingCuration\t0.8\tAccount review\tUser lifecycle',
].join('\n');

describe('SSSOM parser header comments without a space after # and #-prefixed data rows', () => {
	it('parses #key: value headers identically to # key: value including nested curie_map and creator_id', () => {
		const noSpace = [
			'#curie_map:',
			'#  alpha: https://example.invalid/alpha/',
			'#  beta: https://example.invalid/beta/',
			'#mapping_set_id: https://example.invalid/sets/compact',
			'#mapping_set_version: 3.0',
			'#creator_id:',
			'#  - orcid:0000-0001-2345-6789',
			'#subject_source: alpha',
			'#object_source: beta',
			'subject_id\tpredicate_id\tobject_id',
			'alpha:A-1\tskos:closeMatch\tbeta:B-1',
		].join('\n');

		const withSpace = [
			'# curie_map:',
			'#   alpha: https://example.invalid/alpha/',
			'#   beta: https://example.invalid/beta/',
			'# mapping_set_id: https://example.invalid/sets/compact',
			'# mapping_set_version: 3.0',
			'# creator_id:',
			'#   - orcid:0000-0001-2345-6789',
			'# subject_source: alpha',
			'# object_source: beta',
			'subject_id\tpredicate_id\tobject_id',
			'alpha:A-1\tskos:closeMatch\tbeta:B-1',
		].join('\n');

		const a = parseSssomTsv(noSpace);
		const b = parseSssomTsv(withSpace);
		expect(a.errors).toEqual([]);
		expect(a.warnings).toEqual([]);
		expect(a.header).toEqual(b.header);
		expect(a.rows).toEqual(b.rows);
	});

	it('does not mistake a data row whose first cell starts with # for a header comment', () => {
		const tsv = [
			'#mapping_set_id: https://example.invalid/sets/hash-cell',
			'comment\tsubject_id\tpredicate_id\tobject_id',
			'#note about row one\talpha:A-1\tskos:exactMatch\tbeta:B-1',
			'#second comment\talpha:A-2\tskos:closeMatch\tbeta:B-2',
		].join('\n');

		const parsed = parseSssomTsv(tsv);
		expect(parsed.errors).toEqual([]);
		expect(parsed.header.mapping_set_id).toBe('https://example.invalid/sets/hash-cell');
		expect(parsed.rows).toHaveLength(2);
		expect(parsed.rows[0].comment).toBe('#note about row one');
		expect(parsed.rows[0].subject_id).toBe('alpha:A-1');
		expect(parsed.rows[1].comment).toBe('#second comment');
		expect(parsed.rows[1].subject_id).toBe('alpha:A-2');
	});

	it('keeps a data row whose subject_id cell starts with # as data rather than a header comment', () => {
		const tsv = [
			'#mapping_set_id: https://example.invalid/sets/hash-subject',
			'subject_id\tpredicate_id\tobject_id',
			'#raw:1\tskos:closeMatch\tbeta:B-1',
		].join('\n');

		const parsed = parseSssomTsv(tsv);
		expect(parsed.errors).toEqual([]);
		expect(parsed.rows).toHaveLength(1);
		expect(parsed.rows[0].subject_id).toBe('#raw:1');
	});
});

describe('Refusing Crosswalker internal mapping files by content before any write', () => {
	it('refuses Crosswalker mapping-table content in parseSssomTsv, importSssom, and runImportStrm with zero writes', async () => {
		const tableTsv = makeSampleMappingTableTsv();
		const parsed = parseSssomTsv(tableTsv);
		expect(parsed.rows).toEqual([]);
		expect(parsed.errors).toHaveLength(1);
		expect(parsed.errors[0]).toContain('Crosswalker\'s own stored mapping table');
		expect(parsed.errors[0]).toContain('Review a mapping table');
		expect(parsed.errors[0]).toContain('Import and export: export folder as a crosswalk mapping file');

		const { app, files } = makeVault();
		const sssomRes = await importSssom(app, tableTsv, null, null, { importSet: 'new', runTier2Projection: false });
		expect(sssomRes.skipped).toBe('parse-error');
		expect(sssomRes.parse.errors[0]).toContain('Crosswalker\'s own stored mapping table');
		expect(files.size).toBe(0);

		const strmRes = await runImportStrm(app, tableTsv, undefined, null, null, { importSet: 'new', runTier2Projection: false });
		expect(strmRes.generation?.success).toBe(false);
		expect(strmRes.generation?.errors[0]?.message).toContain('Crosswalker\'s own stored mapping table');
		expect(files.size).toBe(0);
	});

	it('refuses Crosswalker removed-reviews content in parseSssomTsv and importSssom with zero writes', async () => {
		const removedTsv = makeSampleRemovedReviewsTsv();
		const parsed = parseSssomTsv(removedTsv);
		expect(parsed.rows).toEqual([]);
		expect(parsed.errors).toHaveLength(1);
		expect(parsed.errors[0]).toContain('removed mapping reviews file');
		expect(parsed.errors[0]).toContain('original mapping source file');

		const { app, files } = makeVault();
		const sssomRes = await importSssom(app, removedTsv, null, null, { importSet: 'new', runTier2Projection: false });
		expect(sssomRes.skipped).toBe('parse-error');
		expect(files.size).toBe(0);
	});

	it('refuses no-space #crosswalker_format headers too', () => {
		const compactTable = makeSampleMappingTableTsv().replace(/^# /gm, '#');
		const parsed = parseSssomTsv(compactTable);
		expect(parsed.rows).toEqual([]);
		expect(parsed.errors[0]).toContain('Crosswalker\'s own stored mapping table');
	});
});

describe('SSSOM export -> re-import round trip', () => {
	it('preserves sssom_predicate, curie_map and mapping_set_version when re-importing Crosswalker SSSOM export', async () => {
		const { app, files } = makeVault();
		const first = await importSssom(app, VALID_SSSOM, null, null, {
			importSet: 'new',
			mappingForm: 'notes',
			runTier2Projection: false,
		});
		expect(first.generation?.success).toBe(true);
		expect(first.generation?.created).toHaveLength(2);

		const exported = await exportFolderAsSssomTsv(app, first.folder!);
		expect(exported.rowCount).toBe(2);
		expect(exported.tsv).toContain('# curie_map:');
		expect(exported.tsv).toContain('# mapping_set_version: "2.1"');
		expect(exported.tsv).not.toContain('crosswalker_format');

		// Re-import into a fresh vault and verify original predicates and release header survive.
		const fresh = makeVault();
		const second = await importSssom(fresh.app, exported.tsv, null, null, {
			importSet: 'new',
			mappingForm: 'notes',
			runTier2Projection: false,
		});
		expect(second.skipped).toBeUndefined();
		expect(second.parse.errors).toEqual([]);
		expect(second.generation?.success).toBe(true);
		expect(second.generation?.created).toHaveLength(2);

		const edgeNotes = [...fresh.files.entries()]
			.filter(([p]) => p.startsWith(`${second.folder}/`) && p.endsWith('.md'))
			.map(([, content]) => {
				const m = /^---\n([\s\S]*?)\n---/.exec(content.replace(/\r\n/g, '\n'));
				return yaml.load(m![1]) as Record<string, unknown>;
			});
		const edges = edgeNotes.filter((fm) => fm.kind === 'crosswalk-edge');
		const release = edgeNotes.find((fm) => fm.kind === 'mapping-set');
		expect(edges.map((e) => e.sssom_predicate).sort()).toEqual(['skos:broadMatch', 'skos:exactMatch']);
		expect(release?.mapping_set_version).toBe('2.1');
		expect(release?.curie_map).toEqual({
			alpha: 'https://example.invalid/alpha/',
			beta: 'https://example.invalid/beta/',
			skos: 'http://www.w3.org/2004/02/skos/core#',
		});
		expect(files.size).toBeGreaterThan(0);
	});
});

describe('SssomImportModal picker filtering, paste refusal, and preview filename', () => {
	function makeElement(): HTMLElement {
		const el = document.createElement('div');
		const augment = (node: HTMLElement): HTMLElement => {
			const record = node as HTMLElement & Record<string, unknown>;
			if (!record.empty) record.empty = () => { node.innerHTML = ''; };
			if (!record.setText) record.setText = (text: string) => { node.textContent = text; };
			if (!record.createEl) {
				record.createEl = (tag: string, opts?: { text?: string; cls?: string; attr?: Record<string, string> }) => {
					const child = document.createElement(tag);
					if (opts?.text !== undefined) child.textContent = opts.text;
					if (opts?.cls) child.className = opts.cls;
					if (opts?.attr) {
						for (const [k, v] of Object.entries(opts.attr)) child.setAttribute(k, v);
					}
					node.appendChild(child);
					return augment(child);
				};
			}
			if (!record.createDiv) record.createDiv = (opts?: { text?: string; cls?: string; attr?: Record<string, string> }) => (record.createEl as (tag: string, o?: unknown) => HTMLElement)('div', opts);
			if (!record.createSpan) record.createSpan = (opts?: { text?: string; cls?: string; attr?: Record<string, string> }) => (record.createEl as (tag: string, o?: unknown) => HTMLElement)('span', opts);
			return node;
		};
		return augment(el);
	}

	const pluginStub = {
		settings: { defaultMappingForm: 'notes' },
		runProjection: null,
		precomputeClosure: null,
	} as unknown as CrosswalkerPlugin;

	it('excludes .mapping-table.tsv and .removed-reviews.tsv from the SSSOM vault file picker', async () => {
		const { app } = makeVault({
			'_crosswalker/mappings/alpha-to-beta/alpha-to-beta.mapping-table.tsv': makeSampleMappingTableTsv(),
			'_crosswalker/mappings/alpha-to-beta/alpha-to-beta.removed-reviews.tsv': makeSampleRemovedReviewsTsv(),
			'Imports/alpha-to-beta.sssom.tsv': VALID_SSSOM,
			'Imports/other.tsv': VALID_SSSOM,
		});
		const modal = new SssomImportModal(app, pluginStub, 'mapping-file');
		const offeredPaths: string[] = [];

		// eslint-disable-next-line @typescript-eslint/no-var-requires
		const obsidianModule = require('obsidian') as { Setting: new (el: HTMLElement) => Record<string, unknown> };
		const RealSetting = obsidianModule.Setting;
		const importButtonState = { disabled: false };
		obsidianModule.Setting = class {
			setName(name: string) { offeredPaths.push(name); return this; }
			setDesc() { return this; }
			addDropdown() { return this; }
			addButton(cb: (btn: Record<string, unknown>) => void) {
				const btn = {
					setButtonText() { return this; },
					setCta() { return this; },
					setDisabled(disabled: boolean) { importButtonState.disabled = disabled; return this; },
					onClick() { return this; },
				};
				cb(btn);
				return this;
			}
		} as unknown as typeof RealSetting;
		try {
			await (modal as unknown as { openFilePicker(): Promise<void> }).openFilePicker();
			expect(offeredPaths).toEqual(['Imports/alpha-to-beta.sssom.tsv', 'Imports/other.tsv']);
			expect(offeredPaths.some((p) => p.endsWith('.mapping-table.tsv'))).toBe(false);
			expect(offeredPaths.some((p) => p.endsWith('.removed-reviews.tsv'))).toBe(false);

			// Use the real modal's refreshPreview for file naming and paste refusal:
			(modal as unknown as { contentEl: HTMLElement }).contentEl = makeElement();
			modal.onOpen();

			// 1. Chosen vault file is named in preview.
			(modal as unknown as { source: unknown; parsedTsv: string }).source = {
				kind: 'vault-file',
				path: 'Imports/alpha-to-beta.sssom.tsv',
			};
			(modal as unknown as { parsedTsv: string }).parsedTsv = VALID_SSSOM;
			await (modal as unknown as { refreshPreview(): Promise<void> }).refreshPreview();
			const previewText = (modal as unknown as { contentEl: HTMLElement }).contentEl.textContent ?? '';
			expect(previewText).toContain('Source file');
			expect(previewText).toContain('Imports/alpha-to-beta.sssom.tsv');
			expect(previewText).toContain('Mapping rows');
			expect(importButtonState.disabled).toBe(false);

			// 2. Pasting Crosswalker's own mapping table refuses in preview and disables Import.
			(modal as unknown as { source: unknown; parsedTsv: string }).source = {
				kind: 'paste',
				content: makeSampleMappingTableTsv(),
			};
			(modal as unknown as { parsedTsv: string }).parsedTsv = makeSampleMappingTableTsv();
			await (modal as unknown as { refreshPreview(): Promise<void> }).refreshPreview();
			const errorText = (modal as unknown as { contentEl: HTMLElement }).contentEl.textContent ?? '';
			expect(errorText).toContain('Crosswalker\'s own stored mapping table');
			expect(errorText).toContain('Review a mapping table');
			expect(importButtonState.disabled).toBe(true);
		} finally {
			obsidianModule.Setting = RealSetting;
		}
	});
});
