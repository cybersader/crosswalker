import { gunzipSync } from 'fflate';
import wasmAsset from 'virtual:sqlite3-wasm-base64';
import mjsAsset from 'virtual:sqlite3-mjs-text';

const WASM_MAGIC_0 = 0x00;
const WASM_MAGIC_1 = 0x61;
const WASM_MAGIC_2 = 0x73;
const WASM_MAGIC_3 = 0x6d;

const GZIP_MAGIC_0 = 0x1f;
const GZIP_MAGIC_1 = 0x8b;

function hasWasmMagic(bytes: Uint8Array): boolean {
	return bytes.length >= 4
		&& bytes[0] === WASM_MAGIC_0
		&& bytes[1] === WASM_MAGIC_1
		&& bytes[2] === WASM_MAGIC_2
		&& bytes[3] === WASM_MAGIC_3;
}

function hasGzipMagic(bytes: Uint8Array): boolean {
	return bytes.length >= 2
		&& bytes[0] === GZIP_MAGIC_0
		&& bytes[1] === GZIP_MAGIC_1;
}

function decodeBase64(payload: string): Uint8Array {
	const binary = atob(payload);
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index);
	}
	return bytes;
}

/**
 * Decode (and gunzip when build-compressed) the embedded WASM only for the
 * initialization attempt that needs it. Returns a fresh, exact-sized buffer
 * so Worker transfer cannot detach a shared view.
 */
export function getSqlite3WasmBytes(): Uint8Array {
	const decoded = decodeBase64(wasmAsset.payload);
	if (hasGzipMagic(decoded)) {
		let decompressed: Uint8Array;
		try {
			const inflated: unknown = gunzipSync(decoded);
			if (!(inflated instanceof Uint8Array)) {
				throw new Error('decompression did not return bytes');
			}
			decompressed = inflated;
		} catch (error) {
			throw new Error(
				`Embedded SQLite WASM payload could not be decompressed: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		if (!hasWasmMagic(decompressed)) {
			throw new Error('Embedded SQLite WASM payload did not decompress to a valid WebAssembly binary');
		}
		return decompressed.byteOffset === 0 && decompressed.byteLength === decompressed.buffer.byteLength
			? decompressed
			: decompressed.slice();
	}
	if (hasWasmMagic(decoded)) {
		return decoded;
	}
	throw new Error('Embedded SQLite WASM payload has an unrecognized header');
}

/** Return the installed sqlite-wasm module text embedded by the build. */
export function getSqlite3MjsText(): string {
	return mjsAsset.payload;
}
