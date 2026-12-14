/**
 * Browser-safe deterministic ZIP package carrier helpers backed by `fflate`.
 *
 * - `createPackageZip`: emits a byte-deterministic ZIP archive containing the
 *   validated payload files, canonical UTF-8 `package-manifest.json`, and
 *   optional detached signature file (refusing collisions, missing files, extra
 *   unlisted files, or hash mismatches).
 * - `openPackageZip`: unpacks a ZIP archive into an `EnumerableByteReaderPort`,
 *   rejecting zip-slip / unsafe / Windows-reserved / duplicate entries before
 *   returning.
 * - `verifyPackageZip`: end-to-end helper opening a ZIP carrier, reading the
 *   manifest and optional detached signature, and verifying via `PackageVerifier`.
 *
 * Pure browser-safe module: zero Node builtins, zero Obsidian runtime imports.
 */

import { unzipSync, zipSync, type Zippable } from 'fflate';

import {
	DEFAULT_EXECUTIONS_DIR,
	parseExecutionRecord,
	PACKAGE_MANIFEST_FILENAME,
	canonicalJsonBytes,
	isReservedManifestPath,
	parsePackageManifest,
	sha256DigestBytes,
	validatePackageManifest,
	validateSafeRelativePath,
	type ByteReaderPort,
	type PackageManifest,
	type PackageVerificationReport,
	type PublicKeyDescriptor,
	type TrustAnchorPort,
} from '../contracts';
import { ED25519_SIGNATURE_BYTE_LENGTH } from '../attestation/ed25519';
import {
	MemoryByteReader,
	type EnumerableByteReaderPort,
} from './inventory';
import { PackageVerifier } from './verifier';

/** Fixed timestamp used for deterministic ZIP headers (matches browser stack downloads). */
const DETERMINISTIC_ZIP_MTIME = new Date(2000, 0, 1, 0, 0, 0);

function compareCodeUnits(a: string, b: string): number {
	if (a < b) return -1;
	if (a > b) return 1;
	return 0;
}

/**
 * Strict UTF-8 byte decoder with pure fallback for minimal jsdom test
 * environments that do not expose `globalThis.TextDecoder`.
 */
export function utf8DecodeBytes(bytes: Uint8Array): string {
	if (typeof TextDecoder === 'function') {
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	}
	let result = '';
	let i = 0;
	while (i < bytes.byteLength) {
		const b0 = bytes[i];
		if (b0 < 0x80) {
			result += String.fromCharCode(b0);
			i += 1;
		} else if ((b0 & 0xe0) === 0xc0) {
			if (i + 1 >= bytes.byteLength) throw new TypeError('Truncated 2-byte UTF-8 sequence.');
			const b1 = bytes[i + 1];
			if ((b1 & 0xc0) !== 0x80) throw new TypeError('Invalid UTF-8 continuation byte.');
			const cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
			if (cp < 0x80) throw new TypeError('Overlong 2-byte UTF-8 sequence.');
			result += String.fromCharCode(cp);
			i += 2;
		} else if ((b0 & 0xf0) === 0xe0) {
			if (i + 2 >= bytes.byteLength) throw new TypeError('Truncated 3-byte UTF-8 sequence.');
			const b1 = bytes[i + 1];
			const b2 = bytes[i + 2];
			if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) throw new TypeError('Invalid UTF-8 continuation byte.');
			const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
			if (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff)) throw new TypeError('Invalid 3-byte UTF-8 code point.');
			result += String.fromCharCode(cp);
			i += 3;
		} else if ((b0 & 0xf8) === 0xf0) {
			if (i + 3 >= bytes.byteLength) throw new TypeError('Truncated 4-byte UTF-8 sequence.');
			const b1 = bytes[i + 1];
			const b2 = bytes[i + 2];
			const b3 = bytes[i + 3];
			if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) {
				throw new TypeError('Invalid UTF-8 continuation byte.');
			}
			const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
			if (cp < 0x10000 || cp > 0x10ffff) throw new TypeError('Invalid 4-byte UTF-8 code point.');
			const adjusted = cp - 0x10000;
			result += String.fromCharCode(0xd800 + (adjusted >> 10), 0xdc00 + (adjusted & 0x3ff));
			i += 4;
		} else {
			throw new TypeError('Invalid UTF-8 leading byte.');
		}
	}
	return result;
}

