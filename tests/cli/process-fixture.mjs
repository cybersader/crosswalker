/** Extra Bun preload only for child-process failure tests. No test switches in cw. */
import { mock } from 'bun:test';
import { resolve } from 'node:path';
import fs from 'node:fs';

const mode = process.env.CW_TEST_PROCESS;
if (mode === 'pending' || mode === 'reject') {
	mock.module(resolve('cli/crosswalker.ts'), () => ({
		runCli: () => mode === 'pending' ? new Promise(() => {}) : Promise.reject(new Error('fixture rejected')),
	}));
}
if (mode === 'progress') {
	mock.module(resolve('cli/crosswalker.ts'), () => ({
		async runCli() {
			await new Promise(done => setTimeout(done, 50).unref());
			for (let i = 0; i < 80; i++) {
				await new Promise(done => setTimeout(done, 5));
				await new Promise(done => setTimeout(done, 0));
				await Promise.all(Array.from({ length: 128 }, () => crypto.subtle.digest('SHA-1', new Uint8Array(64))));
			}
			console.log('Finished 80 batches');
			return 0;
		},
	}));
}
if (mode === 'stalled-digest') crypto.subtle.digest = () => new Promise(() => {});
if (mode === 'interrupted-write') {
	const write = fs.writeFileSync;
	mock.module('node:fs', () => ({ ...fs,
		writeFileSync(path) {
			write(path, 'partial');
			throw new Error(`Interrupted write to ${path}`);
		},
	}));
}
if (mode === 'missing' || mode === 'empty' || mode === 'graph') {
	const { writeFileSync, renameSync, unlinkSync } = fs;
	mock.module('node:fs', () => ({ ...fs,
		writeFileSync(path, content, ...args) {
			if (mode === 'graph' && String(path).endsWith('graph.json')) return;
			if (mode === 'empty' && String(content).includes('"typed_table"')) return writeFileSync(path, '');
			return writeFileSync(path, content, ...args);
		},
		renameSync(from, to) {
			if (mode === 'missing' && to.endsWith('.mapping-set.json')) return unlinkSync(from);
			return renameSync(from, to);
		},
	}));
}
const schedule = globalThis.setTimeout;
if (mode === 'progress') {
	globalThis.setTimeout = (fn, ms, ...args) => schedule(fn, ms === 30_000 ? 200 : ms, ...args);
} else if (mode === 'pending' || mode === 'stalled-digest') {
	// Don't spend the full recovery period waiting for a deliberately lost promise.
	globalThis.setTimeout = (fn, ms, ...args) => schedule(fn, Math.min(ms, 50), ...args);
} else if (mode === 'unref') {
	// Make the event loop drain deterministic even on runtimes without the Web Crypto bug.
	globalThis.setTimeout = (fn, ms, ...args) => ms === 0
		? schedule(fn, 5, ...args).unref()
		: schedule(fn, ms, ...args);
}
