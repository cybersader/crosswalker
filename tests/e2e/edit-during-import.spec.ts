/**
 * An edit that lands while an import is writing, in real Obsidian.
 *
 * The unit suite (tests/h3-guarded-note-writes.test.ts) covers every writer with
 * a vault double. This spec checks what a double cannot: the real `Vault.process`,
 * the real metadata cache, and a real rename that rewrites links.
 */
import { browser } from '@wdio/globals';
import { expect } from 'expect';

const BASE = 'Frameworks/Edit-During-Import';
const ROWS = [
	{ id: 'LAB-1', parent: '', name: 'Sample badges' },
	{ id: 'LAB-2', parent: 'LAB-1', name: 'Sample roster' },
	{ id: 'LAB-3', parent: 'LAB-1', name: 'Sample log' },
];
const recipe = (ontology: string, wording: string) => ({
	recipe: ontology,
	source: { ontology, levels: ['leaf'] },
	target: {
		layout: [{ level: 'leaf', mechanism: 'file', template: '{id}.md' }],
		also_emit: {
			frontmatter: { managed: { title: '{name}', parent: '[[{parent}]]' } },
			body: [{ template: `{name} ${wording}`, position: 'append', format: 'text' }],
		},
		enrichment: { children_lists: true, facet_notes: 'none', parent_note: 'sibling' },
	},
});

/** Import once, then refresh while `edits` changes to the parent note land just before its writes. */
async function refreshWhileEditing(ontology: string, edits: number) {
	const base = `${BASE}/${ontology}`;
	return browser.executeObsidian(async ({ app, obsidian }, args) => {
		// @ts-expect-error internal API
		const plugin = app.plugins.plugins['crosswalker'];
		const path = `${args.base}/LAB-1.md`;
		const note = () => app.vault.getAbstractFileByPath(path) as any;
		const parsed = { columns: ['id', 'parent', 'name'], rows: args.rows, rowCount: args.rows.length };
		const options = { basePath: args.base, overwriteMode: 'replace', createFolders: true, sourceFileName: 'invented.csv' };
		const first = await plugin.runImportFromRecipe(parsed, args.before, options);
		const text = await app.vault.read(note());
		const properties = obsidian.parseYaml(/^---\n([\s\S]*?)\n---/.exec(text)![1]) as any;
		const importSet = { id: properties._crosswalker.import_set.id };

		const process = app.vault.process;
		let left = args.edits;
		(app.vault as any).process = async function (file: any, change: (data: string) => string, options?: any) {
			if (file.path === path && left > 0) {
				const n = left--;
				await process.call(app.vault, file, (data: string) =>
					data.replace('\n---\n', `\nreviewer_${n}: alice\n---\n`) + `\nTyped during the import, ${n}.\n`);
			}
			return process.call(app.vault, file, change, options);
		};
		try {
			const second = await plugin.runImportFromRecipe(parsed, args.after, { ...options, importSet });
			return {
				errors: [...first.errors, ...second.errors],
				conflicts: second.conflicts ?? [],
				text: await app.vault.read(note()),
				child: await app.vault.read(app.vault.getAbstractFileByPath(`${args.base}/LAB-2.md`) as any),
			};
		} finally {
			(app.vault as any).process = process;
		}
	}, { base, edits, rows: ROWS, before: recipe(ontology, 'first wording'), after: recipe(ontology, 'second wording') });
}

describe('editing a note while an import is writing it', function () {
	it('keeps the edit and still lands the import', async () => {
		const result = await refreshWhileEditing('edited-once', 1);

		expect(result.errors).toEqual([]);
		expect(result.conflicts).toEqual([]);
		expect(result.text).toContain('reviewer_1: alice');
		expect(result.text).toContain('Typed during the import, 1.');
		expect(result.text).toContain('Sample badges second wording');
		expect(result.text).toContain('[[LAB-2]]');
		expect(result.text).toContain('[[LAB-3]]');
	});

	it('leaves the note alone and reports it when it keeps changing', async () => {
		const result = await refreshWhileEditing('edited-twice', 2);

		expect(result.errors).toEqual([]);
		expect(result.conflicts).toEqual([expect.objectContaining({ path: `${BASE}/edited-twice/LAB-1.md`, code: 'changed-during-import' })]);
		expect(result.text).toContain('Typed during the import, 1.');
		expect(result.text).toContain('Typed during the import, 2.');
		expect(result.text).toContain('Sample badges first wording');
		expect(result.child).toContain('Sample roster second wording');
	});
});
