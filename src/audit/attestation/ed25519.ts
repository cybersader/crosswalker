/**
 * Browser-safe Ed25519 detached signing, strict RFC 8032 verification,
 * ephemeral per-operation signing handles, and trust-anchor evaluators.
 *
 * Runtime strategy (Gate 3 ratification):
 * - Primary backend: native WebCrypto Ed25519 (`globalThis.crypto.subtle`)
 *   whenever supported by the current runtime.
 * - Fallback backend: strict RFC 8032 / non-malleable `@noble/ed25519`
 *   (`{ zip215: false }`) rejecting non-canonical S, non-canonical point
 *   encodings, small-order public keys, and invalid key/signature lengths.
 * - Gate 3 D8 safety: private keys live only in ephemeral, non-serializable
 *   per-operation handles backed by a module-private WeakMap. This module
 *   never reads or writes private keys to vault files, plugin settings,
 *   localStorage, or logs, and never includes key material in Error messages.
 */

import * as ed from '@noble/ed25519';

import {
	CANONICAL_JSON_PROFILE,
	PACKAGE_MANIFEST_SIGNATURE_FILENAME,
	canonicalJsonBytes,
	isValidSha256Digest,
	sha256DigestBytes,
	validatePackageManifest,
	type ClockPort,
	type DetachedSignatureMetadata,
	type DetachedSignatureResult,
	type PackageManifest,
	type PublicKeyDescriptor,
	type Sha256Digest,
	type SignerPort,
	type SignerTrustStatus,
	type SigningKeyHandle,
	type TrustAnchorPort,
} from '../contracts';
import { sha512Bytes } from './sha512';

export const ED25519_SEED_BYTE_LENGTH = 32;
export const ED25519_PUBLIC_KEY_BYTE_LENGTH = 32;
export const ED25519_SIGNATURE_BYTE_LENGTH = 64;

export type Ed25519BackendMode = 'auto' | 'webcrypto' | 'noble';
export type ResolvedEd25519Backend = 'webcrypto' | 'noble';

/**
 * RFC 8410 OneAsymmetricKey PKCS#8 DER prefix for a 32-byte Ed25519 seed:
 * SEQUENCE (46) { INTEGER 0, SEQUENCE { OID 1.3.101.112 }, OCTET STRING (34) { OCTET STRING (32) <seed> } }
 */