/** Derived from the carrier, not a new manifest field. Invalid files stay in the inventory. */
export function runRecordWarning(path: string, bytes: Uint8Array): string | undefined {
	if (!path.startsWith(`${DEFAULT_EXECUTIONS_DIR}/`) || !path.toLowerCase().endsWith('.json')) return;
	try {
		if (parseExecutionRecord(utf8DecodeBytes(bytes)).ok) return;
	} catch { /* Non-UTF-8 data is not a receipt either. */ }
	return `${path} is not a valid run record. Check the original file before relying on this package.`;
}

export interface CreatePackageZipOptions {
	manifest: PackageManifest;
	/** Staged payload files keyed by safe relative path (must match `manifest.artifacts` exactly). */
	files: ReadonlyMap<string, Uint8Array> | Readonly<Record<string, Uint8Array>>;
	/** Detached signature bytes; required when `manifest.signature` is set, forbidden otherwise. */
	signatureBytes?: Uint8Array | null;
	/** Relative path for the manifest inside the ZIP. Defaults to `package-manifest.json`. */
	manifestPath?: string;
	/** Compression level (0-9). Defaults to 6 (deterministic deflate). */
	level?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
	/** Fixed ZIP entry mtime. Defaults to 2000-01-01 00:00:00 for byte determinism. */
	mtime?: Date;
}

function isReadonlyByteMap(
	value: ReadonlyMap<string, Uint8Array> | Readonly<Record<string, Uint8Array>>,
): value is ReadonlyMap<string, Uint8Array> {
	return value instanceof Map;
}

/**
 * Create a deterministic ZIP archive containing all declared payload artifacts,
 * canonical UTF-8 manifest JSON bytes, and optional detached signature bytes.
 */
export function createPackageZip(options: CreatePackageZipOptions): Uint8Array {
	const manifestPath = options.manifestPath ?? PACKAGE_MANIFEST_FILENAME;
	const manifestPathCheck = validateSafeRelativePath(manifestPath);
	if (!manifestPathCheck.valid) {
		throw new Error(`Invalid manifestPath ${JSON.stringify(manifestPath)}: ${manifestPathCheck.reason}`);
	}

	const validation = validatePackageManifest(options.manifest, { manifestPath });
	if (!validation.valid) {
		throw new Error(`Cannot create package ZIP from invalid PackageManifest: ${validation.errors.join('; ')}`);
	}

	const sigMeta = options.manifest.signature;
	if (sigMeta) {
		if (!options.signatureBytes || !(options.signatureBytes instanceof Uint8Array)) {
			throw new Error(
				`Manifest declares detached signature at "${sigMeta.signature_path}", but signatureBytes were not provided.`,
			);
		}
		if (sigMeta.algorithm === 'ed25519' && options.signatureBytes.byteLength !== ED25519_SIGNATURE_BYTE_LENGTH) {
			throw new Error(
				`Expected ${ED25519_SIGNATURE_BYTE_LENGTH}-byte Ed25519 signature for "${sigMeta.signature_path}", got ${options.signatureBytes.byteLength} bytes.`,
			);
		}
		if (sigMeta.signature_path.toLowerCase() === manifestPath.toLowerCase()) {
			throw new Error(
				`Detached signature path "${sigMeta.signature_path}" collides with manifest path "${manifestPath}".`,
			);
		}
	} else if (options.signatureBytes !== undefined && options.signatureBytes !== null) {
		throw new Error(
			'Cannot include detached signatureBytes in package ZIP when manifest.signature is not declared.',
		);
	}

	const fileMap = new Map<string, Uint8Array>();
	const rawEntries: Array<[string, Uint8Array]> = isReadonlyByteMap(options.files)
		? Array.from(options.files.entries())
		: Object.entries(options.files);

	const seenLower = new Map<string, string>();
	for (const [relativePath, bytes] of rawEntries) {
		const check = validateSafeRelativePath(relativePath);
		if (!check.valid) {
			throw new Error(`Unsafe payload file path ${JSON.stringify(relativePath)}: ${check.reason}`);
		}
		if (
			isReservedManifestPath(relativePath, {
				manifestPath,
				signaturePath: sigMeta?.signature_path,
			})
		) {
			throw new Error(
				`Payload files must not include reserved manifest or detached signature path "${relativePath}".`,
			);
		}
		const lower = relativePath.toLowerCase();
		const prior = seenLower.get(lower);
		if (prior !== undefined) {
			throw new Error(`Duplicate or case-colliding payload path "${relativePath}" (conflicts with "${prior}").`);
		}
		if (!(bytes instanceof Uint8Array)) {
			throw new TypeError(`Payload file "${relativePath}" must be a Uint8Array.`);
		}
		seenLower.set(lower, relativePath);
		fileMap.set(relativePath, bytes);
	}

	// Ensure payload files match manifest.artifacts 1-to-1 with exact digests and lengths.
	const declaredPaths = new Set<string>();
	for (const artifact of options.manifest.artifacts) {
		declaredPaths.add(artifact.path);
		const payloadBytes = fileMap.get(artifact.path);
		if (!payloadBytes) {
			throw new Error(`Missing payload file for declared artifact "${artifact.path}".`);
		}
		const actualDigest = sha256DigestBytes(payloadBytes);
		if (actualDigest !== artifact.sha256) {
			throw new Error(
				`Refusing to archive corrupted payload "${artifact.path}": expected ${artifact.sha256}, actual ${actualDigest}.`,
			);
		}
		if (artifact.byte_length !== undefined && payloadBytes.byteLength !== artifact.byte_length) {
			throw new Error(
				`Refusing to archive payload "${artifact.path}" with mismatched byte_length: expected ${artifact.byte_length}, actual ${payloadBytes.byteLength}.`,
			);
		}
	}

	for (const providedPath of fileMap.keys()) {
		if (!declaredPaths.has(providedPath)) {
			throw new Error(
				`Extra unlisted payload file "${providedPath}" is not declared in manifest.artifacts.`,
			);
		}
	}

	// Assemble all archive entries in deterministic code-unit sorted order.
	const archiveEntries = new Map<string, Uint8Array>();
	for (const [p, b] of fileMap.entries()) {
		archiveEntries.set(p, b);
	}
	archiveEntries.set(manifestPath, canonicalJsonBytes(options.manifest));
	if (sigMeta && options.signatureBytes) {
		archiveEntries.set(sigMeta.signature_path, options.signatureBytes);
	}

	const sortedZippable = Object.create(null) as Zippable;
	const sortedKeys = Array.from(archiveEntries.keys()).sort(compareCodeUnits);
	const level = options.level ?? 6;
	const mtime = options.mtime ?? DETERMINISTIC_ZIP_MTIME;

	for (const key of sortedKeys) {
		const data = archiveEntries.get(key)!;
		sortedZippable[key] = [data, { level, mtime }];
	}

	const rawZip = zipSync(sortedZippable, { level, mtime }) as unknown as Uint8Array;
	return new Uint8Array(rawZip.buffer, rawZip.byteOffset, rawZip.byteLength);
}

