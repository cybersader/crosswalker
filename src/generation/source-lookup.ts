/**
 * source-lookup.ts: is a control's own ID still written anywhere in the file?
 *
 * Failure mode prevented: a control taken out of the coverage total while the
 * file still has it, because this run filtered, folded, renamed or refused it.
 * The question is put to the raw cells, before any of that can happen, so no
 * list of the ways a record can lose its note has to be kept complete.
 *
 * FAILS CLOSED. A cell that merely mentions the ID keeps the control. Not finding
 * it means something only where looking is known to work: see `provesAbsence`.
 */

import type { App } from 'obsidian';
import { readImportSetRecipe, vaultImportSetRecipeFiles } from '../import/import-set-recipes';
import type { Recipe } from '../render';
import { parseTemplateSegments, renderTemplate } from '../render/template';
import type { ParsedData } from '../types/config';
import { injectiveCurieLocalPart, injectiveDeclaredIdLocalPart, pathIdentityLocalPart, stripCuriePrefix } from './curie';
import type { IdentityIndex } from './identity-index';
import type { ImportSetReference } from './import-set';

/** How a recipe names its controls, and which other tables of the file it reads. */
interface Naming {
	/** What turns one cell into a name, per template. Null when a name takes more than one cell. */
	cell: CellName[] | null;
	byPlace: boolean;
	reads: string[];
}

/** `{v|filters}`. `cuts` when its filters do more than tidy, so the name is not simply the cell. */
interface CellName { template: string; cuts: boolean }

const TIDY = new Set(['optional', 'trim', 'fs-safe', 'name-safe']);
const localPart = (curie: string): string => curie.slice(curie.indexOf(':') + 1);
/**
 * The same for a cell and for every tidied or escaped form of it, so the exact forms
 * are worked out for few cells. Escaping writes a slash as `2f` and naming drops
 * `.md`, so neither may count, wherever it stands.
 */
function looseKey(text: string): string {
	let key = text.replace(/[^A-Za-z0-9]+/g, '');
	for (let shorter; (shorter = key.replace(/2f|md/gi, '')) !== key;) key = shorter;
	return key;
}

/** A name's keys: as it is, and after taking off each digest that escaping may have added. An ID can end like one itself. */
function looseKeysOf(name: string): string[] {
	const keys = [looseKey(name)];
	for (let shorter; (shorter = name.replace(/(?:\.\.|--)[0-9a-f]{10}$/, '')) !== name;) keys.push(looseKey(name = shorter));
	return keys;
}

export class SourceLookup {
	/** What the parser could not read is asked late: a streaming parser adds to it while rows pass. */
	private data: ParsedData | null = null;
	private records = 0;
	private readonly wanted = new Set<string>();
	private readonly keys = new Set<string>();
	private readonly found = new Set<string>();
	private readonly fields = new Set<string>();
	private readonly tables = new Set<string>();
	private readonly cells: CellName[];
	private readonly byPlace: boolean;

	private constructor(
		private readonly importSet: ImportSetReference,
		private readonly owned: IdentityIndex,
		current: Naming,
		/** By recipe digest, for the recipes that wrote this set's notes. A missing one is a recipe nobody kept. */
		private readonly recorded: ReadonlyMap<string, Naming>,
		/** Turns a name into a file name, as sets of before the injective rule did. */
		private readonly fileSafe: (name: string) => string,
		curies: readonly string[],
	) {
		const known = [current, ...recorded.values()];
		this.cells = [...new Map(known.flatMap((naming) => naming.cell ?? []).map((cell) => [cell.template, cell])).values()];
		this.byPlace = known.some((naming) => naming.byPlace);
		for (const curie of curies) {
			const name = localPart(curie);
			for (const part of this.byPlace ? [name, ...name.split('/')] : [name]) {
				this.wanted.add(part);
				for (const key of looseKeysOf(part)) this.keys.add(key);
			}
		}
	}

