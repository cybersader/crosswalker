/**
 * CSV Parser with Streaming Support
 *
 * PapaParse can deliver one row at a time. Both modes retain the source bytes
 * and parsed rows so identity planning and generation read the same source.
 */

import * as Papa from 'papaparse';
import { likelyHeader, PEEK_ROWS } from './table-peek';
import { computeSourceByteDigest } from '../../generation/hash';
import { ParsedData, ColumnInfo } from '../../types/config';
import { assertNoReservedSourceColumn } from '../../source/joins';

export interface CSVParserOptions {
	delimiter?: string;       // Auto-detect if not specified
	headerRow?: number;       // Row number containing headers (1-based, default 1)
	encoding?: string;        // File encoding
	skipEmptyRows?: boolean;  // Skip rows that are entirely empty
	streaming?: boolean;      // Use streaming mode for large files
	chunkSize?: number;       // Rows per chunk in streaming mode
	onProgress?: (progress: ParseProgress) => void;  // Progress callback
}

export interface ParseProgress {
	rowsProcessed: number;
	bytesProcessed: number;
	estimatedTotal?: number;
	percentComplete?: number;
}

const DEFAULT_OPTIONS: CSVParserOptions = {
	headerRow: 1,
	encoding: 'utf-8',
	skipEmptyRows: true,
	streaming: false,
	chunkSize: 1000
};

/** Count CSV records, including blank banner rows but not quoted newlines.
 * Skip the preamble before delimiter detection for the actual table. */
function csvTable(text: string, options: CSVParserOptions) {
	const skip = Math.max(0, (options.headerRow ?? 1) - 1);
	let cursor = 0;
	let records = 0;
	const rows: string[][] = [];
	// PapaParse strips the byte order mark before computing its cursor.
	if (text.startsWith('\uFEFF')) text = text.slice(1);
	Papa.parse<string[]>(text, {
		delimiter: options.delimiter || '', preview: Math.max(PEEK_ROWS, skip),
		step: result => {
			if (records++ < skip) cursor = result.meta.cursor;
			if (rows.length < PEEK_ROWS) rows.push(result.data);
		},
	});
	const skippedBlank = options.skipEmptyRows && rows[skip]?.length === 1 && rows[skip][0] === '';
	const hint = skippedBlank ? undefined : likelyHeader(rows, skip);
	return { content: text.slice(cursor), ...(hint ? { headerSuggestion: hint } : {}) };
}

/**
 * Parse CSV content into structured data
 *
 * For large files, use streaming: true to avoid memory issues.
 * The step callback will be called for each row.
 */
export async function parseCSV(
	content: string,
	options: CSVParserOptions = {}
): Promise<ParsedData> {
	const opts = { ...DEFAULT_OPTIONS, ...options };

	const table = csvTable(content, opts);
	return new Promise((resolve, reject) => {
		const rows: Record<string, unknown>[] = [];
		let headers: string[] = [];
		const unreadable: string[] = [];
		let rowCount = 0;

		// PapaParse config - use type assertion due to complex overload types
		const config = {
			delimiter: opts.delimiter || '', // Auto-detect if empty
			header: true,
			skipEmptyLines: opts.skipEmptyRows,
			dynamicTyping: false, // Keep as strings, we handle type conversion
			transformHeader: (header: string) => header.trim(),

			step: opts.streaming ? (results: { data: unknown; errors?: { type?: string; message: string }[]; meta: { cursor?: number } }) => {
				unreadable.push(...swallowedRows(results.errors));
				rowCount++;
				if (results.data) {
					rows.push(results.data as Record<string, unknown>);
				}

				// Report progress
				if (opts.onProgress && rowCount % (opts.chunkSize || 1000) === 0) {
					opts.onProgress({
						rowsProcessed: rowCount,
						bytesProcessed: 0, // Not available in string mode
					});
				}
			} : undefined,

			complete: (results: { data: unknown[]; errors?: { type?: string; message: string }[]; meta: { fields?: string[] } }) => {
				unreadable.push(...swallowedRows(results.errors));
				// In non-streaming mode, results.data contains all rows
				if (!opts.streaming && results.data) {
					rows.push(...(results.data as Record<string, unknown>[]));
				}

				// Extract headers from first row's keys
				if (rows.length > 0) {
					headers = Object.keys(rows[0]);
				} else if (results.meta?.fields) {
					headers = results.meta.fields;
				}

				assertNoReservedSourceColumn(headers);
				resolve({
					columns: headers,
					...(table.headerSuggestion ? { headerSuggestion: table.headerSuggestion } : {}),
					rows: rows,
					rowCount: rows.length,
					...(unreadable.length > 0 ? { unreadable } : {}),
					// A CSV file IS one collection: there is no second thing for
					// `source.joins` to name. Declared, not omitted, so the source
					// stage refuses a join with the format reason rather than a
					// vague "no container" (Ch 46 source contract 4.2).
					container: { kind: 'flat' },
				});
			},

			error: (error: { message: string }) => {
				reject(new Error(`CSV parsing error: ${error.message}`));
			}
		};

		Papa.parse(table.content, config as Papa.ParseConfig);
	});
}

