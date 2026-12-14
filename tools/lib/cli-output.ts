/** File postcondition shared by cw exports, packages, vault writes and stack outputs. */
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { dirname, join } from 'node:path';

export function verifyCliOutput(path: string, content: string | Uint8Array, stat = fs.statSync(path, { throwIfNoEntry: false })): void {
	if (!stat?.isFile() || stat.size !== Buffer.byteLength(content)) {
		throw new Error(`Output file ${path} is missing or incomplete. Check the destination and available disk space`);
	}
}

export function writeCliOutput(path: string, content: string | Uint8Array, observe?: (bytes: Uint8Array) => void): void {
	fs.mkdirSync(dirname(path), { recursive: true });
	// Preserve an existing output symlink rather than replacing the link itself.
	const target = fs.lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ? fs.realpathSync(path) : path;
	const previous = fs.statSync(target, { throwIfNoEntry: false });
	if (previous) {
		if (!previous.isFile()) throw new Error(`Output path ${path} is not a file. Choose a different destination`);
		fs.accessSync(target, fs.constants.W_OK);
	}
	const temporary = join(dirname(target), `.cw-${randomUUID()}.tmp`);
	let staged = false;
	try {
		const fd = fs.openSync(temporary, 'wx', previous?.mode);
		staged = true;
		try {
			fs.writeFileSync(fd, content);
			verifyCliOutput(path, content, fs.fstatSync(fd));
		} finally {
			fs.closeSync(fd);
		}
		fs.renameSync(temporary, target);
		staged = false;
		// A short write is still a retained output. Observe it before the size check.
		observe?.(fs.readFileSync(target));
		verifyCliOutput(path, content);
	} catch (error) {
		const cause = error instanceof Error ? error.message : String(error);
		throw new Error(`Could not write ${path}: ${cause}`);
	} finally {
		if (staged) fs.rmSync(temporary, { force: true });
	}
}