const ED25519_PKCS8_PREFIX = new Uint8Array([
	0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
	0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

/**
 * RFC 8032 Ed25519 group order L = 2^252 + 27742317777372353535851937790883648493
 * in 32-byte little-endian unsigned representation.
 */
const ED25519_ORDER_L_LE = new Uint8Array([
	0xed, 0xd3, 0xf5, 0x5c, 0x1a, 0x63, 0x12, 0x58,
	0xd6, 0x9c, 0xf7, 0xa2, 0xde, 0xf9, 0xde, 0x14,
	0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
	0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10,
]);

interface EphemeralSeedMaterial {
	readonly kind: 'seed';
	seed: Uint8Array;
	disposed: boolean;
}

interface EphemeralCryptoKeyMaterial {
	readonly kind: 'crypto-key';
	privateKey: CryptoKey | null;
	disposed: boolean;
}

type EphemeralSecretMaterial = EphemeralSeedMaterial | EphemeralCryptoKeyMaterial;

/**
 * Module-private storage for ephemeral signing key material.
 * Handles exposed to callers contain only public metadata (`algorithm`,
 * `public_key_fingerprint`, optional `key_id`) so `JSON.stringify`, logs, and
 * Error messages can never leak secret bytes.
 */
const ephemeralKeyStore = new WeakMap<SigningKeyHandle, EphemeralSecretMaterial>();

/** Per-SubtleCrypto capability cache so test mocks replacing globalThis.crypto never read stale results. */
const webCryptoSupportCache = new WeakMap<SubtleCrypto, Promise<boolean>>();

// Configure @noble/ed25519 SHA-512 to use WebCrypto when available and fall back to pure FIPS 180-4 SHA-512.
ed.etc.sha512Async = async (...messages: Uint8Array[]): Promise<Uint8Array> => {
	const merged = concatByteViews(messages);
	const subtle = getSubtleCrypto();
	if (subtle && typeof subtle.digest === 'function') {
		try {
			const digest = await subtle.digest('SHA-512', toTightCopy(merged));
			return new Uint8Array(digest);
		} catch {
			// Fall through to pure FIPS 180-4 SHA-512 if digest('SHA-512') is unavailable.
		}
	}
	return sha512Bytes(merged);
};

function getCryptoApi(): Crypto | undefined {
	return typeof crypto !== 'undefined' ? crypto : undefined;
}

function getSubtleCrypto(): SubtleCrypto | null {
	const cryptoApi = getCryptoApi();
	return cryptoApi && typeof cryptoApi.subtle === 'object' && cryptoApi.subtle !== null
		? cryptoApi.subtle
		: null;
}

function concatByteViews(parts: readonly Uint8Array[]): Uint8Array {
	let total = 0;
	for (const part of parts) {
		total += part.byteLength;
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.byteLength;
	}
	return out;
}

function toTightCopy(bytes: Uint8Array): Uint8Array {
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	return copy;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
	if (a.byteLength !== b.byteLength) return false;
	let diff = 0;
	for (let i = 0; i < a.byteLength; i++) {
		diff |= a[i] ^ b[i];
	}
	return diff === 0;
}

/** Return true iff 32-byte little-endian unsigned scalar `sBytes` satisfies `0 <= S < L`. */
function isCanonicalScalarS(sBytes: Uint8Array): boolean {
	if (sBytes.byteLength !== 32) return false;
	for (let i = 31; i >= 0; i--) {
		if (sBytes[i] < ED25519_ORDER_L_LE[i]) return true;
		if (sBytes[i] > ED25519_ORDER_L_LE[i]) return false;
	}
	// Equal to L -> non-canonical
	return false;
}

/**
 * Strict RFC 8032 / non-malleable pre-check applied uniformly across both
 * WebCrypto and `@noble/ed25519` backends:
 * - Public key `A` must be 32 bytes, canonical encoding (`y < P`), on-curve,
 *   non-small-order, and torsion-free (exact prime-order subgroup `L`).
 * - Signature `R` must be 32 bytes, canonical encoding (`y < P`), on-curve,
 *   non-small-order, and torsion-free (exact prime-order subgroup `L`), and
 *   scalar `S` must satisfy canonical `0 <= S < L`.
 *
 * Enforcing prime-order `A` and `R` makes non-cofactored WebCrypto verification
 * (`S*B == R + k*A`) and cofactored `@noble/ed25519` verification
 * (`8*S*B == 8*R + 8*k*A`) mathematically identical across all inputs.
 */
function passesStrictRfc8032ShapeChecks(
	signatureBytes: Uint8Array,
	publicKeyBytes: Uint8Array,
): boolean {
	if (publicKeyBytes.byteLength !== ED25519_PUBLIC_KEY_BYTE_LENGTH) return false;
	if (signatureBytes.byteLength !== ED25519_SIGNATURE_BYTE_LENGTH) return false;

	const sBytes = signatureBytes.subarray(32, 64);
	if (!isCanonicalScalarS(sBytes)) return false;

	try {
		const pubPoint = ed.Point.fromBytes(publicKeyBytes, false);
		if (pubPoint.isSmallOrder() || !pubPoint.isTorsionFree()) return false;
		const rBytes = signatureBytes.subarray(0, 32);
		const rPoint = ed.Point.fromBytes(rBytes, false);
		if (rPoint.isSmallOrder() || !rPoint.isTorsionFree()) return false;
		return true;
	} catch {
		return false;
	}
}

/**
 * Probe whether the active runtime's `globalThis.crypto.subtle` supports
 * native WebCrypto Ed25519 key import, signing, and verification.
 */
export async function supportsWebCryptoEd25519(): Promise<boolean> {
	const subtle = getSubtleCrypto();
	if (!subtle) return false;

	const cached = webCryptoSupportCache.get(subtle);
	if (cached) return cached;

	const probePromise = (async (): Promise<boolean> => {
		try {
			if (
				typeof subtle.importKey !== 'function'
				|| typeof subtle.sign !== 'function'
				|| typeof subtle.verify !== 'function'
			) {
				return false;
			}
			// RFC 8032 Test Vector 1 (empty message) public key & signature probe
			const testPub = new Uint8Array([
				0xd7, 0x5a, 0x98, 0x01, 0x82, 0xb1, 0x0a, 0xb7,
				0xd5, 0x4b, 0xfe, 0xd3, 0xc9, 0x64, 0x07, 0x3a,
				0x0e, 0xe1, 0x72, 0xf3, 0xda, 0xa6, 0x23, 0x25,
				0xaf, 0x02, 0x1a, 0x68, 0xf7, 0x07, 0x51, 0x1a,
			]);
			const testSig = new Uint8Array([
				0xe5, 0x56, 0x43, 0x00, 0xc3, 0x60, 0xac, 0x72,
				0x90, 0x86, 0xe2, 0xcc, 0x80, 0x6e, 0x82, 0x8a,
				0x84, 0x87, 0x7f, 0x1e, 0xb8, 0xe5, 0xd9, 0x74,
				0xd8, 0x73, 0xe0, 0x65, 0x22, 0x49, 0x01, 0x55,
				0x5f, 0xb8, 0x82, 0x15, 0x90, 0xa3, 0x3b, 0xac,
				0xc6, 0x1e, 0x39, 0x70, 0x1c, 0xf9, 0xb4, 0x6b,
				0xd2, 0x5b, 0xf5, 0xf0, 0x59, 0x5b, 0xbe, 0x24,
				0x65, 0x51, 0x41, 0x43, 0x8e, 0x7a, 0x10, 0x0b,
			]);
			const testSeed = new Uint8Array([
				0x9d, 0x61, 0xb1, 0x9d, 0xef, 0xfd, 0x5a, 0x60,
				0xba, 0x84, 0x4a, 0xf4, 0x92, 0xec, 0x2c, 0xc4,
				0x44, 0x49, 0xc5, 0x69, 0x7b, 0x32, 0x69, 0x19,
				0x70, 0x3b, 0xac, 0x03, 0x1c, 0xae, 0x7f, 0x60,
			]);
			const pubKey = await subtle.importKey('raw', testPub, { name: 'Ed25519' }, false, ['verify']);
			const verified = await subtle.verify({ name: 'Ed25519' }, pubKey, testSig, new Uint8Array(0));
			if (!verified) return false;

			const pkcs8 = wrapSeedAsPkcs8(testSeed);
			try {
				const privKey = await subtle.importKey('pkcs8', pkcs8, { name: 'Ed25519' }, false, ['sign']);
				const sig = new Uint8Array(await subtle.sign({ name: 'Ed25519' }, privKey, new Uint8Array(0)));
				return constantTimeEqual(sig, testSig);
			} finally {
				pkcs8.fill(0);
			}
		} catch {
			return false;
		}
	})();

	webCryptoSupportCache.set(subtle, probePromise);
	return probePromise;
}

function wrapSeedAsPkcs8(seed: Uint8Array): Uint8Array {
	const pkcs8 = new Uint8Array(ED25519_PKCS8_PREFIX.byteLength + ED25519_SEED_BYTE_LENGTH);
	pkcs8.set(ED25519_PKCS8_PREFIX, 0);
	pkcs8.set(seed, ED25519_PKCS8_PREFIX.byteLength);
	return pkcs8;
}

async function resolveBackend(mode: Ed25519BackendMode): Promise<ResolvedEd25519Backend> {
	if (mode === 'noble') return 'noble';
	const hasWebCrypto = await supportsWebCryptoEd25519();
	if (mode === 'webcrypto') {
		if (!hasWebCrypto) {
			throw new Error('WebCrypto Ed25519 backend was requested explicitly, but this runtime does not support WebCrypto Ed25519.');
		}
		return 'webcrypto';
	}
	return hasWebCrypto ? 'webcrypto' : 'noble';
}

/**
 * Compute the canonical `sha256-<64 hex>` fingerprint of raw 32-byte Ed25519
 * public key bytes.
 */
export function computePublicKeyFingerprint(publicKeyBytes: Uint8Array): Sha256Digest {
	if (!(publicKeyBytes instanceof Uint8Array) || publicKeyBytes.byteLength !== ED25519_PUBLIC_KEY_BYTE_LENGTH) {
		throw new Error(
			`Ed25519 public key must be exactly ${ED25519_PUBLIC_KEY_BYTE_LENGTH} bytes.`,
		);
	}
	return sha256DigestBytes(publicKeyBytes);
}

/**
 * Build a validated, defensive-copied `PublicKeyDescriptor` from raw 32-byte
 * Ed25519 public key bytes.
 */
export function createPublicKeyDescriptor(
	publicKeyBytes: Uint8Array,
	options: { keyId?: string } = {},
): PublicKeyDescriptor {
	if (!(publicKeyBytes instanceof Uint8Array) || publicKeyBytes.byteLength !== ED25519_PUBLIC_KEY_BYTE_LENGTH) {
		throw new Error(
			`Ed25519 public key must be exactly ${ED25519_PUBLIC_KEY_BYTE_LENGTH} bytes.`,
		);
	}
	if (options.keyId !== undefined && options.keyId.trim().length === 0) {
		throw new Error('Optional keyId must be a non-empty, non-whitespace string.');
	}
	const copy = toTightCopy(publicKeyBytes);
	const fingerprint = computePublicKeyFingerprint(copy);
	return {
		algorithm: 'ed25519',
		...(options.keyId !== undefined ? { key_id: options.keyId } : {}),
		public_key_bytes: copy,
		public_key_fingerprint: fingerprint,
	};
}

export interface EphemeralEd25519KeyPair {
	/** Opaque, JSON-safe handle holding only public metadata; private key stays sealed in memory. */
	readonly handle: SigningKeyHandle;
	readonly publicKey: PublicKeyDescriptor;
	/** Zero out and release the ephemeral private key material immediately after use. */
	dispose(): void;
}

/**
 * Zero out and revoke an ephemeral signing key handle.
 */
export function disposeSigningKeyHandle(handle: SigningKeyHandle): void {
	const entry = ephemeralKeyStore.get(handle);
	if (!entry) return;
	entry.disposed = true;
	if (entry.kind === 'seed') {
		entry.seed.fill(0);
	} else {
		entry.privateKey = null;
	}
	ephemeralKeyStore.delete(handle);
}

/**
 * Create an ephemeral per-operation Ed25519 signing handle from a 32-byte RFC 8032
 * secret seed. The input bytes are copied into module-private memory and can be
 * zeroed by the caller immediately afterward.
 */
export async function createEd25519SigningKeyHandleFromSeed(
	seedBytes: Uint8Array,
	options: { keyId?: string } = {},
): Promise<EphemeralEd25519KeyPair> {
	if (!(seedBytes instanceof Uint8Array) || seedBytes.byteLength !== ED25519_SEED_BYTE_LENGTH) {
		throw new Error(
			`Ed25519 secret seed must be exactly ${ED25519_SEED_BYTE_LENGTH} bytes.`,
		);
	}
	const seedCopy = toTightCopy(seedBytes);
	let publicKeyBytes: Uint8Array;
	try {
		publicKeyBytes = await ed.getPublicKeyAsync(seedCopy);
	} catch {
		seedCopy.fill(0);
		throw new Error('Failed to derive Ed25519 public key from supplied seed.');
	}

	const publicKey = createPublicKeyDescriptor(publicKeyBytes, { keyId: options.keyId });
	const handle: SigningKeyHandle = Object.freeze({
		algorithm: 'ed25519',
		...(publicKey.key_id !== undefined ? { key_id: publicKey.key_id } : {}),
		public_key_fingerprint: publicKey.public_key_fingerprint,
	});

	ephemeralKeyStore.set(handle, {
		kind: 'seed',
		seed: seedCopy,
		disposed: false,
	});

	return {
		handle,
		publicKey,
		dispose: () => disposeSigningKeyHandle(handle),
	};
}

/**
 * Wrap a non-extractable WebCrypto Ed25519 `CryptoKey` pair into an ephemeral
 * per-operation signing handle. Private key bytes never leave WebCrypto.
 */
export function createEd25519SigningKeyHandleFromCryptoKey(
	privateKey: CryptoKey,
	publicKey: PublicKeyDescriptor,
): EphemeralEd25519KeyPair {
	if (!privateKey || privateKey.type !== 'private') {
		throw new Error('Expected a WebCrypto private CryptoKey for Ed25519 signing.');
	}
	if (publicKey.algorithm !== 'ed25519') {
		throw new Error(`Unsupported public key algorithm "${String(publicKey.algorithm)}"; expected "ed25519".`);
	}
	const verifiedPub = createPublicKeyDescriptor(publicKey.public_key_bytes, { keyId: publicKey.key_id });
	if (verifiedPub.public_key_fingerprint !== publicKey.public_key_fingerprint) {
		throw new Error('PublicKeyDescriptor fingerprint does not match its public_key_bytes.');
	}

	const handle: SigningKeyHandle = Object.freeze({
		algorithm: 'ed25519',
		...(verifiedPub.key_id !== undefined ? { key_id: verifiedPub.key_id } : {}),
		public_key_fingerprint: verifiedPub.public_key_fingerprint,
	});

	ephemeralKeyStore.set(handle, {
		kind: 'crypto-key',
		privateKey,
		disposed: false,
	});

	return {
		handle,
		publicKey: verifiedPub,
		dispose: () => disposeSigningKeyHandle(handle),
	};
}

/**
 * Generate a fresh ephemeral Ed25519 keypair using OS/browser CSPRNG
 * (`globalThis.crypto.getRandomValues`).
 */
export async function generateEd25519KeyPair(
	options: { keyId?: string } = {},
): Promise<EphemeralEd25519KeyPair> {
	const cryptoApi = getCryptoApi();
	if (!cryptoApi || typeof cryptoApi.getRandomValues !== 'function') {
		throw new Error('CSPRNG (crypto.getRandomValues) is unavailable; cannot generate an Ed25519 keypair.');
	}
	const seed = new Uint8Array(ED25519_SEED_BYTE_LENGTH);
	cryptoApi.getRandomValues(seed);
	try {
		return await createEd25519SigningKeyHandleFromSeed(seed, options);
	} finally {
		seed.fill(0);
	}
}

async function signWithWebCrypto(
	canonicalBytes: Uint8Array,
	material: EphemeralSecretMaterial,
): Promise<Uint8Array> {
	const subtle = getSubtleCrypto();
	if (!subtle) {
		throw new Error('WebCrypto subtle API is unavailable for Ed25519 signing.');
	}
	const payload = toTightCopy(canonicalBytes);
	if (material.kind === 'crypto-key') {
		if (!material.privateKey) {
			throw new Error('Ephemeral signing key handle has been disposed.');
		}
		const sigBuffer = await subtle.sign({ name: 'Ed25519' }, material.privateKey, payload);
		return new Uint8Array(sigBuffer);
	}

	const pkcs8 = wrapSeedAsPkcs8(material.seed);
	try {
		const imported = await subtle.importKey('pkcs8', pkcs8, { name: 'Ed25519' }, false, ['sign']);
		const sigBuffer = await subtle.sign({ name: 'Ed25519' }, imported, payload);
		return new Uint8Array(sigBuffer);
	} finally {
		pkcs8.fill(0);
	}
}

async function signWithNoble(
	canonicalBytes: Uint8Array,
	material: EphemeralSecretMaterial,
): Promise<Uint8Array> {
	if (material.kind !== 'seed') {
		throw new Error('Non-extractable WebCrypto CryptoKey handles require the WebCrypto Ed25519 backend.');
	}
	const sig = await ed.signAsync(toTightCopy(canonicalBytes), material.seed);
	return toTightCopy(sig);
}

export interface Ed25519SignerOptions {
	/** Backend selection policy. Defaults to `'auto'` (WebCrypto primary, `@noble/ed25519` fallback). */
	backend?: Ed25519BackendMode;
	/** Optional clock used when `includeSignedAt` is enabled. */
	clock?: ClockPort;
	/** Whether `signCanonicalBytes` populates optional `signed_at`. Defaults to `false`. */
	includeSignedAt?: boolean;
}

/**
 * Browser-safe `SignerPort` implementation for detached Ed25519 signatures over
 * canonical UTF-8 manifest bytes (`crosswalker-canonical-json-v1`).
 */
export class Ed25519Signer implements SignerPort {
	readonly algorithm = 'ed25519' as const;
	private readonly backendMode: Ed25519BackendMode;
	private readonly clock?: ClockPort;
	private readonly includeSignedAt: boolean;

	constructor(options: Ed25519SignerOptions = {}) {
		this.backendMode = options.backend ?? 'auto';
		this.clock = options.clock;
		this.includeSignedAt = options.includeSignedAt ?? false;
	}

	async signCanonicalBytes(
		canonicalBytes: Uint8Array,
		key: SigningKeyHandle,
	): Promise<DetachedSignatureResult> {
		if (!(canonicalBytes instanceof Uint8Array)) {
			throw new TypeError('canonicalBytes must be a Uint8Array.');
		}
		if (key.algorithm !== 'ed25519') {
			throw new Error(`Unsupported signing key algorithm "${String(key.algorithm)}"; expected "ed25519".`);
		}
		const material = ephemeralKeyStore.get(key);
		if (!material || material.disposed) {
			throw new Error('Signing key handle is unrecognized or has already been disposed.');
		}

		const backend = material.kind === 'crypto-key'
			? await resolveBackend('webcrypto')
			: await resolveBackend(this.backendMode);

		let signatureBytes: Uint8Array;
		try {
			signatureBytes = backend === 'webcrypto'
				? await signWithWebCrypto(canonicalBytes, material)
				: await signWithNoble(canonicalBytes, material);
		} catch (err) {
			if (this.backendMode === 'auto' && backend === 'webcrypto' && material.kind === 'seed') {
				signatureBytes = await signWithNoble(canonicalBytes, material);
			} else {
				const reason = err instanceof Error ? err.name : 'Error';
				throw new Error(`Ed25519 signing failed (${reason}).`);
			}
		}

		if (signatureBytes.byteLength !== ED25519_SIGNATURE_BYTE_LENGTH) {
			throw new Error(`Ed25519 signer produced unexpected signature length (${signatureBytes.byteLength} bytes).`);
		}

		const signedAt = this.includeSignedAt
			? (this.clock ? this.clock.nowIso() : new Date().toISOString())
			: undefined;

		return {
			algorithm: 'ed25519',
			canonicalization: CANONICAL_JSON_PROFILE,
			signature_bytes: signatureBytes,
			public_key_fingerprint: key.public_key_fingerprint,
			...(key.key_id !== undefined ? { key_id: key.key_id } : {}),
			...(signedAt !== undefined ? { signed_at: signedAt } : {}),
		};
	}
}

export interface VerifyEd25519Options {
	/** Backend selection policy. Defaults to `'auto'` (WebCrypto primary, `@noble/ed25519` fallback). */
	backend?: Ed25519BackendMode;
}

/**
 * Verify a detached Ed25519 signature over exact canonical bytes using strict
 * RFC 8032 / non-malleable verification semantics.
 *
 * Returns `false` on any malformed key, malformed signature, non-canonical S,
 * small-order public key, or mismatched `public_key_fingerprint` — never throws
 * on untrusted signature inputs (throws only when `'webcrypto'` backend is
 * explicitly forced on a runtime lacking WebCrypto Ed25519).
 */
export async function verifyEd25519Signature(
	canonicalBytes: Uint8Array,
	signatureBytes: Uint8Array,
	publicKey: PublicKeyDescriptor,
	options: VerifyEd25519Options = {},
): Promise<boolean> {
	const mode = options.backend ?? 'auto';
	const backend = await resolveBackend(mode);

	if (!(canonicalBytes instanceof Uint8Array)) return false;
	if (!(signatureBytes instanceof Uint8Array)) return false;
	if (!publicKey || publicKey.algorithm !== 'ed25519') return false;
	if (!(publicKey.public_key_bytes instanceof Uint8Array)) return false;
	if (publicKey.public_key_bytes.byteLength !== ED25519_PUBLIC_KEY_BYTE_LENGTH) return false;
	if (signatureBytes.byteLength !== ED25519_SIGNATURE_BYTE_LENGTH) return false;

	// Fail closed if the caller's PublicKeyDescriptor fingerprint does not match its raw key bytes.
	if (computePublicKeyFingerprint(publicKey.public_key_bytes) !== publicKey.public_key_fingerprint) {
		return false;
	}

	// Enforce strict RFC 8032 / non-malleable / SBS point & scalar checks on BOTH backends.
	if (!passesStrictRfc8032ShapeChecks(signatureBytes, publicKey.public_key_bytes)) {
		return false;
	}

	if (backend === 'webcrypto') {
		const subtle = getSubtleCrypto();
		if (!subtle) {
			if (mode === 'webcrypto') {
				throw new Error('WebCrypto subtle API is unavailable for Ed25519 verification.');
			}
			return verifyWithNobleStrict(canonicalBytes, signatureBytes, publicKey.public_key_bytes);
		}
		try {
			const cryptoKey = await subtle.importKey(
				'raw',
				toTightCopy(publicKey.public_key_bytes),
				{ name: 'Ed25519' },
				false,
				['verify'],
			);
			return await subtle.verify(
				{ name: 'Ed25519' },
				cryptoKey,
				toTightCopy(signatureBytes),
				toTightCopy(canonicalBytes),
			);
		} catch {
			return false;
		}
	}

	return verifyWithNobleStrict(canonicalBytes, signatureBytes, publicKey.public_key_bytes);
}

async function verifyWithNobleStrict(
	canonicalBytes: Uint8Array,
	signatureBytes: Uint8Array,
	publicKeyBytes: Uint8Array,
): Promise<boolean> {
	try {
		return await ed.verifyAsync(
			toTightCopy(signatureBytes),
			toTightCopy(canonicalBytes),
			toTightCopy(publicKeyBytes),
			{ zip215: false },
		);
	} catch {
		return false;
	}
}

export interface SignPackageManifestOptions {
	manifest: PackageManifest;
	signer: SignerPort;
	key: SigningKeyHandle;
	/** Relative path for the detached signature file. Defaults to `package-manifest.json.sig`. */
	signaturePath?: string;
	/** Optional ISO 8601 claimed signing timestamp embedded in `manifest.signature.signed_at`. */
	signedAt?: string;
	/** Optional clock used to populate `signed_at` if `signedAt` is omitted. */
	clock?: ClockPort;
	/** Optional custom manifest path for reserved-path collision checks. */
	manifestPath?: string;
}

export interface SignedPackageManifestResult {
	manifest: PackageManifest;
	canonicalBytes: Uint8Array;
	signatureBytes: Uint8Array;
	signature: DetachedSignatureResult;
}

/**
 * Attach detached-signature metadata to a `PackageManifest`, validate the
 * resulting manifest, and sign its exact canonical UTF-8 JSON bytes.
 */
export async function signPackageManifest(
	options: SignPackageManifestOptions,
): Promise<SignedPackageManifestResult> {
	const signaturePath = options.signaturePath ?? PACKAGE_MANIFEST_SIGNATURE_FILENAME;
	const signedAt = options.signedAt ?? options.clock?.nowIso();

	const signatureMeta: DetachedSignatureMetadata = {
		algorithm: options.signer.algorithm,
		canonicalization: CANONICAL_JSON_PROFILE,
		signature_path: signaturePath,
		...(options.key.key_id !== undefined ? { key_id: options.key.key_id } : {}),
		public_key_fingerprint: options.key.public_key_fingerprint,
		...(signedAt !== undefined ? { signed_at: signedAt } : {}),
	};

	const signedManifest: PackageManifest = {
		...options.manifest,
		signature: signatureMeta,
	};

	const validation = validatePackageManifest(signedManifest, {
		manifestPath: options.manifestPath,
		signaturePath,
	});
	if (!validation.valid) {
		throw new Error(`Cannot sign invalid PackageManifest: ${validation.errors.join('; ')}`);
	}

	const canonicalBytes = canonicalJsonBytes(signedManifest);
	const signature = await options.signer.signCanonicalBytes(canonicalBytes, options.key);

	return {
		manifest: signedManifest,
		canonicalBytes,
		signatureBytes: signature.signature_bytes,
		signature,
	};
}

/**
 * Trust anchor that makes no trust assertion (`signer_trust_status: 'unknown'`,
 * `signer_trusted: false`). Use when verifying cryptographic signature validity
 * without an explicit pinned trust list.
 */
export class NoTrustAnchor implements TrustAnchorPort {
	evaluateTrust(_publicKey: PublicKeyDescriptor): Promise<SignerTrustStatus> {
		return Promise.resolve('unknown');
	}
}

export interface PinnedKeyTrustAnchorOptions {
	/**
	 * Status returned when a valid public key is not in the pinned set.
	 * Defaults to `'untrusted'`.
	 */
	nonPinnedStatus?: 'untrusted' | 'unknown';
}

/**
 * Explicit allowlist trust anchor pinning either full `PublicKeyDescriptor`s
 * (verifying both fingerprint and exact raw key bytes) or `sha256-...` key
 * fingerprints.
 */
export class PinnedKeyTrustAnchor implements TrustAnchorPort {
	private readonly pinnedDescriptors = new Map<Sha256Digest, Uint8Array>();
	private readonly pinnedFingerprints = new Set<Sha256Digest>();
	private readonly nonPinnedStatus: 'untrusted' | 'unknown';

	constructor(
		pinnedKeys: readonly (PublicKeyDescriptor | Sha256Digest)[],
		options: PinnedKeyTrustAnchorOptions = {},
	) {
		this.nonPinnedStatus = options.nonPinnedStatus ?? 'untrusted';

		for (const entry of pinnedKeys) {
			if (typeof entry === 'string') {
				if (!isValidSha256Digest(entry)) {
					throw new Error(`Invalid pinned public key fingerprint: "${String(entry)}"`);
				}
				this.pinnedFingerprints.add(entry);
			} else {
				if (entry.algorithm !== 'ed25519') {
					throw new Error(`Unsupported pinned key algorithm "${String(entry.algorithm)}"; expected "ed25519".`);
				}
				const computed = computePublicKeyFingerprint(entry.public_key_bytes);
				if (computed !== entry.public_key_fingerprint) {
					throw new Error('Pinned PublicKeyDescriptor fingerprint does not match its public_key_bytes.');
				}
				this.pinnedDescriptors.set(computed, toTightCopy(entry.public_key_bytes));
			}
		}
	}

	evaluateTrust(publicKey: PublicKeyDescriptor): Promise<SignerTrustStatus> {
		if (
			!publicKey
			|| publicKey.algorithm !== 'ed25519'
			|| !(publicKey.public_key_bytes instanceof Uint8Array)
			|| publicKey.public_key_bytes.byteLength !== ED25519_PUBLIC_KEY_BYTE_LENGTH
		) {
			return Promise.resolve('untrusted');
		}

		const computed = computePublicKeyFingerprint(publicKey.public_key_bytes);
		if (computed !== publicKey.public_key_fingerprint) {
			return Promise.resolve('untrusted');
		}

		const pinnedBytes = this.pinnedDescriptors.get(computed);
		if (pinnedBytes) {
			return Promise.resolve(
				constantTimeEqual(pinnedBytes, publicKey.public_key_bytes) ? 'trusted' : 'untrusted',
			);
		}

		if (this.pinnedFingerprints.has(computed)) {
			return Promise.resolve('trusted');
		}

		return Promise.resolve(this.nonPinnedStatus);
	}
}