/**
 * Parse a CSV file from one captured byte snapshot.
 *
 * `streaming: true` keeps PapaParse's row delivery step-driven, but the full
 * source snapshot is retained so parsing and provenance hash the same bytes.
 */
export async function parseCSVFile(
	file: File,
	options: CSVParserOptions = {}
): Promise<ParsedData> {
	const opts = { ...DEFAULT_OPTIONS, ...options };
	// Capture once so provenance hashes the exact bytes that are decoded and
	// parsed. The step-driven branch still bounds PapaParse's result handling,
	// but intentionally shares this one complete source snapshot.
	const sourceBytes = new Uint8Array(await file.arrayBuffer());
	const sourceByteDigest = computeSourceByteDigest(sourceBytes);
	const content = new TextDecoder(opts.encoding).decode(sourceBytes);

	const table = csvTable(content, opts);
	return new Promise((resolve, reject) => {
		const rows: Record<string, unknown>[] = [];
		let headers: string[] = [];
		const unreadable: string[] = [];
		let rowCount = 0;
		const fileSize = sourceBytes.byteLength;

		// PapaParse config - use type assertion due to complex overload types
		// Note: Can't use worker: true with transformHeader (functions can't be cloned to workers)
		// So we trim headers manually after parsing instead
		const config = {
			delimiter: opts.delimiter || '',
			header: true,
			skipEmptyLines: opts.skipEmptyRows,
			dynamicTyping: false,

			step: opts.streaming ? (results: { data: unknown; errors?: { type?: string; message: string }[]; meta: { cursor?: number } }) => {
				unreadable.push(...swallowedRows(results.errors));
				rowCount++;
				if (results.data) {
					rows.push(results.data as Record<string, unknown>);
				}

				// Report progress periodically
				if (opts.onProgress && rowCount % (opts.chunkSize || 1000) === 0) {
					const bytesProcessed = results.meta?.cursor || 0;
					opts.onProgress({
						rowsProcessed: rowCount,
						bytesProcessed: bytesProcessed,
						estimatedTotal: fileSize,
						percentComplete: fileSize > 0 ? Math.round((bytesProcessed / fileSize) * 100) : undefined
					});
				}
			} : undefined,

			complete: (results: { data: unknown[]; errors?: { type?: string; message: string }[]; meta: { fields?: string[] } }) => {
				unreadable.push(...swallowedRows(results.errors));
				if (!opts.streaming && results.data) {
					rows.push(...(results.data as Record<string, unknown>[]));
					rowCount = rows.length;
				}

				if (rows.length > 0) {
					// Get headers and trim whitespace
					headers = Object.keys(rows[0]).map(h => h.trim());

					// Rename keys in all rows to trimmed versions
					const trimmedRows = rows.map(row => {
						const newRow: Record<string, unknown> = {};
						for (const [key, value] of Object.entries(row as Record<string, unknown>)) {
							newRow[key.trim()] = value;
						}
						return newRow;
					});
					rows.length = 0;
					rows.push(...trimmedRows);
				} else if (results.meta?.fields) {
					headers = results.meta.fields.map(h => h.trim());
				}

				// Final progress update
				if (opts.onProgress) {
					opts.onProgress({
						rowsProcessed: rowCount,
						bytesProcessed: fileSize,
						estimatedTotal: fileSize,
						percentComplete: 100
					});
				}

				assertNoReservedSourceColumn(headers);
				resolve({
					columns: headers,
					...(table.headerSuggestion ? { headerSuggestion: table.headerSuggestion } : {}),
					rows: rows,
					rowCount: rows.length,
					...(unreadable.length > 0 ? { unreadable } : {}),
					sourceByteDigest,
					// A CSV file IS one collection: there is no second thing for
					// `source.joins` to name. Declared, not omitted, so the source
					// stage refuses a join with the format reason rather than a
					// vague "no container" (Ch 46 source contract 4.2).
					container: { kind: 'flat' },
				});
			},

			error: (error: { message: string }) => {
				reject(new Error(`CSV parsing error: ${error.message}`));
			}
		};

		// Parse the decoded form of the same captured bytes that were hashed.
		(Papa.parse as (input: string, config: object) => void)(table.content, config);
	});
}

