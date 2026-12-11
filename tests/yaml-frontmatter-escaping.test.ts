/**
 * yaml-frontmatter-escaping.test.ts — regression tests for multiline, backslash,
 * control-character, and Unicode line-break escaping in YAML frontmatter emitters.
 */

import { TFile, TFolder, parseYaml } from 'obsidian';
import {
	buildNoteContent,
	formatYamlValue,
	generateNotes,
	type GenerationOptions,
} from '../src/generation/generation-engine';
import { ImportFlow } from '../src/import/import-wizard';
import { buildEvidenceLink } from '../src/views/evidence-link';
import type { ImportSetOption } from '../src/generation/import-set';
import type { Recipe } from '../src/render';
import type { ImportRecipe, ParsedData } from '../src/types/config';
import { parseNoteAsConsumer } from './helpers/consumer-view';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml = require('js-yaml') as { load: (s: string) => unknown };

describe('formatYamlValue and buildNoteContent multiline & control-char escaping', () => {
	it('emits single-line double-quoted YAML for multiline column-0 bullets and round-trips via js-yaml', () => {
		const multiline = '- Area 1\n- Area 2';
		const note = buildNoteContent({ scope: multiline, title: 'Control One' }, '# Control One\n');

		// Must be a single YAML line with escaped \n, never a raw newline inside quotes.
		const fmBlock = note.split('---')[1];
		const fmLines = fmBlock.trim().split('\n');
		expect(fmLines).toEqual([
			'scope: "- Area 1\\n- Area 2"',
			'title: Control One',
		]);

		const { frontmatter } = parseNoteAsConsumer(note);
		expect(frontmatter.scope).toBe(multiline);
		expect(frontmatter.title).toBe('Control One');
	});

	it('round-trips CRLF, tabs, backslashes, quotes, control chars, NEL, and Unicode line breaks', () => {
		const intent = {
			crlf: 'line 1\r\nline 2',
			tabbed: 'col1\tcol2',
			win_path: 'C:\\path\\"quoted"',
			bare_backslash: 'folder\\file',
			controls: 'nul:\x00 bell:\x07 bs:\x08 ff:\x0c us:\x1f del:\x7f',
			unicode_breaks: 'nel:\u0085 ls:\u2028 ps:\u2029',
			nested: {
				bullets: '- Step 1\n- Step 2',
			},
			items: [
				'- Item A\n- Item B',
				'plain item',
			],
		};

		const note = buildNoteContent(intent, '# Body\n');
		const fmBlock = note.split('---')[1];

		// No literal CR, DEL, NEL, LS, or PS may appear raw in the YAML block.
		expect(fmBlock).not.toMatch(/[\r\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u0085\u2028\u2029]/);
		// Every emitted scalar line must remain single-line (no raw newline splitting a quoted scalar).
		for (const line of fmBlock.trim().split('\n')) {
			const trimmed = line.trim();
			if (trimmed.includes(': "') || trimmed.startsWith('- "')) {
				expect(trimmed.endsWith('"')).toBe(true);
			}
		}

		const { frontmatter } = parseNoteAsConsumer(note);
		expect(frontmatter).toEqual(intent);
	});

	it('keeps ordinary single-line values byte-identical', () => {
		expect(formatYamlValue('Default Accounts')).toBe('Default Accounts');
		expect(formatYamlValue('[[T1078]]')).toBe('"[[T1078]]"');
		expect(formatYamlValue('ratio 3:1')).toBe('"ratio 3:1"');
		expect(formatYamlValue('He said "hi"')).toBe('"He said \\"hi\\""');
		expect(formatYamlValue('2024-01-05')).toBe('"2024-01-05"');
		expect(formatYamlValue('true')).toBe('"true"');
		expect(formatYamlValue(true)).toBe('true');
		expect(formatYamlValue(42)).toBe('42');
	});
});

describe('ImportFlow.buildSampleNotePreview escaping', () => {
	function renderPreview(row: Record<string, unknown>, config: Partial<ImportRecipe>): string {
		const parsedData: ParsedData = {
			columns: Object.keys(row),
			rows: [row],
			rowCount: 1,
		};
		return ImportFlow.prototype.buildSampleNotePreview.call({ parsedData }, config);
	}

	it('escapes multiline, backslash, quote, colon, and YAML-special preview values into valid YAML', () => {
		const row = {
			scope: '- Area 1\n- Area 2',
			path_val: 'C:\\path\\"quoted"',
			notes: 'line 1\r\n\tline 2: #tag\u2028next',
			target: 'Target "A"\nLine 2',
			plain: 'Access Control',
		};
		const preview = renderPreview(row, {
			mapping: {
				hierarchy: [],
				frontmatter: [
					{ column: 'scope', key: 'scope' },
					{ column: 'path_val', key: 'path_val' },
					{ column: 'notes', key: 'notes' },
					{ column: 'plain', key: 'plain' },
				],
				links: [
					{ column: 'target', frontmatterKey: 'related', location: 'frontmatter' },
				],
				body: [],
				filename: { template: '{plain}.md', sanitize: true },
			},
		});

		expect(preview).toContain('scope: "- Area 1\\n- Area 2"');
		expect(preview).toContain('path_val: "C:\\\\path\\\\\\"quoted\\""');
		expect(preview).toContain('plain: Access Control');

		const { frontmatter } = parseNoteAsConsumer(preview);
		expect(frontmatter.scope).toBe(row.scope);
		expect(frontmatter.path_val).toBe(row.path_val);
		expect(frontmatter.notes).toBe(row.notes);
		expect(frontmatter.plain).toBe(row.plain);
		expect(frontmatter.related).toBe(`[[${row.target}]]`);
	});
});