	/** `template` is the note name this run identifies rows by when they state no ID, where that is not the recipe's own. */
	static async open(
		app: App, importSet: ImportSetReference, owned: IdentityIndex, recipe: Recipe, digest: string | undefined,
		fileSafe: (name: string) => string, template?: string,
	): Promise<SourceLookup> {
		const kind = recipe.target.layout.find((entry) => entry.mechanism === 'file')?.kind;
		// Mappings and evidence links are no controls, so there is nothing to look for.
		const curies = kind === 'crosswalk-edge' || kind === 'junction-note' ? [] : owned.curies();
		const current = namingOf(recipe, template);
		const recorded = new Map<string, Naming>(digest ? [[digest, current]] : []);
		const files = vaultImportSetRecipeFiles(app);
		for (const other of new Set(curies.map((curie) => digestOf(owned, curie)))) {
			const kept = files && other && other !== digest ? await readImportSetRecipe(files, importSet.id, other) : null;
			if (other && kept) recorded.set(other, namingOf(kept as unknown as Recipe));
		}
		return new SourceLookup(importSet, owned, current, recorded, fileSafe, curies);
	}

	/** The same source, with every raw value looked at as it is read. A stream stays one, and is read once. */
	watch(data: ParsedData): ParsedData {
		this.data = data;
		if (this.wanted.size === 0) return data;
		// Only a file of plain text can hide rows inside a cell; see `look`.
		const flat = data.container?.kind !== 'workbook' && data.container?.kind !== 'json';
		const see = (row: unknown): void => {
			this.records += 1;
			this.look(row, flat);
		};
		const { rows, container } = data;
		if (Array.isArray(rows)) rows.forEach(see);
		return {
			...data,
			rows: Array.isArray(rows) ? rows : { async *[Symbol.asyncIterator]() {
				for await (const row of rows) {
					see(row);
					yield row;
				}
			} },
			...(container?.kind === 'workbook' ? { container: { ...container, readSheet: async (sheet: string, headerRow: number) => {
				const table = await container.readSheet(sheet, headerRow);
				this.lookAt(sheetKey(sheet, headerRow), table);
				return table;
			} } } : {}),
			...(container?.kind === 'json' ? { container: { ...container, readDocument: async () => {
				const root = await container.readDocument();
				this.lookAt('document', root);
				return root;
			} } } : {}),
		};
	}

	/** Is this control's ID in what was read? For a control named by its place, every ID on the way to it. */
	has(curie: string): boolean {
		const name = localPart(curie);
		return this.found.has(name) || (this.byPlace && name.split('/').every((part) => this.found.has(part)));
	}

	/**
	 * Does not finding an ID prove anything in this run? Only if something was read
	 * and all of it could be, and looking found every control this set already had
	 * that the run met again. `met` are the controls rows gave.
	 */
	works(met: Iterable<string>): boolean {
		const known = [...met].filter((curie) => this.owned.get(curie));
		return this.records > 0 && !this.unreadable && known.length > 0 && known.every((curie) => this.has(curie));
	}

	/** Only meaningful for a refresh with existing IDs to look for. */
	get empty(): boolean {
		return this.wanted.size > 0 && this.records === 0;
	}

	get unreadable(): boolean {
		return (this.data?.unreadable?.length ?? 0) > 0;
	}

	/**
	 * Could `has` have found THIS control? The others being found does not say so:
	 * `AC-2` is a cell, and `AC-2(1)` may be two. The recipe that wrote its note must
	 * make a name of one value, out of tables this run read as well, and the name must
	 * not be the position a row without one is given.
	 */
	couldFind(curie: string): boolean {
		if (this.importSet.identity_column) return true;
		const naming = this.recorded.get(digestOf(this.owned, curie) ?? '');
		return !!naming?.cell && !/^row-\d+$/.test(localPart(curie)) && naming.reads.every((table) => this.tables.has(table));
	}

	private lookAt(table: string, value: unknown): void {
		if (this.tables.has(table)) return;
		this.tables.add(table);
		this.look(value, false);
	}

