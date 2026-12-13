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
if (mode === 'missing' || mode === 'empty' || mode === 'graph') {
	const write = fs.writeFileSync;
	mock.module('node:fs', () => ({ ...fs,
		writeFileSync(path, ...args) {
			if (!path.endsWith(mode === 'graph' ? 'graph.json' : '.mapping-set.json')) return write(path, ...args);
			if (mode === 'empty') write(path, '');
		},
	}));
}
const schedule = globalThis.setTimeout;
if (mode === 'pending') {
	// Don't spend the full recovery period waiting for a deliberately lost promise.
	globalThis.setTimeout = (fn, ms, ...args) => schedule(fn, Math.min(ms, 50), ...args);
} else if (mode === 'unref') {
	// Make the event loop drain deterministic even on runtimes without the Web Crypto bug.
	globalThis.setTimeout = (fn, ms, ...args) => ms === 0
		? schedule(fn, 5, ...args).unref()
		: schedule(fn, ms, ...args);
}
