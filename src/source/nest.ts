import type { NestedRecordLevel } from '../types/generated/recipe';
import { SourceStageError } from './errors';
import { normalizeKey, type JoinFromDeclaration } from './joins';

export type Row = Record<string, unknown>;

export interface LineageObject {
	level: string;
	path: string[];
	parent: string;
	ancestors: Record<string, Record<string, unknown>>;
	sections?: Row[];
}

export interface NestExpansion {
	rows: Row[];
	/**
	 * Every record that got no row, with the lineage it would have had: a section
	 * of another note, carried values only, filtered out, below a filtered record,
	 * or naming a parent that is not there.
	 */
	leftOut: Row[];
	/** The source holds a record that cannot be named, so `leftOut` is not all of them. */
	unnamed: boolean;
	countsByLevel: Record<string, number>;
	unparented: Record<string, number>;
}

export interface NestSecondaryResolver {
	/** `onLeftOut` hears of each record the collection holds and this does not return; null when it is no record. */
	resolve(from: JoinFromDeclaration, declaration: string, onLeftOut: (row: Row | null) => void): Promise<Row[]>;
}

interface SecondaryGrouping {
	byParent: Map<string, Row[]>;
	keys: Array<string | null>;
	matched: Set<string>;
	/** Records `children.where` dropped, and every record that has not found its parent yet. */
	dropped: Map<string, Row[]>;
	unplaced: Set<Row>;
}

/**
 * How a record is walked. `emit` gives rows. The other two only name records that
 * get none: `left` keeps its place in the hierarchy, `unplaced` has no parent to
 * be placed under. Neither may fail an import that would otherwise succeed.
 */
type WalkMode = 'emit' | 'left' | 'unplaced';

/**
 * Expand nested source records into one row per note-bearing record.
 *
 * Every emitted row is a new object. Its own JSON child collection is removed
 * so a property destination cannot accidentally serialize the entire descendant
 * subtree. The reserved `_cw` object is the only lineage added to the row.
 */