	private look(value: unknown, flat: boolean): void {
		if (value === null || value === undefined) return;
		if (Array.isArray(value)) {
			for (const item of value) this.look(item, flat);
		} else if (typeof value === 'object') {
			for (const [field, inner] of Object.entries(value)) {
				if (!this.fields.has(field)) {
					this.fields.add(field);
					this.look(field, flat);
				}
				this.look(inner, flat);
			}
		} else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
			const text = String(value);
			this.lookFor(text);
			for (const { template, cuts } of this.cells) if (cuts) this.lookFor(rendered(template, text));
			// A quote closed too late takes whole rows into one cell, or into a header,
			// and the parser calls that a good file. Their fields are looked at too, for
			// each separator on its own: the others may be part of an ID or a title.
			if (flat && text.includes('\n')) for (const separator of [/[\r\n,;\t|"]+/, ...[',', ';', '\\t', '\\|'].map((one) => new RegExp(`"*(?:[\\r\\n]+|${one})"*`))]) {
				for (const field of text.split(separator)) if (field) this.look(field, false);
			}
		}
	}

	private lookFor(text: string): void {
		if (text.trim() === '') return;
		const bare = stripCuriePrefix(text.trim());
		if (!this.keys.has(looseKey(text)) && !this.keys.has(looseKey(bare))) return;
		const forms = [text, ...this.cells.map(({ template }) => rendered(template, text))];
		for (const raw of new Set(forms.flatMap((form) => [form, form.trim()]))) {
			for (const name of [raw, bare, injectiveDeclaredIdLocalPart(raw), injectiveCurieLocalPart(raw), pathIdentityLocalPart([raw]), this.fileSafe(raw), this.fileSafe(bare)]) {
				if (this.wanted.has(name)) this.found.add(name);
			}
		}
	}
}

function digestOf(owned: IdentityIndex, curie: string): string | undefined {
	const file = owned.get(curie);
	const stamp = file ? owned.provenanceAt(file.path) : null;
	return stamp && stamp !== 'unreadable' ? stamp.recipeDigest : undefined;
}

function rendered(template: string, text: string): string {
	try {
		return renderTemplate(template, { v: text });
	} catch {
		return '';
	}
}

/** One sheet can hold several tables, each read from its own header row. */
const sheetKey = (sheet: string, headerRow = 0): string => `sheet ${headerRow} ${sheet}`;

function namingOf(recipe: Recipe, template?: string): Naming {
	const { nest, outline, joins } = recipe.source ?? {};
	const file = template ?? recipe.target.layout.find((entry) => entry.mechanism === 'file')?.template;
	const templates = nest?.map((level) => level.id) ?? (outline ? [outline.id] : file ? [file.replace(/\.md$/i, '')] : []);
	const cells = templates.map((name): CellName | null => {
		const [segment, ...rest] = parseTemplateSegments(name.trim());
		if (segment?.kind !== 'interp' || rest.length > 0) return null;
		// Several joined rows give one name between them.
		if (joins?.[segment.interp.path[0]?.name]?.cardinality === 'many') return null;
		const { filters } = segment.interp;
		// So do the items of one list.
		if (filters.some((filter) => filter.name === 'join')) return null;
		return {
			template: `{${['v', ...filters.map((filter) => filter.raw)].join('|')}}`,
			cuts: filters.some((filter) => filter.arg !== undefined || !TIDY.has(filter.name)),
		};
	});
	const from = [...Object.values(joins ?? {}).map((join) => join.from), ...(nest ?? []).map((level) => level.children)];
	return {
		cell: cells.every((cell): cell is CellName => cell !== null) ? cells : null,
		byPlace: (nest ?? []).some((level) => level.identity === 'path'),
		reads: from.flatMap((source) => source && typeof source === 'object' ? ['sheet' in source && source.sheet ? sheetKey(source.sheet, source.header_row) : 'document'] : []),
	};
}
