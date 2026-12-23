/**
 * import-wizard-keys.test.ts: property keys proposed and written by the classic
 * import wizard (2026-12-18).
 *
 * Before: a header with no ASCII letters or digits became an empty key, two
 * such headers (or `Title` and `TITLE`) shared one key and the later value
 * silently replaced the earlier one, and a typed key such as `Status: Final`
 * was written bare, which broke the whole properties block.
 *
 * Non-ASCII text is built from \u escapes so this file's bytes cannot drift
 * between Unicode normal forms (see vault-path-normalization-am45).
 */

import { TFile, TFolder } from 'obsidian';
import {
	buildConfigFromWizardState,
	generateNotes,
	resolveWizardPropertyKeys,
	type GenerationOptions,
} from '../src/generation/generation-engine';
import { ImportFlow } from '../src/import/import-wizard';
import { defaultPropertyKey, resolveUniquePropertyKeys } from '../src/import/property-key';
import type { ParsedData } from '../src/types/config';
import { parseNoteAsConsumer } from './helpers/consumer-view';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml = require('js-yaml') as { load: (s: string) => unknown };

const KANRISAKU = '\u7BA1\u7406\u7B56'; // a Japanese header, "management measure"
const TOUSEI = '\u7D71\u5236'; // a Japanese header, "control"
const CYRILLIC = '\u041A\u043E\u043D\u0442\u0440\u043E\u043B\u044C'; // Cyrillic "Kontrol'"
const CYRILLIC_LOWER = '\u043A\u043E\u043D\u0442\u0440\u043E\u043B\u044C';
const CONTROLE = 'Contr\u00F4le'; // French, o with circumflex

type ColumnConfig = { useAs: string; outputKey: string; folderTemplates?: string[] };
const normalizeKey = (name: string): string => ImportFlow.prototype.normalizeKey.call({}, name);

describe('default property keys', () => {
	it('keeps the historical key for every header with ASCII letters or digits', () => {
		expect(defaultPropertyKey('Control ID')).toBe('control_id');
		expect(defaultPropertyKey('CIS Safeguard #')).toBe('cis_safeguard');
		expect(defaultPropertyKey('800-53')).toBe('800_53');
		expect(defaultPropertyKey('  Title  ')).toBe('title');
		// Unchanged on purpose: re-deriving accented headers would move keys
		// already written to notes.
		expect(defaultPropertyKey(CONTROLE)).toBe('contr_le');
	});

	it('gives a header with no ASCII letters or digits its own non-empty key', () => {
		expect(defaultPropertyKey(KANRISAKU)).toBe(KANRISAKU);
		expect(defaultPropertyKey(TOUSEI)).toBe(TOUSEI);
		expect(defaultPropertyKey(`${KANRISAKU} / ${TOUSEI}`)).toBe(`${KANRISAKU}_${TOUSEI}`);
		expect(defaultPropertyKey(CYRILLIC)).toBe(CYRILLIC_LOWER);
		expect(defaultPropertyKey('# / -')).toBe('');
	});

	it('is the rule the wizard proposes', () => {
		for (const header of ['Control ID', CONTROLE, KANRISAKU, TOUSEI, '']) {
			expect(normalizeKey(header)).toBe(defaultPropertyKey(header));
		}
		expect(normalizeKey(KANRISAKU)).not.toBe(normalizeKey(TOUSEI));
	});
});

