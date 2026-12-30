/** Vaults written by older releases' own code, and what a person adds to them. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseYaml } from 'obsidian';
import { createFsApp } from '../../cli/fs-app';
import { importSssom } from '../../src/import/sssom-importer';
import { startConversion } from '../../src/mappings/mapping-conversion';
import { parseMappingTable } from '../../src/mappings/mapping-table';

export const SET = 'iset-rkwfn4';
export const HASH = 'sha256-9ecc2d47e29852fa06bf3018efd05faa6dda68899f42b8dbc25582ebc6cec1c1';
export const DIGEST = 'sha256-ded21c42';
export const FOLDER = '_crosswalker/mappings/acme-to-beta';
export const AC1 = `${FOLDER}/cw-acme-ac-1-ba7576e3bd-beta-b-10-6c289a188f.md`;
export const AC2 = `${FOLDER}/cw-acme-ac-2-e07277f750-beta-b-20-7438bc06c3.md`;
export const TABLE = `${FOLDER}/acme-to-beta.mapping-table.tsv`;
export const VERSIONS = ['0.1.3', '0.1.4', '0.1.5', '0.1.6'];
export const NOTE_SETS = [...VERSIONS.map((v) => `${v}-notes`), '0.1.6-table-to-notes', '0.1.2-refreshed-by-0.1.6'];
export const TABLE_SETS = ['0.1.6-table', '0.1.6-notes-to-table'];

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

export interface Vault { app: any; source: string; root: string; read(p: string): string; write(p: string, t: string): void; files(): Record<string, string> }
export function open(name: string, edit?: (files: Record<string, string>) => void): Vault {
	const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/older-mapping-sets', `${name}.json`), 'utf8')) as { source: string; files: Record<string, string> };
	edit?.(fixture.files);
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-older-set-'));
	dirs.push(root);
	for (const [file, text] of Object.entries(fixture.files)) {
		fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
		fs.writeFileSync(path.join(root, file), text);
	}
	const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
	const files = () => {
		const out: Record<string, string> = {};
		const walk = (at: string) => {
			for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
				const full = path.join(at, entry.name);
				if (entry.isDirectory()) { if (entry.name !== '.trash') walk(full); }
				else out[path.relative(root, full)] = fs.readFileSync(full, 'utf8');
			}
		};
		walk(root);
		return out;
	};
	return { app: createFsApp(root), source: fixture.source, root, read, files, write: (p, t) => fs.writeFileSync(path.join(root, p), t) };
}
export const refresh = (vault: Vault, form: 'notes' | 'table' = 'notes', source = vault.source) =>
	importSssom(vault.app, source, null, null, { importSet: { id: SET }, mappingForm: form });
export const convert = (vault: Vault, to: 'notes' | 'table') => startConversion(vault.app, {}, SET, to);
export const parts = (text: string) => {
	const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text)!;
	const { _crosswalker, ...own } = parseYaml(match[1]) as Record<string, any>;
	return { own, body: match[2], record: _crosswalker as Record<string, any> };
};
export const edges = (files: Record<string, string>) => Object.fromEntries(Object.entries(files).filter(([p]) => /\/cw-[^/]*\.md$/.test(p)));
export const errorsOf = (result: Awaited<ReturnType<typeof refresh>>) => result.generation!.errors.map((e) => e.message).join('\n');

/** What a person adds: a review, their own notes and fields, a tag, and text under the managed block. */
export const PERSONAL = 'review_status: approved\nreviewer: Sam Example\nreview_date: 2026-10-05\nreview_notes: "Checked: both sides"\nticket: SEC-42\n';
export const addPersonal = (files: Record<string, string>) => {
	files[AC1] = files[AC1].replace('title:', `${PERSONAL}title:`).replace('  - crosswalk/acme-to-beta', '  - crosswalk/acme-to-beta\n  - my-tag') + '\nMy own paragraph.  \n\n- a list\n';
	files['Notes/plan.md'] = `See [[${AC1.replace(/\.md$/, '')}|the mapping]].\n`;
};
export const addTablePersonal = (files: Record<string, string>) => {
	files[TABLE] = files[TABLE].split('\n').map((line) => {
		if (!line.includes('\tacme:AC-1\t')) return line;
		const cells = line.split('\t');
		cells.splice(-4, 4, 'approved', 'Sam Example', '"{""review_notes"":""Checked""}"', '"{""ticket"":""SEC-42""}"');
		return cells.join('\t');
	}).join('\n');
};
export const rowsOf = (text: string) => parseMappingTable(text).rows;
export const stampOf = (text: string) => parseMappingTable(text).header.crosswalker_provenance!.recipe as Record<string, string>;
export const conversionReady = (files: Record<string, string>) => { files[AC1] = files[AC1].replace('title:', `${PERSONAL}title:`); };
