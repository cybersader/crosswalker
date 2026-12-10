import { readFileSync } from 'node:fs';
import {
	parseStackFile,
	StackFileError,
	type StackFile,
} from '../../src/import/stack/stack-file-contract';

export * from '../../src/import/stack/stack-file-contract';

export function loadStackFile(file: string): StackFile {
	let contents: string;
	try {
		contents = readFileSync(file, 'utf8');
	} catch {
		throw new StackFileError(`Could not read stack file "${file}". Check the path and file permissions, then try again.`);
	}
	return parseStackFile(contents, file);
}
