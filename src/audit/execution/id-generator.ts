/**
 * Browser-safe execution identifier generator and real-time clock helpers.
 *
 * Strictly independent of CLI deterministic clock and PRNG flags
 * (`installDeterminism()` in `cli/crosswalker.ts` patches `globalThis.Date`,
 * `Math.random`, and `crypto.getRandomValues`):
 * - Captures native references at module load time AND mixes `crypto.randomUUID`
 *   plus `performance.timeOrigin + performance.now()` when available so every
 *   real execution receives a distinct, valid `exec-<uuidv7>` identifier even
 *   if this module is loaded after deterministic hooks are installed.
 * - Zero Node builtins and zero Obsidian runtime imports.
 */

import {
	isValidExecutionId,
	type ClockPort,
	type ExecutionId,
	type ExecutionIdGeneratorPort,
} from '../contracts';

interface CryptoLike {
	getRandomValues?: <T extends ArrayBufferView>(array: T) => T;
	randomUUID?: () => string;
}

interface PerformanceLike {
	timeOrigin?: number;
	now?: () => number;
}

const nativeDate = Date;
const nativeDateNow: () => number = nativeDate.now.bind(nativeDate);
const nativeMathRandom: () => number = Math.random.bind(Math);

function captureCrypto(): {
	getRandomValues: (<T extends ArrayBufferView>(array: T) => T) | null;
	randomUUID: (() => string) | null;
} {
	const cryptoObj = typeof crypto !== 'undefined' ? (crypto as unknown as CryptoLike) : undefined;
	const getRandomValues =
		cryptoObj && typeof cryptoObj.getRandomValues === 'function'
			? cryptoObj.getRandomValues.bind(cryptoObj)
			: null;
	const randomUUID =
		cryptoObj && typeof cryptoObj.randomUUID === 'function'
			? cryptoObj.randomUUID.bind(cryptoObj)
			: null;
	return { getRandomValues, randomUUID };
}

const capturedCrypto = captureCrypto();

/**
 * Return real wall-clock epoch milliseconds, bypassing `globalThis.Date`
 * overrides installed by CLI `--deterministic` mode.
 */
export function realtimeNowMs(): number {
	const perf = typeof performance !== 'undefined' ? (performance as unknown as PerformanceLike) : undefined;
	if (
		perf &&
		typeof perf.timeOrigin === 'number' &&
		Number.isFinite(perf.timeOrigin) &&
		perf.timeOrigin > 1_000_000_000_000 &&
		typeof perf.now === 'function'
	) {
		const combined = Math.floor(perf.timeOrigin + perf.now());
		if (Number.isFinite(combined) && combined > 0) {
			return combined;
		}
	}
	return nativeDateNow();
}

/**
 * Real-time UTC ISO 8601 clock unaffected by CLI `--deterministic` `Date`
 * overrides.
 */
export class RealtimeClock implements ClockPort {
	nowIso(): string {
		return new nativeDate(realtimeNowMs()).toISOString();
	}
}

export const defaultRealtimeClock: ClockPort = new RealtimeClock();

function hexByte(value: number): string {
	return (value & 0xff).toString(16).padStart(2, '0');
}

function uuidHexToBytes(uuid: string, target: Uint8Array): boolean {
	const compact = uuid.replace(/-/g, '');
	if (compact.length < target.length * 2) return false;
	for (let i = 0; i < target.length; i++) {
		const parsed = parseInt(compact.slice(i * 2, i * 2 + 2), 16);
		if (Number.isNaN(parsed)) return false;
		target[i] ^= parsed;
	}
	return true;
}

function defaultRandomBytes(length: number, fallbackCounter: number): Uint8Array {
	const out = new Uint8Array(length);
	let filled = false;

	if (capturedCrypto.getRandomValues) {
		try {
			capturedCrypto.getRandomValues(out);
			filled = true;
		} catch {
			// Fall through to randomUUID / fallback entropy below.
		}
	}

	// Mix in `crypto.randomUUID()` when available. Because CLI `--deterministic`
	// patches `crypto.getRandomValues` rather than `crypto.randomUUID`, XORing
	// guarantees OS CSPRNG entropy even if this module loaded while determinism
	// was already active.
	const liveCrypto = typeof crypto !== 'undefined' ? (crypto as unknown as CryptoLike) : undefined;
	const uuidFn =
		capturedCrypto.randomUUID ??
		(liveCrypto && typeof liveCrypto.randomUUID === 'function'
			? liveCrypto.randomUUID.bind(liveCrypto)
			: null);
	if (uuidFn) {
		try {
			if (uuidHexToBytes(uuidFn(), out)) {
				filled = true;
			}
		} catch {
			// Ignore if unavailable in a minimal runtime.
		}
	}

	if (!filled) {
		// Last-resort fallback for stripped JS runtimes without WebCrypto.
		let seed = (realtimeNowMs() ^ (fallbackCounter * 0x9e3779b1)) >>> 0;
		for (let i = 0; i < length; i++) {
			seed = (seed * 1664525 + 1013904223) >>> 0;
			const r = Math.floor(nativeMathRandom() * 256) & 0xff;
			out[i] = ((seed >>> 24) ^ r) & 0xff;
		}
	}

	return out;
}