/**
 * Unpack a ZIP carrier into an `EnumerableByteReaderPort`, rejecting zip-slip,
 * unsafe/Windows-reserved paths, non-empty directory entries, and duplicate or
 * case-colliding entries before returning.
 */
export function openPackageZip(zipBytes: Uint8Array): EnumerableByteReaderPort {
	if (!(zipBytes instanceof Uint8Array) || zipBytes.byteLength === 0) {
		throw new Error('Package ZIP bytes must be a non-empty Uint8Array.');
	}

	const seenExact = new Set<string>();
	const seenLower = new Map<string, string>();
	const validationState: { error: Error | null } = { error: null };

	let unzipped: Record<string, Uint8Array>;
	try {
		unzipped = unzipSync(zipBytes, {
			filter(entry) {
				if (validationState.error) return false;

				const name = entry.name;
				if (name.endsWith('/')) {
					const dirPath = name.slice(0, -1);
					const dirCheck = validateSafeRelativePath(dirPath);
					if (!dirCheck.valid) {
						validationState.error = new Error(`Unsafe ZIP directory entry ${JSON.stringify(name)}: ${dirCheck.reason}`);
						return false;
					}
					if (entry.originalSize > 0) {
						validationState.error = new Error(`ZIP directory entry ${JSON.stringify(name)} must not contain file data.`);
						return false;
					}
					// Skip safe empty directory markers.
					return false;
				}

				const pathCheck = validateSafeRelativePath(name);
				if (!pathCheck.valid) {
					validationState.error = new Error(`Unsafe ZIP entry path ${JSON.stringify(name)}: ${pathCheck.reason}`);
					return false;
				}

				if (seenExact.has(name)) {
					validationState.error = new Error(`Duplicate ZIP entry path ${JSON.stringify(name)}.`);
					return false;
				}

				const lower = name.toLowerCase();
				const prior = seenLower.get(lower);
				if (prior !== undefined) {
					validationState.error = new Error(
						`Case-colliding ZIP entry path ${JSON.stringify(name)} conflicts with ${JSON.stringify(prior)}.`,
					);
					return false;
				}

				seenExact.add(name);
				seenLower.set(lower, name);
				return true;
			},
		});
	} catch (err) {
		if (validationState.error) throw validationState.error;
		throw new Error(`Failed to unpack package ZIP: ${err instanceof Error ? err.message : String(err)}`);
	}

	if (validationState.error) {
		throw validationState.error;
	}

	const entryMap = new Map<string, Uint8Array>();
	for (const name of seenExact) {
		const data = Object.prototype.hasOwnProperty.call(unzipped, name)
			? unzipped[name]
			: undefined;
		if (!data) {
			throw new Error(`ZIP entry ${JSON.stringify(name)} could not be extracted.`);
		}
		entryMap.set(name, data);
	}

	return new MemoryByteReader(entryMap);
}

