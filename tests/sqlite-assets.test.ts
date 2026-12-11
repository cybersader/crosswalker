import { gzipSync } from 'node:zlib';

describe('embedded sqlite asset seam', () => {
	let originalAtob: typeof atob;
	let originalBuffer: unknown;

	beforeEach(() => {
		jest.resetModules();
		originalAtob = globalThis.atob;
		originalBuffer = (globalThis as unknown as Record<string, unknown>).Buffer;
	});

	afterEach(() => {
		jest.dontMock('virtual:sqlite3-wasm-base64');
		globalThis.atob = originalAtob;
		(globalThis as unknown as Record<string, unknown>).Buffer = originalBuffer;
	});

	it('does not decode WASM during module evaluation', () => {
		const decode = jest.fn(originalAtob);
		globalThis.atob = decode;

		require('../src/tier2/sqlite-assets');

		expect(decode).not.toHaveBeenCalled();
	});

	it('decodes the complete raw WASM fixture lazily with browser APIs', () => {
		const decode = jest.fn(originalAtob);
		globalThis.atob = decode;
		(globalThis as unknown as Record<string, unknown>).Buffer = undefined;
		const { getSqlite3WasmBytes } = require('../src/tier2/sqlite-assets') as typeof import('../src/tier2/sqlite-assets');

		const first = getSqlite3WasmBytes();
		const second = getSqlite3WasmBytes();

		expect(Array.from(first)).toEqual([0, 97, 115, 109, 1, 0, 0, 0]);
		expect(Array.from(second)).toEqual(Array.from(first));
		expect(second).not.toBe(first);
		expect(decode).toHaveBeenCalledTimes(2);
	});

	it('decodes and gunzips a build-compressed WASM payload lazily without Node Buffer', () => {
		const rawWasm = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x04, 0x01, 0x60]);
		const gzippedPayload = gzipSync(rawWasm, { level: 9 }).toString('base64');
		jest.doMock('virtual:sqlite3-wasm-base64', () => ({
			__esModule: true,
			default: {
				cwSqliteAsset: 'wasm-base64',
				payload: gzippedPayload,
			},
		}));

		const decode = jest.fn(originalAtob);
		globalThis.atob = decode;
		(globalThis as unknown as Record<string, unknown>).Buffer = undefined;
		const { getSqlite3WasmBytes } = require('../src/tier2/sqlite-assets') as typeof import('../src/tier2/sqlite-assets');
		expect(decode).not.toHaveBeenCalled();

		const first = getSqlite3WasmBytes();
		const second = getSqlite3WasmBytes();

		expect(Array.from(first)).toEqual(Array.from(rawWasm));
		expect(Array.from(second)).toEqual(Array.from(rawWasm));
		expect(second).not.toBe(first);
		expect(second.buffer).not.toBe(first.buffer);
		expect(first.byteOffset).toBe(0);
		expect(first.byteLength).toBe(first.buffer.byteLength);
		expect(decode).toHaveBeenCalledTimes(2);
	});

	it('throws a clear error when a gzipped WASM payload is corrupted', () => {
		const corruptedGzip = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xff, 0xde, 0xad]).toString('base64');
		jest.doMock('virtual:sqlite3-wasm-base64', () => ({
			__esModule: true,
			default: {
				cwSqliteAsset: 'wasm-base64',
				payload: corruptedGzip,
			},
		}));

		const { getSqlite3WasmBytes } = require('../src/tier2/sqlite-assets') as typeof import('../src/tier2/sqlite-assets');

		expect(() => getSqlite3WasmBytes()).toThrow(/could not be decompressed/);
	});

	it('throws a clear error when a gzipped payload does not decompress to WASM magic', () => {
		const nonWasmGzip = gzipSync(Buffer.from('not-a-wasm-module', 'utf8')).toString('base64');
		jest.doMock('virtual:sqlite3-wasm-base64', () => ({
			__esModule: true,
			default: {
				cwSqliteAsset: 'wasm-base64',
				payload: nonWasmGzip,
			},
		}));

		const { getSqlite3WasmBytes } = require('../src/tier2/sqlite-assets') as typeof import('../src/tier2/sqlite-assets');

		expect(() => getSqlite3WasmBytes()).toThrow(/valid WebAssembly binary/);
	});

	it('throws a clear error when the decoded payload has neither gzip nor WASM magic', () => {
		const bogusPayload = Buffer.from('hello-world', 'utf8').toString('base64');
		jest.doMock('virtual:sqlite3-wasm-base64', () => ({
			__esModule: true,
			default: {
				cwSqliteAsset: 'wasm-base64',
				payload: bogusPayload,
			},
		}));

		const { getSqlite3WasmBytes } = require('../src/tier2/sqlite-assets') as typeof import('../src/tier2/sqlite-assets');

		expect(() => getSqlite3WasmBytes()).toThrow(/unrecognized header/);
	});

	it('returns the distinct embedded module text without decoding WASM', () => {
		const decode = jest.fn(originalAtob);
		globalThis.atob = decode;
		const { getSqlite3MjsText } = require('../src/tier2/sqlite-assets') as typeof import('../src/tier2/sqlite-assets');

		expect(getSqlite3MjsText()).toBe('export default async function sqlite3InitModule(){ return {}; }\n');
		expect(decode).not.toHaveBeenCalled();
	});
});
