/**
 * import-set-block.ts — the pure rules for one `_crosswalker.import_set` block.
 *
 * Split out of `import-set.ts` (slice 2 of the mapping table form, 2026-09-30)
 * because a mapping table's header carries the same block a note carries, and
 * the table codec must stay free of the host runtime. Failure mode prevented:
 * two readers of one fact drifting apart, so a block a note would be refused
 * for is accepted from a table header, or the other way round. Both readers
 * call `validateImportSetBlock`; neither restates a check.
 *
 * No `obsidian` import here, not even a type.
 */

import { readTrackingColumns } from './tracking-columns';

export const IMPORT_SET_ID_PATTERN = /^iset-[a-z0-9]{6}$/;
export const IMPORT_SET_SCHEMES = ['endpoint-v1', 'set-qualified-v1'] as const;
export type ImportSetScheme = typeof IMPORT_SET_SCHEMES[number];

/** Mapping storage form is pinned per import set; legacy sets use notes. */
export const MAPPING_FORMS = ['notes', 'table'] as const;
export type MappingForm = typeof MAPPING_FORMS[number];

/** See `import-set.ts` (AM-27) for why derivation is pinned per set. */
export const IMPORT_SET_DERIVATIONS = ['filename-stem-v1', 'declared-facts-v1', 'declared-column-v1'] as const;
export type ImportSetDerivation = typeof IMPORT_SET_DERIVATIONS[number];

/**
 * `declared-facts-v1`, except that a row's own identifier comes from the one
 * column recorded beside it in `identity_column`. A new derivation VALUE and not
 * only a new field: a version that predates it refuses an unknown derivation by
 * name, but would ignore an unknown field and re-identify every note by title.
 */
export const DECLARED_COLUMN_DERIVATION = 'declared-column-v1' satisfies ImportSetDerivation;

/**
 * Does this rule read what the source states, escaping it injectively? True for
 * every rule but the legacy file name one, which absence also means.
 */
export function readsDeclaredFacts(derivation: string | null | undefined): boolean {
	return derivation === 'declared-facts-v1' || derivation === DECLARED_COLUMN_DERIVATION;
}

/**
 * The `_crosswalker` block as `buildProvenance` stamps it. Everything but the
 * ownership block is open: the stamp grows fields, and a reader that closed the
 * shape would drop what a newer writer recorded.
 */
export type CrosswalkerProvenance = Record<string, unknown> & {
	import_set?: Record<string, unknown>;
};

/** Stored import-set provenance is malformed or disagrees within one set. */
export class ImportSetProvenanceError extends Error {
	constructor(message: string, public readonly paths: string[]) {
		super(message);
		this.name = 'ImportSetProvenanceError';
	}
}

export function isImportSetScheme(value: unknown): value is ImportSetScheme {
	return typeof value === 'string' && (IMPORT_SET_SCHEMES as readonly string[]).includes(value);
}

export function isImportSetDerivation(value: unknown): value is ImportSetDerivation {
	return typeof value === 'string' && (IMPORT_SET_DERIVATIONS as readonly string[]).includes(value);
}

/** A trimmed non-empty string, or null. Blank stamps are no stamp. */
export function readProvenanceString(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

export interface OutlineIdentityPin {
	id: string;
	levels: readonly string[];
}

export interface ImportSetBlockFacts {
	id: string;
	scheme: string | null;
	derivation: string | null;
	mappingForm: MappingForm | null;
	destination: string | null;
	ontology: string | null;
	parentSet: string | null;
	nestIdentity: Record<string, 'global' | 'path'> | null;
	outlineIdentity: OutlineIdentityPin | null;
	/** The source header that names each entry; set exactly when derivation is declared-column-v1. */
	identityColumn: string | null;
	fillDown?: string[];
	fillDownGroups?: string[];
	/** The source headers that only track upkeep, or null. Damage is a fact here, never a refusal. */
	trackingColumns: string[] | null;
	trackingColumnsDamaged: boolean;
}

export interface ValidateImportSetBlockOptions {
	/**
	 * Where `scheme` and `derivation` are checked. `'block'` (default) refuses an
	 * unknown or missing scheme and an unknown derivation right here. `'set'`
	 * leaves both to the caller's set-level agreement check, which can name every
	 * disagreeing note at once; note discovery uses it because one set spans many
	 * notes, while a table header is the whole set and has nothing to agree with.
	 */
	schemeAndDerivation?: 'block' | 'set';
}

/** Refuse a present but non-object block. Absence is the caller's decision. */
export function assertImportSetBlockObject(raw: unknown, where: string): asserts raw is Record<string, unknown> {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		throw new ImportSetProvenanceError(`Invalid _crosswalker.import_set at ${where}: expected an object.`, [where]);
	}
}

/**
 * Validate one `import_set` block and return its facts. Throws
 * `ImportSetProvenanceError` naming `where`. Unlike a cache miss, a present but
 * malformed pin cannot safely default, so nothing here guesses.
 */