export interface DefaultExecutionIdGeneratorOptions {
	/** Optional custom millisecond clock for unit tests. Defaults to real wall time. */
	nowMs?: () => number;
	/** Optional custom byte source for unit tests (must return 10 bytes). */
	randomBytes?: (length: number) => Uint8Array;
}

/**
 * UUIDv7-formatted `ExecutionIdGeneratorPort` minting `exec-<uuidv7>` IDs.
 *
 * Layout (RFC 9562 UUIDv7, 16 bytes):
 * - bytes 0..5: 48-bit big-endian Unix timestamp in milliseconds
 * - byte 6: version nibble `0x7` + top 4 bits of 12-bit monotonic `rand_a`
 * - byte 7: lower 8 bits of 12-bit monotonic `rand_a`
 * - byte 8: RFC 4122/9562 variant `10xxxxxx` + 6 random bits
 * - bytes 9..15: 56 random bits
 */
export class DefaultExecutionIdGenerator implements ExecutionIdGeneratorPort {
	private readonly nowMs: () => number;
	private readonly randomBytes: ((length: number) => Uint8Array) | null;
	private lastMs = -1;
	private lastRandA = 0;
	private counter = 0;

	constructor(options: DefaultExecutionIdGeneratorOptions = {}) {
		this.nowMs = options.nowMs ?? realtimeNowMs;
		this.randomBytes = options.randomBytes ?? null;
	}

	nextExecutionId(): ExecutionId {
		this.counter += 1;
		const rand = this.randomBytes
			? this.randomBytes(10)
			: defaultRandomBytes(10, this.counter);
		if (rand.length < 10) {
			throw new Error(`Execution ID entropy source returned ${rand.length} bytes; expected at least 10.`);
		}

		let ms = Math.floor(this.nowMs());
		if (!Number.isFinite(ms) || ms < 0) {
			ms = 0;
		}

		let randA: number;
		if (ms > this.lastMs) {
			this.lastMs = ms;
			randA = ((rand[0] & 0x0f) << 8) | rand[1];
			this.lastRandA = randA;
		} else {
			// Same millisecond (or slight clock regression): stay monotonic.
			ms = this.lastMs;
			this.lastRandA = (this.lastRandA + 1) & 0x0fff;
			if (this.lastRandA === 0) {
				ms += 1;
				this.lastMs = ms;
			}
			randA = this.lastRandA;
		}

		const bytes = new Uint8Array(16);
		// 48-bit big-endian millisecond timestamp (safe for JS doubles up to year 10889).
		let remaining = ms;
		for (let i = 5; i >= 0; i--) {
			bytes[i] = remaining % 256;
			remaining = Math.floor(remaining / 256);
		}

		// Version 7 (0111) + 12-bit monotonic rand_a.
		bytes[6] = 0x70 | ((randA >> 8) & 0x0f);
		bytes[7] = randA & 0xff;

		// Variant 10xx + 62 random bits.
		bytes[8] = 0x80 | (rand[2] & 0x3f);
		for (let i = 0; i < 7; i++) {
			bytes[9 + i] = rand[3 + i];
		}

		const hex = Array.from(bytes, hexByte).join('');
		const id = `exec-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
		if (!isValidExecutionId(id)) {
			throw new Error(`Generated invalid execution_id: ${id}`);
		}
		return id;
	}
}

export function createDefaultExecutionIdGenerator(
	options?: DefaultExecutionIdGeneratorOptions,
): DefaultExecutionIdGenerator {
	return new DefaultExecutionIdGenerator(options);
}

export const defaultExecutionIdGenerator: ExecutionIdGeneratorPort = new DefaultExecutionIdGenerator();
