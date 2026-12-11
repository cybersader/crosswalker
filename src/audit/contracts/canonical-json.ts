/**
 * Deterministic canonical UTF-8 JSON codec (`crosswalker-canonical-json-v1`).
 *
 * Produces identical strings and UTF-8 byte sequences across Node, Bun,
 * Electron, and Capacitor WebView:
 * - Object keys are sorted lexicographically by UTF-16 code unit order
 *   (locale-independent) and keys with `undefined` values are omitted.
 * - Arrays preserve element order.
 * - No insignificant whitespace is emitted.
 * - `-0` normalizes to `0`.
 * - Non-finite numbers (`NaN`, `Infinity`, `-Infinity`), root/array `undefined`,
 *   functions, symbols, and bigints throw `TypeError` rather than silently
 *   coercing invalid audit or signing payloads.
 */

import { sha256BytesHex } from '../../generation/hash';
import type { Sha256Digest } from './types';

function compareCodeUnits(a: string, b: string): number {
	if (a < b) return -1;
	if (a > b) return 1;
	return 0;
}

function serializeValue(value: unknown, ancestors: Set<object>): string {
	if (value === null) return 'null';

	const kind = typeof value;
	if (kind === 'string') return JSON.stringify(value);
	if (kind === 'boolean') return value ? 'true' : 'false';
	if (kind === 'number') {
		const num = value as number;
		if (!Number.isFinite(num)) {
			throw new TypeError(`Canonical JSON cannot serialize non-finite number: ${String(num)}`);
		}
		return Object.is(num, -0) ? '0' : JSON.stringify(num);
	}
	if (kind === 'undefined') {
		throw new TypeError('Canonical JSON cannot serialize undefined outside omitted object properties.');
	}
	if (kind !== 'object') {
		throw new TypeError(`Canonical JSON cannot serialize value of type "${kind}".`);
	}

	const obj = value as object;
	if (ancestors.has(obj)) {
		throw new TypeError('Canonical JSON cannot serialize circular object references.');
	}
	ancestors.add(obj);

	try {
		if (Array.isArray(obj)) {
			const parts: string[] = [];
			for (let i = 0; i < obj.length; i++) {
				if (!(i in obj) || obj[i] === undefined) {
					throw new TypeError(`Canonical JSON cannot serialize sparse or undefined array element at index ${i}.`);
				}
				parts.push(serializeValue(obj[i], ancestors));
			}
			return `[${parts.join(',')}]`;
		}

		const record = obj as Record<string, unknown>;
		const keys = Object.keys(record)
			.filter((key) => record[key] !== undefined)
			.sort(compareCodeUnits);

		const entries: string[] = [];
		for (const key of keys) {
			entries.push(`${JSON.stringify(key)}:${serializeValue(record[key], ancestors)}`);
		}
		return `{${entries.join(',')}}`;
	} finally {
		ancestors.delete(obj);
	}
}

/**
 * Pure UTF-8 encoder matching standard WHATWG `TextEncoder` output (including
 * replacing lone UTF-16 surrogates with U+FFFD), without relying on a global
 * `TextEncoder` that may be absent in minimal jsdom test environments.
 */
export function utf8EncodeBytes(text: string): Uint8Array {
	const out: number[] = [];
	for (let i = 0; i < text.length; i++) {
		let codePoint = text.codePointAt(i) as number;
		if (codePoint > 0xffff) {
			i++;
		} else if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
			codePoint = 0xfffd;
		}

		if (codePoint < 0x80) {
			out.push(codePoint);
		} else if (codePoint < 0x800) {
			out.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
		} else if (codePoint < 0x10000) {
			out.push(
				0xe0 | (codePoint >> 12),
				0x80 | ((codePoint >> 6) & 0x3f),
				0x80 | (codePoint & 0x3f),
			);
		} else {
			out.push(
				0xf0 | (codePoint >> 18),
				0x80 | ((codePoint >> 12) & 0x3f),
				0x80 | ((codePoint >> 6) & 0x3f),
				0x80 | (codePoint & 0x3f),
			);
		}
	}
	return new Uint8Array(out);
}

/** Deterministic canonical JSON string with recursively sorted object keys. */
export function canonicalJsonString(value: unknown): string {
	return serializeValue(value, new Set<object>());
}

/** Deterministic canonical UTF-8 byte sequence for hashing and signing. */
export function canonicalJsonBytes(value: unknown): Uint8Array {
	return utf8EncodeBytes(canonicalJsonString(value));
}

/** Compute a Crosswalker wire-syntax `sha256-<hex>` digest from raw bytes. */
export function sha256DigestBytes(bytes: Uint8Array): Sha256Digest {
	return `sha256-${sha256BytesHex(bytes)}`;
}

/** Compute the `sha256-<hex>` digest of a value's canonical UTF-8 JSON bytes. */
export function sha256CanonicalJson(value: unknown): Sha256Digest {
	return sha256DigestBytes(canonicalJsonBytes(value));
}