describe('buildEvidenceLink YAML escaping', () => {
	it('escapes multiline bullets, backslashes, and Unicode line breaks in scope and reviewer', () => {
		const scope = '- Region A\n- Region B\r\n\tC:\\audit\\"prod"\u2028tail';
		const reviewer = 'Alex\nLead';
		const { markdown } = buildEvidenceLink({
			controlPath: 'Frameworks/NIST/AC-2.md',
			controlCurie: 'nist-800-53:AC-2',
			evidencePath: 'Evidence/MFA policy.md',
			coverage: 'full',
			status: 'approved',
			scope,
			reviewer,
			folder: 'Evidence/Junctions',
		});

		expect(markdown).toContain('scope: "- Region A\\n- Region B\\r\\n\\tC:\\\\audit\\\\\\"prod\\"\\u2028tail"');
		expect(markdown).toContain('reviewer: "Alex\\nLead"');

		const { frontmatter } = parseNoteAsConsumer(markdown);
		expect(frontmatter.scope).toBe(scope);
		expect(frontmatter.reviewer).toBe(reviewer);
	});
});

describe('re-import replay idempotency with multiline frontmatter', () => {
	function makeVaultApp() {
		const files = new Map<string, string>();
		const folders = new Set<string>(['']);
		const modifyCalls: string[] = [];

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
					modifyCalls.push(file.path);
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

		return { app: app as any, files, modifyCalls };
	}

	const RECIPE: Recipe = {
		recipe: 'sample-controls',
		source: { ontology: 'sample-controls', levels: ['leaf'] },
		target: {
			layout: [{ level: 'leaf', mechanism: 'file', template: '{id}.md' }],
			also_emit: {
				frontmatter: {
					managed: {
						scope: '{scope}',
						notes: '{notes}',
						win_path: '{win_path}',
					},
				},
			},
		},
	};

	const CONFIG: Partial<ImportRecipe> = {
		name: 'sample-controls',
		mapping: {
			hierarchy: [],
			frontmatter: [],
			links: [],
			body: [],
			filename: { template: '{id}.md', sanitize: true },
		},
	};

	it('re-importing a note with multiline frontmatter stays unchanged with zero rewrites', async () => {
		const { app, files, modifyCalls } = makeVaultApp();
		const rows = [
			{
				id: 'CTL-1',
				scope: '- Area 1\n- Area 2',
				notes: 'Line 1\r\n\tIndented line',
				win_path: 'C:\\path\\"quoted"',
			},
		];
		const parsedData: ParsedData = {
			columns: ['id', 'scope', 'notes', 'win_path'],
			rows: rows.map((r) => ({ ...r })),
			rowCount: rows.length,
		};
		const options: GenerationOptions = {
			basePath: 'Frameworks',
			overwriteMode: 'replace',
			createFolders: true,
			recipeOverride: RECIPE,
		};

		const first = await generateNotes(app, parsedData, CONFIG, options);
		expect(first.created).toEqual(['Frameworks/CTL-1.md']);
		expect(first.errors).toEqual([]);

		const notePath = 'Frameworks/CTL-1.md';
		const writtenFirst = files.get(notePath);
		expect(writtenFirst).toBeDefined();

		// Verify valid YAML via both js-yaml and the Obsidian parseYaml mock.
		const parsedConsumer = parseNoteAsConsumer(writtenFirst!);
		expect(parsedConsumer.frontmatter.scope).toBe(rows[0].scope);
		expect(parsedConsumer.frontmatter.notes).toBe(rows[0].notes);
		expect(parsedConsumer.frontmatter.win_path).toBe(rows[0].win_path);

		const fmRaw = writtenFirst!.split('---')[1].trim();
		const parsedMock = parseYaml(fmRaw) as Record<string, unknown>;
		expect(parsedMock.scope).toBe(rows[0].scope);
		expect(parsedMock.notes).toBe(rows[0].notes);
		expect(parsedMock.win_path).toBe(rows[0].win_path);

		const setBlock = (parsedConsumer.frontmatter._crosswalker as { import_set: ImportSetOption }).import_set;
		expect(setBlock?.id).toBeTruthy();

		// Replay the exact same import against the existing set.
		modifyCalls.length = 0;
		const second = await generateNotes(app, parsedData, CONFIG, {
			...options,
			importSet: { id: setBlock.id, scheme: setBlock.scheme },
		});

		expect(second.errors).toEqual([]);
		expect(second.created).toEqual([]);
		expect(second.updated).toEqual([]);
		expect(second.upToDate).toEqual(['Frameworks/CTL-1.md']);
		expect(modifyCalls).toEqual([]);
		expect(files.get(notePath)).toBe(writtenFirst);
	});
});