export type ReadPackageManifestResult =
	| { ok: true; manifest: PackageManifest; rawBytes: Uint8Array }
	| { ok: false; errors: string[] };

/**
 * Read, UTF-8 decode, parse, and validate a `PackageManifest` from a
 * `ByteReaderPort`.
 */
export async function readPackageManifestFromReader(
	reader: ByteReaderPort,
	manifestPath: string = PACKAGE_MANIFEST_FILENAME,
): Promise<ReadPackageManifestResult> {
	const pathCheck = validateSafeRelativePath(manifestPath);
	if (!pathCheck.valid) {
		return { ok: false, errors: [`Invalid manifestPath ${JSON.stringify(manifestPath)}: ${pathCheck.reason}`] };
	}

	const rawBytes = await reader.readBytes(manifestPath);
	if (!rawBytes) {
		return { ok: false, errors: [`Missing package manifest at "${manifestPath}".`] };
	}

	let text: string;
	try {
		text = utf8DecodeBytes(rawBytes);
	} catch (err) {
		return {
			ok: false,
			errors: [`Package manifest at "${manifestPath}" is not valid UTF-8: ${err instanceof Error ? err.message : String(err)}`],
		};
	}

	const parsed = parsePackageManifest(text, { manifestPath });
	if (!parsed.ok) {
		return { ok: false, errors: parsed.errors };
	}

	return { ok: true, manifest: parsed.value, rawBytes };
}

export interface VerifyPackageZipOptions {
	zipBytes: Uint8Array;
	publicKey?: PublicKeyDescriptor | null;
	trustAnchor?: TrustAnchorPort;
	manifestPath?: string;
	verifier?: PackageVerifier;
}

export interface VerifyPackageZipResult {
	manifest: PackageManifest | null;
	report: PackageVerificationReport;
	reader: EnumerableByteReaderPort | null;
}

/**
 * Open a package ZIP, read its manifest and optional detached signature, and
 * run full verification via `PackageVerifier`.
 *
 * Unsafe/zip-slip/duplicate/corrupted ZIP carriers fail closed with
 * `inventory_intact: false`, `signature_valid: false`, `signer_trusted: false`.
 */
export async function verifyPackageZip(
	options: VerifyPackageZipOptions,
): Promise<VerifyPackageZipResult> {
	const manifestPath = options.manifestPath ?? PACKAGE_MANIFEST_FILENAME;

	let reader: EnumerableByteReaderPort;
	try {
		reader = openPackageZip(options.zipBytes);
	} catch (err) {
		return {
			manifest: null,
			reader: null,
			report: {
				inventory_intact: false,
				signature_valid: false,
				signer_trusted: false,
				inventory_status: 'corrupted',
				signature_status: 'not_applicable',
				signer_trust_status: 'not_applicable',
				errors: [err instanceof Error ? err.message : String(err)],
				warnings: [],
			},
		};
	}

	const manifestResult = await readPackageManifestFromReader(reader, manifestPath);
	if (!manifestResult.ok) {
		return {
			manifest: null,
			reader,
			report: {
				inventory_intact: false,
				signature_valid: false,
				signer_trusted: false,
				inventory_status: 'corrupted',
				signature_status: 'not_applicable',
				signer_trust_status: 'not_applicable',
				affected_files: [manifestPath],
				errors: manifestResult.errors,
				warnings: [],
			},
		};
	}

	const manifest = manifestResult.manifest;
	const signatureBytes = manifest.signature
		? await reader.readBytes(manifest.signature.signature_path)
		: undefined;

	const verifier = options.verifier ?? new PackageVerifier();
	const report = await verifier.verifyPackage({
		manifest,
		reader,
		signatureBytes,
		publicKey: options.publicKey,
		trustAnchor: options.trustAnchor,
		manifestPath,
	});

	for (const { path } of manifest.artifacts) {
		if (!path.startsWith(`${DEFAULT_EXECUTIONS_DIR}/`)) continue;
		const bytes = await reader.readBytes(path);
		const warning = bytes && runRecordWarning(path, bytes);
		if (warning) report.warnings.push(warning);
	}

	return {
		manifest,
		reader,
		report,
	};
}