describe('unique property keys', () => {
	it('keeps the first key, renames later duplicates and fills empty keys', () => {
		const resolved = resolveUniquePropertyKeys([
			{ column: 'Title', key: 'title' },
			{ column: 'TITLE', key: 'title' },
			{ column: 'Heading', key: 'title' },
			{ column: 'Blank', key: '   ' },
			{ column: KANRISAKU, key: '' },
			{ column: '#', key: '' },
			{ column: 'Other #', key: '' },
		]);
		expect([...resolved.entries()]).toEqual([
			['Title', { key: 'title' }],
			['TITLE', { key: 'title_2', adjusted: 'duplicate', requested: 'title' }],
			['Heading', { key: 'title_3', adjusted: 'duplicate', requested: 'title' }],
			['Blank', { key: 'blank', adjusted: 'empty' }],
			[KANRISAKU, { key: KANRISAKU, adjusted: 'empty' }],
			['#', { key: 'value', adjusted: 'empty' }],
			['Other #', { key: 'other', adjusted: 'empty' }],
		]);
	});

	it('never takes a key that something else writes or another column asked for', () => {
		const resolved = resolveUniquePropertyKeys([
			{ column: 'title', key: '' },
			{ column: 'Name', key: 'title' },
			{ column: 'NAME', key: 'title' },
			{ column: 'Other', key: 'title_2' },
			{ column: 'Owner', key: 'owner' },
		], ['owner']);
		expect([...resolved].map(([column, { key }]) => [column, key])).toEqual([
			['title', 'title_3'], ['Name', 'title'], ['NAME', 'title_4'], ['Other', 'title_2'], ['Owner', 'owner_2'],
		]);
	});

	it('leaves a config with unique keys exactly as before', () => {
		const columns = ['id', 'name', 'family', 'related', 'notes', 'ignored'];
		const configs = new Map<string, ColumnConfig>([
			['id', { useAs: 'title', outputKey: 'id' }],
			['name', { useAs: 'frontmatter', outputKey: 'name' }],
			['family', { useAs: 'frontmatter', outputKey: 'control_family' }],
			['related', { useAs: 'link', outputKey: 'related' }],
			['notes', { useAs: 'body', outputKey: 'Notes' }],
			['ignored', { useAs: 'skip', outputKey: 'ignored' }],
		]);
		expect(buildConfigFromWizardState(configs, columns).mapping).toEqual({
			hierarchy: [],
			frontmatter: [
				{ column: 'name', key: 'name' },
				{ column: 'family', key: 'control_family' },
			],
			links: [{ column: 'related', type: 'wikilink', location: 'frontmatter', frontmatterKey: 'related' }],
			body: [{ column: 'notes', heading: 'Notes' }],
			filename: { template: '{id}', sanitize: true },
		});
	});

	it('sends no empty or duplicate key to generation, across properties and links', () => {
		const columns = ['Title', 'TITLE', KANRISAKU, TOUSEI, 'Link', 'Empty', 'Section'];
		const configs = new Map<string, ColumnConfig>(columns.map((c) => [c, { useAs: 'frontmatter', outputKey: normalizeKey(c) }]));
		configs.set('Link', { useAs: 'link', outputKey: 'title' });
		configs.set('Empty', { useAs: 'frontmatter', outputKey: '' });
		// Body headings are not properties and keep their text.
		configs.set('Section', { useAs: 'body', outputKey: 'title' });

		const { mapping } = buildConfigFromWizardState(configs, columns);
		const keys = [
			...(mapping?.frontmatter ?? []).map((f) => f.key),
			...(mapping?.links ?? []).map((l) => l.frontmatterKey),
		];
		// TITLE wrote `title` before keys were unique, so it still does.
		expect(keys).toEqual(['title_2', 'title', KANRISAKU, TOUSEI, 'empty', 'title_3']);
		expect(mapping?.body).toEqual([{ column: 'Section', heading: 'title' }]);
		expect(new Set(keys).size).toBe(keys.length);
		expect(keys.every((k) => typeof k === 'string' && k.trim() !== '')).toBe(true);

		// The preview reads the same resolution.
		expect(resolveWizardPropertyKeys(configs, columns).get('Title')).toEqual({ key: 'title_2', adjusted: 'duplicate', requested: 'title' });
	});

	it('writes a typed key containing ": " as a quoted key in the sample preview', () => {
		const row = { id: 'CTL-1', status: '? TBD' };
		const parsedData: ParsedData = { columns: Object.keys(row), rows: [row], rowCount: 1 };
		const preview = ImportFlow.prototype.buildSampleNotePreview.call({ parsedData }, {
			mapping: {
				hierarchy: [],
				frontmatter: [{ column: 'status', key: 'Status: Final' }],
				links: [],
				body: [],
				filename: { template: '{id}', sanitize: true },
			},
		});
		expect(preview).toContain('"Status: Final": "? TBD"');
		expect(parseNoteAsConsumer(preview).frontmatter['Status: Final']).toBe('? TBD');
	});
});

describe('generation keeps every column when headers collide', () => {
	function makeVaultApp() {
		const files = new Map<string, string>();
		const folders = new Set<string>(['']);
		const app = {
			vault: {
				getMarkdownFiles: () => [...files.keys()].map((path) => new TFile(path)),
				getAbstractFileByPath: (path: string) => {
					if (files.has(path)) return new TFile(path);
					if (folders.has(path)) return new TFolder(path);
					return null;
				},
				create: async (path: string, content: string) => {
					files.set(path, content);
					return new TFile(path);
				},
				modify: async (file: { path: string }, content: string) => {
					files.set(file.path, content);
				},
				read: async (file: { path: string }) => files.get(file.path) ?? '',
				createFolder: async (path: string) => {
					folders.add(path);
				},
			},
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
		return { app: app as any, files };
	}

	it('writes both CJK columns, both case-variant columns and a typed key with ": "', async () => {
		const row = {
			id: 'CTL-1',
			[KANRISAKU]: 'first measure',
			[TOUSEI]: 'second measure',
			Title: 'first title',
			TITLE: 'second title',
			status: '? TBD',
		};
		const columns = Object.keys(row);
		const configs = new Map<string, ColumnConfig>(columns.map((c) => [c, { useAs: 'frontmatter', outputKey: normalizeKey(c) }]));
		configs.set('id', { useAs: 'title', outputKey: 'id' });
		configs.set('status', { useAs: 'frontmatter', outputKey: 'Status: Final' });
		const config = buildConfigFromWizardState(configs, columns);

		const { app, files } = makeVaultApp();
		const parsedData: ParsedData = { columns, rows: [{ ...row }], rowCount: 1 };
		const options: GenerationOptions = { basePath: 'Frameworks', overwriteMode: 'replace', createFolders: true };
		const result = await generateNotes(app, parsedData, config, options);

		expect(result.errors).toEqual([]);
		expect(result.created).toHaveLength(1);
		const { frontmatter } = parseNoteAsConsumer(files.get(result.created[0])!);
		expect(frontmatter[KANRISAKU]).toBe('first measure');
		expect(frontmatter[TOUSEI]).toBe('second measure');
		expect(frontmatter.title).toBe('second title');
		expect(frontmatter.title_2).toBe('first title');
		expect(frontmatter['Status: Final']).toBe('? TBD');
		expect(frontmatter['']).toBeUndefined();
	});
});
