/**
 * exported-set-record.ts — the release record an export carries, shared by the
 * crosswalk mapping file exporter and the typed mapping table exporter
 * (v0.1.7 Track 3, slices 1 and 2).
 *
 * Two questions, one answer for both exporters:
 *
 *   1. Which release record do the exported rows belong to? The record of the
 *      one import set every exported row is stamped with, or none.
 *   2. Does the export hold the whole release? The membership fingerprint is
 *      recomputed over the rows actually exported and compared with the
 *      record's (S6). A subfolder export, or rows a format cannot carry, give a
 *      partial export: the record is still written (its identity is right) but
 *      the result says `recorded-partial` and the notice says how many of the
 *      recorded mappings went out. Nothing is refused: partial exports are
 *      legitimate.
 */

import { ExportSnapshot } from './export-snapshot';
import type { App } from 'obsidian';
import { normalizeMappingSetId, readStoredPredicateModifier } from '../utils/mapping-provenance';
import type { MappingOmissions } from './mapping-skip-reasons';
import type { CrosswalkEdgeRow } from './vault-reader';
import { discoverImportSet } from '../generation/import-set';
import {
	membershipClaim,
	readMappingSet,
	type MappingSetAssertionFacts,
	type MappingSetRecord,
} from '../mappings/mapping-set';
import { sha256TextBatches } from '../generation/hash';
import { finish } from '../utils/cooperative';
import { plural } from '../utils/plural';

/** The stored modifier is canonical in either format. Never treat a malformed denial as positive. */
export function edgeModifier(edge: CrosswalkEdgeRow, omissions: MappingOmissions): '' | 'NOT' | null {
	try {
		return Object.prototype.hasOwnProperty.call(edge.frontmatter, 'predicate_modifier')
			? readStoredPredicateModifier(edge.frontmatter)
			: edge.predicate_modifier ?? '';
	} catch (error) {
		omissions.skip(edge, error instanceof Error ? error.message : 'invalid explicit predicate_modifier');
		return null;
	}
}

/** Row attribution is independent of the local import set and of the release defaults. */
export function edgeAttribution(edge: CrosswalkEdgeRow): { provider: string; setId: string } {
	const provider = edge.mapping_provider ?? edge.frontmatter.mapping_provider;
	return {
		provider: typeof provider === 'string' ? provider.trim() : '',
		setId: normalizeMappingSetId(edge.mapping_set_id ?? edge.frontmatter.mapping_set_id),
	};
}

/** Neither exchange format has a row mapping_set_id. Only check rows actually exported. */
export function rowSetIdConflict(ids: Set<string>, declared?: string): string | undefined {
	if (ids.size > 1 || (ids.size && declared !== undefined && !ids.has(declared.trim()))) {
		return 'The rows have conflicting mapping set IDs or disagree with the release record. Check the IDs and export each set separately.';
	}
}

/** Where an export's release metadata came from (M5, S6). */
export type ReleaseRecordState = 'recorded' | 'recorded-partial' | 'derived';

/**
 * The import set that owns this note, read from its `_crosswalker` provenance stamp.
 * Undefined for notes written before import sets shipped.
 */
export function readImportSetId(fm: Record<string, unknown>): string | undefined {
	const provenance = fm._crosswalker as { import_set?: { id?: unknown } } | undefined;
	const id = provenance?.import_set?.id;
	return typeof id === 'string' && id !== '' ? id : undefined;
}

/**
 * The release record of the one import set every exported row belongs to, or
 * undefined: rows from no set, from several sets, or from a set imported
 * before records existed. Throws the reader's actionable error when the set's
 * record is malformed.
 */
export async function recordOfExportedSet(app: App, edges: CrosswalkEdgeRow[], snapshot?: ExportSnapshot): Promise<MappingSetRecord | undefined> {
	const ids = new Set(edges.map((edge) => readImportSetId(edge.frontmatter) ?? ''));
	if (ids.size !== 1) return undefined;
	const [id] = [...ids];
	if (!id) return undefined;
	const source = snapshot ?? new ExportSnapshot(app);
	const set = await discoverImportSet(app, id, source);
	return set ? readMappingSet(app, set, source) : undefined;
}

/**
 * The membership facts of one exported edge, as the importer digested them:
 * the STRM predicate as stored, and the explicit negation flag.
 */
export function edgeMembershipFacts(edge: CrosswalkEdgeRow, predicateModifier: '' | 'NOT'): MappingSetAssertionFacts {
	return {
		subject_id: edge.subject_id,
		predicate_id: edge.predicate_id,
		object_id: edge.object_id,
		predicate_modifier: predicateModifier,
	};
}

/**
 * `recorded` when the exported rows are exactly the record's membership,
 * `recorded-partial` when they are not, `derived` without a record (S6).
 */
export function releaseRecordState(
	record: MappingSetRecord | undefined,
	exported: Iterable<MappingSetAssertionFacts>,
): ReleaseRecordState {
	return finish(releaseRecordBatches(record, exported));
}

export function* releaseRecordBatches(
	record: MappingSetRecord | undefined,
	exported: Iterable<MappingSetAssertionFacts>,
): Generator<void, ReleaseRecordState> {
	if (!record) return 'derived';
	const claims: string[] = [];
	for (const row of exported) {
		claims.push(membershipClaim(row));
		if (claims.length % 256 === 0) yield;
	}
	const digest = yield* sha256TextBatches(claims.sort().join('\n'));
	return `sha256-${digest}` === record.membership_digest ? 'recorded' : 'recorded-partial';
}

/**
 * An edge's confidence, whichever field stored it: the typed `match_confidence`
 * (what every importer writes now), else `sssom_confidence` (text, from mapping
 * notes written before the importer emitted the number), else `confidence`. Shared by
 * both exporters, so a typed mapping table carries the strength a crosswalk
 * mapping file export carries.
 */
export function edgeConfidence(edge: CrosswalkEdgeRow): number | undefined {
	if (typeof edge.match_confidence === 'number' && Number.isFinite(edge.match_confidence)) {
		return edge.match_confidence;
	}
	const raw = edge.frontmatter.sssom_confidence ?? edge.frontmatter.confidence;
	if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
	if (typeof raw === 'string' && raw.trim() !== '') {
		const n = Number(raw.trim());
		if (Number.isFinite(n)) return n;
	}
	return undefined;
}

/** The partial-export line (S6). Plain words only. */
export function partialExportLine(exported: number, recorded: number): string {
	return `Exported ${exported.toLocaleString()} of ${plural(recorded, 'recorded mapping')}. The release record describes the whole set.`;
}
