import Papa from 'papaparse';

/** Keep Papa's quoting, empty-input and header rules; only split between records. */
export function* unparseBatches(rows: Record<string, string>[], columns: string[], delimiter: string): Generator<void, string> {
	const parts: string[] = [];
	for (let i = 0; i < rows.length || i === 0; i += 256) {
		if (i) yield;
		parts.push(Papa.unparse(rows.slice(i, i + 256), { columns, delimiter, newline: '\n', header: !i }));
	}
	return parts.join('\n');
}

/** A note name and a table row id need not sort alike. Order emitted mapping cells instead. */
export function sortMappingRows(rows: Record<string, string>[], columns: readonly string[]): void {
	rows.sort((a, b) => {
		for (const c of columns) {
			if (a[c] < b[c]) return -1;
			if (a[c] > b[c]) return 1;
		}
		return 0;
	});
}