export async function expandNestedRows(
	levelZeroRows: Row[],
	nest: NestedRecordLevel[],
	renderIdTemplate: (template: string, row: Row) => string,
	secondary: NestSecondaryResolver,
): Promise<NestExpansion> {
	const joinedChildren = new Map<number, SecondaryGrouping>();
	let unnamed = false;

	// A joined collection is read exactly once per declared level, then retained as
	// an insertion-ordered grouping for every parent at that level.
	for (let levelIndex = 0; levelIndex < nest.length - 1; levelIndex++) {
		const entry = nest[levelIndex];
		if (!entry || entry.children === undefined || typeof entry.children === 'string') continue;
		const next = nest[levelIndex + 1];
		if (!next || typeof next.parent_key !== 'string' || next.parent_key.trim() === '') {
			throw new SourceStageError(
				`Nest level "${next?.level ?? levelIndex + 1}" is joined from another collection and needs parent_key: the child field that names its parent's id.`,
				{ declaration: `source.nest.${levelIndex + 1}.parent_key` },
			);
		}

		const declaration = `source.nest.${levelIndex}.children`;
		const droppedRows: Row[] = [];
		const secondaryRows = await secondary.resolve(entry.children as JoinFromDeclaration, declaration, (row) => {
			if (row) droppedRows.push(row);
			else unnamed = true;
		});
		const byParent = new Map<string, Row[]>();
		const keys: Array<string | null> = [];
		for (let rowIndex = 0; rowIndex < secondaryRows.length; rowIndex++) {
			const row = secondaryRows[rowIndex];
			const raw = row[next.parent_key];
			if (raw === undefined || raw === null || typeof raw === 'string' && raw.trim() === '') {
				keys.push(null);
				continue;
			}
			const key = normalizeKey(raw, {
				declaration,
				expression: next.parent_key,
				row: rowIndex + 1,
				side: 'secondary',
			});
			keys.push(key);
			const bucket = byParent.get(key);
			if (bucket) bucket.push(row);
			else byParent.set(key, [row]);
		}
		const dropped = new Map<string, Row[]>();
		for (const row of droppedRows) {
			let key: string;
			// A key nobody can read leaves the record without a parent, never the import without rows.
			try { key = normalizeKey(row[next.parent_key], { declaration, expression: next.parent_key, row: 0, side: 'secondary' }); } catch { continue; }
			const bucket = dropped.get(key);
			if (bucket) bucket.push(row);
			else dropped.set(key, [row]);
		}
		joinedChildren.set(levelIndex, { byParent, keys, matched: new Set<string>(), dropped, unplaced: new Set([...secondaryRows, ...droppedRows]) });
	}

	const rows: Row[] = [];
	const leftOut: Row[] = [];
	/** Levels whose inline child list no record had, although records hold other lists of records. */
	const inline = new Map<number, { present: boolean; otherLists: boolean }>();
	const countsByLevel: Record<string, number> = {};
	const unparented: Record<string, number> = {};

	const walk = (
		record: Row,
		levelIndex: number,
		ancestorPath: string[],
		ancestorValues: Record<string, Record<string, unknown>>,
		nearestOutput?: Row,
		mode: WalkMode = 'emit',
	): void => {
		const entry = nest[levelIndex];
		if (!entry) {
			// The level above lists records and no level reads them.
			unnamed = true;
			return;
		}

		let id: string;
		try {
			id = String(renderIdTemplate(entry.id, record)).trim();
		} catch {
			id = '';
		}
		if (mode !== 'emit' && (!id || '_cw' in record || (mode === 'unplaced' && entry.identity === 'path'))) {
			unnamed = true;
			return;
		}
		if (!id) {
			throw new SourceStageError(
				`Nest level "${entry.level}" has a record with an empty id at path ${formatPath(ancestorPath)}. Every record needs an id; check the id template.`,
				{ declaration: `source.nest.${levelIndex}.id` },
			);
		}

		if (mode === 'emit') countsByLevel[entry.level] = (countsByLevel[entry.level] ?? 0) + 1;
		const path = [...ancestorPath, id];
		const carried = carryRecord(entry, record, id);
		const ancestors = cloneAncestors(ancestorValues);
		ancestors[entry.level] = carried;
		const lineage: LineageObject = {
			level: entry.level,
			path,
			parent: path[path.length - 2] ?? '',
			ancestors,
		};

		if ('_cw' in record) {
			throw new SourceStageError(
				'Column "_cw" is reserved for nested-record lineage. Rename it in the source and import again.',
				{ declaration: `source.nest.${levelIndex}.children` },
			);
		}
		const emitted: Row = { ...record, _cw: lineage };
		if (typeof entry.children === 'string') delete emitted[entry.children];
		let childOutput = nearestOutput;
		if (mode !== 'emit') {
			leftOut.push(emitted);
		} else if (entry.leaf === 'section') {
			leftOut.push(emitted);
			if (nearestOutput) attachSection(nearestOutput, emitted);
			childOutput = emitted;
		} else if (entry.leaf === 'none') {
			leftOut.push(emitted);
		} else {
			rows.push(emitted);
			childOutput = emitted;
		}

		let children: Row[] = [];
		if (typeof entry.children === 'string') {
			const value = record[entry.children];
			const seen = inline.get(levelIndex) ?? { present: false, otherLists: false };
			inline.set(levelIndex, seen);
			seen.present ||= entry.children in record;
			seen.otherLists ||= Object.values(record).some((other) => Array.isArray(other) && other.some(isRecord));
			if (value === undefined || value === null || Array.isArray(value) && value.length === 0) return;
			if (!Array.isArray(value)) {
				if (mode === 'emit' && typeof value === 'object') {
					throw new SourceStageError(
						`Nest level "${entry.level}" expects "${entry.children}" to be a list of records; found an object at path ${formatPath(path)}.`,
						{ declaration: `source.nest.${levelIndex}.children` },
					);
				}
				if (typeof value !== 'string' || value.trim() !== '') unnamed = true;
				return;
			}
			children = value.filter(isRecord);
			// A value in place of a record, such as a bare ID, is still something the source lists.
			if (value.some((child) => child !== null && !isRecord(child))) unnamed = true;
		} else if (entry.children && typeof entry.children === 'object') {
			const grouping = joinedChildren.get(levelIndex);
			if (!grouping) {
				unnamed = true;
				return;
			}
			const parentKey = normalizeKey(id, {
				declaration: `source.nest.${levelIndex}.children`,
				expression: entry.id,
				row: countsByLevel[entry.level],
				side: 'primary',
			});
			children = grouping.byParent.get(parentKey) ?? [];
			if (mode === 'emit' && children.length > 0) grouping.matched.add(parentKey);
			const filtered = grouping.dropped.get(parentKey) ?? [];
			for (const child of [...children, ...filtered]) grouping.unplaced.delete(child);
			for (const child of filtered) walk(child, levelIndex + 1, path, ancestors, undefined, mode === 'emit' ? 'left' : mode);
		} else {
			return;
		}

		for (const child of children) walk(child, levelIndex + 1, path, ancestors, childOutput, mode);
	};

	for (const row of levelZeroRows) walk(row, 0, [], {});

	for (const [levelIndex, grouping] of joinedChildren) {
		const childLevel = nest[levelIndex + 1]?.level ?? String(levelIndex + 1);
		const count = grouping.keys.reduce(
			(total, key) => total + (key === null || !grouping.matched.has(key) ? 1 : 0),
			0,
		);
		if (count > 0) unparented[childLevel] = count;
	}

	// Shallowest level first: naming a record also places its own children.
	for (const [levelIndex, grouping] of joinedChildren) {
		for (const row of [...grouping.unplaced]) walk(row, levelIndex + 1, [], {}, undefined, 'unplaced');
	}
	// No record has the list this recipe reads, and records do hold other lists:
	// that is what a renamed field looks like, so nothing says its records are gone.
	for (const { present, otherLists } of inline.values()) if (!present && otherLists) unnamed = true;

	return { rows, leftOut, unnamed, countsByLevel, unparented };
}

function isRecord(value: unknown): value is Row {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function attachSection(host: Row, section: Row): void {
	const lineage = host._cw as LineageObject;
	(lineage.sections ??= []).push(section);
}

function carryRecord(entry: NestedRecordLevel, record: Row, renderedId: string): Record<string, unknown> {
	const carried: Record<string, unknown> = {};
	const idField = singleFieldTemplate(entry.id);
	carried[idField ?? 'id'] = renderedId;
	for (const field of entry.carry ?? []) {
		carried[field] = readPath(record, field);
	}
	return carried;
}

function singleFieldTemplate(template: string): string | null {
	const match = /^\{([^{}|]+)\}$/.exec(template.trim());
	return match ? match[1].trim() : null;
}

function readPath(record: Row, path: string): unknown {
	let value: unknown = record;
	for (const segment of path.split('.')) {
		if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
		value = (value as Row)[segment];
	}
	return value;
}

function cloneAncestors(
	ancestors: Record<string, Record<string, unknown>>,
): Record<string, Record<string, unknown>> {
	return Object.fromEntries(Object.entries(ancestors).map(([level, values]) => [level, { ...values }]));
}

function formatPath(path: readonly string[]): string {
	return path.length > 0 ? path.join('/') : '(root)';
}