export function validateImportSetBlock(
	raw: unknown,
	where: string,
	options: ValidateImportSetBlockOptions = {},
): ImportSetBlockFacts {
	assertImportSetBlockObject(raw, where);
	const id = readProvenanceString(raw.id);
	if (!id || !IMPORT_SET_ID_PATTERN.test(id)) {
		throw new ImportSetProvenanceError(`Invalid import set id at ${where}: expected iset- followed by 6 lowercase letters or digits.`, [where]);
	}
	const scheme = readProvenanceString(raw.scheme);
	const derivation = readProvenanceString(raw.derivation);
	if ((options.schemeAndDerivation ?? 'block') === 'block') {
		if (!isImportSetScheme(scheme)) {
			throw new ImportSetProvenanceError(
				`Invalid import set scheme at ${where}: ${scheme ?? 'missing'}. Update Crosswalker or restore the import set provenance before refreshing.`,
				[where],
			);
		}
		if (derivation !== null && !isImportSetDerivation(derivation)) {
			throw new ImportSetProvenanceError(
				`Invalid identity derivation at ${where}: ${derivation}. Update Crosswalker or restore the import set provenance before refreshing.`,
				[where],
			);
		}
	}
	const rawForm = raw.mapping_form;
	if (rawForm !== undefined && !MAPPING_FORMS.includes(rawForm as MappingForm)) {
		throw new ImportSetProvenanceError(
			`Invalid mapping form at ${where}: ${String(rawForm)}. Update Crosswalker or restore the import set provenance before refreshing.`,
			[where],
		);
	}
	const fill = raw.fill_down;
	const groups = raw.fill_down_groups;
	const valid = (value: unknown): value is string[] => Array.isArray(value)
		&& value.every(column => typeof column === 'string' && column.trim()) && new Set(value).size === value.length;
	if ((fill !== undefined && !valid(fill)) || (groups !== undefined && (!valid(groups) || !groups.length
		|| !valid(fill) || !fill.length || groups.some(column => fill.includes(column))))) {
		throw new ImportSetProvenanceError(`The columns to repeat at ${where} are damaged. Restore the original import details before refreshing.`, [where]);
	}
	const tracking = readTrackingColumns(raw.tracking_columns);
	return {
		id,
		scheme,
		derivation,
		mappingForm: (rawForm as MappingForm | undefined) ?? null,
		destination: readProvenanceString(raw.destination),
		ontology: readProvenanceString(raw.ontology),
		parentSet: readProvenanceString(raw.parent_set),
		nestIdentity: readNestIdentity(raw.nest_identity, where),
		outlineIdentity: readOutlineIdentity(raw.outline_identity, where),
		identityColumn: readIdentityColumn(raw.identity_column, derivation, where),
		...(fill ? { fillDown: [...fill].sort() } : {}),
		...(groups ? { fillDownGroups: [...groups].sort() } : {}),
		trackingColumns: tracking.columns,
		trackingColumnsDamaged: tracking.damaged,
	};
}

/**
 * The column is meaningful only beside the derivation that reads it. Half of the
 * pair is damage: guessing the other half would re-identify every note in the
 * set. An UNKNOWN derivation is left to the caller, whose message names it.
 */
function readIdentityColumn(value: unknown, derivation: string | null, path: string): string | null {
	const expected = derivation === DECLARED_COLUMN_DERIVATION;
	if (value === undefined && !expected) return null;
	if (expected ? typeof value === 'string' && value.trim() !== '' : derivation !== null && !isImportSetDerivation(derivation)) {
		return typeof value === 'string' ? value : null;
	}
	throw new ImportSetProvenanceError(
		`The ID column recorded in ${path} is damaged. Restore that note from a backup, or move it out of this folder, then run the import again.`,
		[path],
	);
}

function readOutlineIdentity(value: unknown, path: string): OutlineIdentityPin | null {
	if (value === undefined) return null;
	const pin = value && typeof value === 'object' && !Array.isArray(value)
		? value as Record<string, unknown> : null;
	if (!pin || typeof pin.id !== 'string' || !pin.id.trim()
		|| !Array.isArray(pin.levels) || pin.levels.length === 0
		|| !pin.levels.every((level: unknown) => typeof level === 'string' && level.trim().length > 0)
		|| new Set(pin.levels).size !== pin.levels.length
		|| Object.keys(pin).some((key) => key !== 'id' && key !== 'levels')) {
		throw new ImportSetProvenanceError(
			`The outline settings recorded in ${path} are damaged. Restore that note from a backup, or move it out of this folder, then run the import again.`, [path],
		);
	}
	return { id: pin.id, levels: [...pin.levels] as string[] };
}

function readNestIdentity(value: unknown, path: string): Record<string, 'global' | 'path'> | null {
	if (value === undefined) return null;
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new ImportSetProvenanceError(
			`Invalid _crosswalker.import_set.nest_identity at ${path}: expected an object of level names to global or path.`,
			[path],
		);
	}
	const out: Record<string, 'global' | 'path'> = {};
	for (const [level, identity] of Object.entries(value as Record<string, unknown>)) {
		if (identity !== 'global' && identity !== 'path') {
			throw new ImportSetProvenanceError(
				`Invalid _crosswalker.import_set.nest_identity at ${path}: level ${level} must be global or path.`,
				[path],
			);
		}
		out[level] = identity;
	}
	return out;
}

/** The Tier 1 `kind` of a mapping set's release record note. */
export const MAPPING_SET_KIND = 'mapping-set';
