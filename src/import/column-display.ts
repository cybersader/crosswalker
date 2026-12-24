/**
 * What the wizard shows beside each source column in step 2, read from the
 * Import behavior settings by both the classic column table and the workbench
 * column chooser.
 *
 * Display only. Detection, suggested roles, property keys and generated notes
 * read `ColumnInfo` and the source rows directly, so none of these settings can
 * change what an import or a refresh writes.
 */

import type { ColumnInfo, ParsedData } from '../types/config';
import type { CrosswalkerSettings } from '../settings/settings-data';
import { COLUMN_SAMPLE_VALUES } from './parsers/csv-parser';

export interface ColumnDisplay {
	/** Show detected types and unique value counts. */
	statistics: boolean;
	/** Sample values to show per column. Zero hides them. */
	samples: number;
}

const DEFAULT_SAMPLES = 3;
const MAX_SAMPLES = 10;

/** The shipped defaults, for callers that carry no settings. */
export const DEFAULT_COLUMN_DISPLAY: ColumnDisplay = { statistics: true, samples: DEFAULT_SAMPLES };

export function columnDisplay(
	settings: Pick<CrosswalkerSettings, 'showColumnStatistics' | 'showSampleValues' | 'sampleValueCount'>,
): ColumnDisplay {
	const count = Math.round(Number(settings.sampleValueCount));
	return {
		statistics: settings.showColumnStatistics !== false,
		samples: settings.showSampleValues === false
			? 0
			: Number.isFinite(count) ? Math.min(MAX_SAMPLES, Math.max(1, count)) : DEFAULT_SAMPLES,
	};
}

/**
 * The first `count` non-empty values of a column. `ColumnInfo` keeps only a
 * few, and detection depends on how many, so a larger request reads the rows
 * instead of making that list longer.
 */
export function columnSamples(info: ColumnInfo, rows: ParsedData['rows'], count: number): ColumnInfo['sampleValues'] {
	const kept = info.sampleValues;
	// Fewer kept than the cap means the column has no more values to find.
	if (count <= kept.length || kept.length < COLUMN_SAMPLE_VALUES || !Array.isArray(rows)) return kept.slice(0, count);
	const out: ColumnInfo['sampleValues'] = [];
	for (const row of rows as Record<string, unknown>[]) {
		if (out.length >= count) break;
		const value = row[info.name];
		if (value !== '' && value !== null && value !== undefined) out.push(value);
	}
	return out;
}