/**
 * A quote that is never closed takes every following row into one cell, and
 * PapaParse still hands the rest over as a good parse. Other parse errors keep
 * their row.
 */
function swallowedRows(errors: readonly { type?: string; message: string }[] | undefined): string[] {
	return (errors ?? []).filter((error) => error.type === 'Quotes').map((error) => error.message);
}

/** Non-empty values `analyzeColumns` keeps per column. Detection depends on it. */
export const COLUMN_SAMPLE_VALUES = 5;

/**
 * Analyze columns to detect types and gather info.
 * Only meaningful for eager-array ParsedData. Streaming sources need a
 * separate sample-collect step before column analysis.
 */
export function analyzeColumns(data: ParsedData): ColumnInfo[] {
	if (!Array.isArray(data.rows)) {
		// Streaming source — return shape-only column info; type detection
		// requires materializing rows which defeats streaming.
		return data.columns.map(colName => ({
			name: colName,
			sampleValues: [],
			detectedType: 'string' as const,
			hasEmptyValues: false,
			uniqueCount: 0,
		}));
	}
	const eagerRows = data.rows;
	return data.columns.map(colName => {
		const values = eagerRows.map((row: Record<string, any>) => row[colName]);
		const nonEmptyValues = values.filter((v: any) => v !== '' && v !== null && v !== undefined);

		return {
			name: colName,
			sampleValues: nonEmptyValues.slice(0, COLUMN_SAMPLE_VALUES),
			detectedType: detectColumnType(nonEmptyValues),
			hasEmptyValues: nonEmptyValues.length < values.length,
			uniqueCount: new Set(nonEmptyValues).size
		};
	});
}

/**
 * Detect the most likely type for a column
 */
function detectColumnType(values: any[]): ColumnInfo['detectedType'] {
	if (values.length === 0) return 'string';

	let numberCount = 0;
	let booleanCount = 0;
	let arrayCount = 0;

	for (const value of values) {
		const str = String(value).trim();

		// Check for number
		if (!isNaN(Number(str)) && str !== '') {
			numberCount++;
		}

		// Check for boolean
		if (['true', 'false', 'yes', 'no', '1', '0'].includes(str.toLowerCase())) {
			booleanCount++;
		}

		// Check for array (comma-separated, multiple values)
		if (str.includes(',') && str.split(',').length > 1) {
			arrayCount++;
		}
	}

	const total = values.length;
	const threshold = 0.8; // 80% of values must match

	if (numberCount / total >= threshold) return 'number';
	if (booleanCount / total >= threshold) return 'boolean';
	if (arrayCount / total >= threshold) return 'array';

	return 'string';
}

/**
 * Estimate memory usage for a dataset
 */
export function estimateMemoryUsage(rowCount: number, columnCount: number, avgCellLength: number = 50): number {
	// Rough estimate: each cell is a string with overhead
	const bytesPerCell = avgCellLength * 2 + 50; // UTF-16 + object overhead
	return rowCount * columnCount * bytesPerCell;
}

/**
 * Byte size above which a source is treated as large: the wizard recommends
 * streaming, and the vault source scan skips the header peek with a note
 * instead of reading the file. One number, shared, so the two surfaces agree.
 */
export const STREAMING_THRESHOLD_BYTES = 5 * 1024 * 1024;

/**
 * Check if streaming should be recommended for a file
 */
export function shouldUseStreaming(file: File): boolean {
	return file.size > STREAMING_THRESHOLD_BYTES;
}
