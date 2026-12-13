/** File postcondition shared by cw exports, packages, vault writes and stack outputs. */
import * as fs from 'node:fs';
import { dirname } from 'node:path';

export function verifyCliOutput(path: string, content: string | Uint8Array, stat = fs.statSync(path, { throwIfNoEntry: false })): void {
	if (!stat?.isFile() || stat.size === 0 || stat.size !== Buffer.byteLength(content)) {
		throw new Error(`Output file ${path} is missing, empty or incomplete. Check the destination and available disk space`);
	}
}

export function writeCliOutput(path: string, content: string | Uint8Array): void {
	fs.mkdirSync(dirname(path), { recursive: true });
	fs.writeFileSync(path, content);
	verifyCliOutput(path, content);
}
