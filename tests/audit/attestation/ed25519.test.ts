/**
 * ed25519.test.ts — Tests for WebCrypto + strict RFC 8032 @noble/ed25519
 * signing/verification, cross-backend interop, forced fallback, non-malleable
 * rejection, Gate 3 D8 ephemeral key safety, and trust-anchor evaluation.
 */

import { webcrypto } from 'node:crypto';
import * as ed from '@noble/ed25519';
import {
	CANONICAL_JSON_PROFILE,
	canonicalJsonBytes,
	isValidSha256Digest,
	type PackageManifest,
} from '../../../src/audit/contracts';
import {
	ED25519_PUBLIC_KEY_BYTE_LENGTH,
	ED25519_SIGNATURE_BYTE_LENGTH,
	Ed25519Signer,
	NoTrustAnchor,
	PinnedKeyTrustAnchor,
	computePublicKeyFingerprint,
	createEd25519SigningKeyHandleFromCryptoKey,
	createEd25519SigningKeyHandleFromSeed,
	createPublicKeyDescriptor,
	disposeSigningKeyHandle,
	generateEd25519KeyPair,
	signPackageManifest,
	supportsWebCryptoEd25519,
	verifyEd25519Signature,
} from '../../../src/audit/attestation';
import { sha512Bytes } from '../../../src/audit/attestation/sha512';
import releaseManifestFixture from '../fixtures/package-manifest-release.json';

if (!globalThis.crypto?.subtle) {
	Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
}

function hexToBytes(hex: string): Uint8Array {
	const out = new Uint8Array(hex.length / 2);
	for (let i = 0; i < out.length; i++) {
		out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	}
	return out;
}

function bytesToHex(bytes: Uint8Array): string {
	return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// RFC 8032 Section 7.1 Test Vector 1 (empty message)
const RFC8032_TV1_SEED = hexToBytes(
	'9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
);
const RFC8032_TV1_PUB = hexToBytes(
	'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
);
const RFC8032_TV1_SIG = hexToBytes(
	'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155'
	+ '5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
);

// RFC 8032 Section 7.1 Test Vector 3 (2-byte message 0xaf 0x82)
const RFC8032_TV3_SEED = hexToBytes(
	'c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7',
);
const RFC8032_TV3_MSG = hexToBytes('af82');
const RFC8032_TV3_SIG = hexToBytes(
	'6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac'
	+ '18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a',
);

describe('Pure FIPS 180-4 SHA-512 fallback', () => {
	it('matches official FIPS 180-4 SHA-512 test vectors', () => {
		expect(bytesToHex(sha512Bytes(new Uint8Array(0)))).toBe(
			'cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce'
			+ '47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e',
		);
		expect(bytesToHex(sha512Bytes(new Uint8Array([0x61, 0x62, 0x63])))).toBe(
			'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a'
			+ '2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f',
		);
	});
});

describe('Ed25519 signing, verification, and cross-backend interop', () => {
	it('matches RFC 8032 test vectors on both @noble/ed25519 and WebCrypto (when supported)', async () => {
		const webCryptoSupported = await supportsWebCryptoEd25519();

		const kp1 = await createEd25519SigningKeyHandleFromSeed(RFC8032_TV1_SEED, { keyId: 'rfc8032-tv1' });
		expect(kp1.publicKey.public_key_bytes).toEqual(RFC8032_TV1_PUB);
		expect(isValidSha256Digest(kp1.publicKey.public_key_fingerprint)).toBe(true);
		expect(kp1.publicKey.public_key_fingerprint).toBe(computePublicKeyFingerprint(RFC8032_TV1_PUB));

		const nobleSigner = new Ed25519Signer({ backend: 'noble' });
		const sig1Noble = await nobleSigner.signCanonicalBytes(new Uint8Array(0), kp1.handle);
		expect(sig1Noble.signature_bytes).toEqual(RFC8032_TV1_SIG);
		expect(sig1Noble.canonicalization).toBe(CANONICAL_JSON_PROFILE);
		expect(await verifyEd25519Signature(new Uint8Array(0), RFC8032_TV1_SIG, kp1.publicKey, { backend: 'noble' })).toBe(true);

		const kp3 = await createEd25519SigningKeyHandleFromSeed(RFC8032_TV3_SEED);
		const sig3Noble = await nobleSigner.signCanonicalBytes(RFC8032_TV3_MSG, kp3.handle);
		expect(sig3Noble.signature_bytes).toEqual(RFC8032_TV3_SIG);
		expect(await verifyEd25519Signature(RFC8032_TV3_MSG, RFC8032_TV3_SIG, kp3.publicKey, { backend: 'noble' })).toBe(true);

		if (webCryptoSupported) {
			const webSigner = new Ed25519Signer({ backend: 'webcrypto' });
			const sig1Web = await webSigner.signCanonicalBytes(new Uint8Array(0), kp1.handle);
			expect(sig1Web.signature_bytes).toEqual(RFC8032_TV1_SIG);
			expect(await verifyEd25519Signature(new Uint8Array(0), RFC8032_TV1_SIG, kp1.publicKey, { backend: 'webcrypto' })).toBe(true);
		}

		kp1.dispose();
		kp3.dispose();
	});

	it('interoperates cross-backend (WebCrypto sign -> noble verify, noble sign -> WebCrypto verify)', async () => {
		const webCryptoSupported = await supportsWebCryptoEd25519();
		expect(webCryptoSupported).toBe(true);

		const kp = await generateEd25519KeyPair({ keyId: 'interop-key-2026' });
		const payload = canonicalJsonBytes(releaseManifestFixture);

		const webSigner = new Ed25519Signer({ backend: 'webcrypto' });
		const nobleSigner = new Ed25519Signer({ backend: 'noble' });

		const webSig = await webSigner.signCanonicalBytes(payload, kp.handle);
		const nobleSig = await nobleSigner.signCanonicalBytes(payload, kp.handle);

		// Ed25519 is deterministic: both backends must produce identical 64-byte signatures.
		expect(webSig.signature_bytes).toEqual(nobleSig.signature_bytes);
		expect(webSig.signature_bytes.byteLength).toBe(ED25519_SIGNATURE_BYTE_LENGTH);

		// Cross-backend verification in both directions
		expect(await verifyEd25519Signature(payload, webSig.signature_bytes, kp.publicKey, { backend: 'noble' })).toBe(true);
		expect(await verifyEd25519Signature(payload, nobleSig.signature_bytes, kp.publicKey, { backend: 'webcrypto' })).toBe(true);

		// 1-byte flip in payload fails on both backends
		const tamperedPayload = new Uint8Array(payload);
		tamperedPayload[0] ^= 0x01;
		expect(await verifyEd25519Signature(tamperedPayload, webSig.signature_bytes, kp.publicKey, { backend: 'noble' })).toBe(false);
		expect(await verifyEd25519Signature(tamperedPayload, nobleSig.signature_bytes, kp.publicKey, { backend: 'webcrypto' })).toBe(false);

		// 1-byte flip in signature fails on both backends
		const tamperedSig = new Uint8Array(webSig.signature_bytes);
		tamperedSig[tamperedSig.byteLength - 1] ^= 0x80;
		expect(await verifyEd25519Signature(payload, tamperedSig, kp.publicKey, { backend: 'noble' })).toBe(false);
		expect(await verifyEd25519Signature(payload, tamperedSig, kp.publicKey, { backend: 'webcrypto' })).toBe(false);

		kp.dispose();
	});

	it('falls back cleanly to @noble/ed25519 when WebCrypto Ed25519 or crypto.subtle is unavailable', async () => {
		const originalCrypto = globalThis.crypto;
		const kp = await createEd25519SigningKeyHandleFromSeed(RFC8032_TV3_SEED, { keyId: 'fallback-test' });
		const payload = RFC8032_TV3_MSG;

		// Simulate a runtime whose crypto has getRandomValues but NO subtle API at all
		Object.defineProperty(globalThis, 'crypto', {
			value: {
				getRandomValues: (arr: Uint8Array) => originalCrypto.getRandomValues(arr),
			},
			configurable: true,
		});

		try {
			expect(await supportsWebCryptoEd25519()).toBe(false);

			const autoSigner = new Ed25519Signer({ backend: 'auto' });
			const sig = await autoSigner.signCanonicalBytes(payload, kp.handle);
			expect(sig.signature_bytes).toEqual(RFC8032_TV3_SIG);
			expect(await verifyEd25519Signature(payload, sig.signature_bytes, kp.publicKey, { backend: 'auto' })).toBe(true);

			// Explicit webcrypto mode fails closed rather than silently downgrading
			const strictWebSigner = new Ed25519Signer({ backend: 'webcrypto' });
			await expect(strictWebSigner.signCanonicalBytes(payload, kp.handle)).rejects.toThrow(/WebCrypto Ed25519/);
			await expect(verifyEd25519Signature(payload, sig.signature_bytes, kp.publicKey, { backend: 'webcrypto' })).rejects.toThrow(/WebCrypto Ed25519/);
		} finally {
			Object.defineProperty(globalThis, 'crypto', { value: originalCrypto, configurable: true });
			kp.dispose();
		}
	});

	it('rejects non-canonical S, small-order public keys, wrong lengths, and mismatched key descriptors', async () => {
		const kp = await generateEd25519KeyPair();
		const payload = canonicalJsonBytes({ hello: 'crosswalker' });
		const signer = new Ed25519Signer({ backend: 'noble' });
		const { signature_bytes: validSig } = await signer.signCanonicalBytes(payload, kp.handle);

		// 1. Non-canonical scalar S = L (exact group order) and S = all-0xff (> L)
		const nonCanonicalSExactL = new Uint8Array(validSig);
		const orderL = hexToBytes('edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010');
		nonCanonicalSExactL.set(orderL, 32);

		const nonCanonicalSAllFF = new Uint8Array(validSig);
		nonCanonicalSAllFF.fill(0xff, 32, 64);

		for (const backend of ['noble', 'webcrypto'] as const) {
			expect(await verifyEd25519Signature(payload, nonCanonicalSExactL, kp.publicKey, { backend })).toBe(false);
			expect(await verifyEd25519Signature(payload, nonCanonicalSAllFF, kp.publicKey, { backend })).toBe(false);

			// 2. Small-order public keys (identity point & order-8 torsion point)
			const identityPoint = new Uint8Array(ED25519_PUBLIC_KEY_BYTE_LENGTH);
			identityPoint[0] = 0x01;
			const identityPub = createPublicKeyDescriptor(identityPoint);
			const zeroSig = new Uint8Array(ED25519_SIGNATURE_BYTE_LENGTH);
			zeroSig[0] = 0x01;
			expect(await verifyEd25519Signature(payload, zeroSig, identityPub, { backend })).toBe(false);

			const torsionPoint = hexToBytes('0000000000000000000000000000000000000000000000000000000000000000');
			const torsionPub = createPublicKeyDescriptor(torsionPoint);
			expect(await verifyEd25519Signature(payload, zeroSig, torsionPub, { backend })).toBe(false);

			// 3. Wrong signature and public key lengths
			expect(await verifyEd25519Signature(payload, validSig.subarray(0, 63), kp.publicKey, { backend })).toBe(false);
			expect(await verifyEd25519Signature(payload, new Uint8Array(65), kp.publicKey, { backend })).toBe(false);
			expect(
				await verifyEd25519Signature(
					payload,
					validSig,
					{ ...kp.publicKey, public_key_bytes: kp.publicKey.public_key_bytes.subarray(0, 31) },
					{ backend },
				),
			).toBe(false);

			// 4. Mismatched PublicKeyDescriptor fingerprint vs raw bytes
			expect(
				await verifyEd25519Signature(
					payload,
					validSig,
					{
						...kp.publicKey,
						public_key_fingerprint: 'sha256-0000000000000000000000000000000000000000000000000000000000000000',
					},
					{ backend },
				),
			).toBe(false);
		}

		kp.dispose();
	});

	it('rejects mixed-order torsion R and A points identically on both Noble and WebCrypto backends', async () => {
		const orderL = BigInt('0x1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3ed');
		const payload = new Uint8Array([0x63, 0x77, 0x2d, 0x74, 0x6f, 0x72, 0x73, 0x69, 0x6f, 0x6e]);

		// Nonzero order-2 torsion point T = (0, -1) -> canonical compressed encoding 0xecff...7f
		const torsionBytes = hexToBytes('ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f');
		const torsionPoint = ed.Point.fromBytes(torsionBytes, false);
		expect(torsionPoint.isSmallOrder()).toBe(true);
		expect(torsionPoint.isTorsionFree()).toBe(false);

		// Adversarial case 1: A = B (prime order), R = 2*B + T (canonical mixed-order point),
		// S = (2 + k) mod L so 8*S*B == 8*R + 8*k*A holds under cofactored verification,
		// while S*B != R + k*A under non-cofactored verification.
		const pubA = ed.Point.BASE;
		const pubABytes = pubA.toBytes();
		const mixedR = ed.Point.BASE.multiply(2n).add(torsionPoint);
		const mixedRBytes = mixedR.toBytes();

		const hashInput = new Uint8Array(32 + 32 + payload.byteLength);
		hashInput.set(mixedRBytes, 0);
		hashInput.set(pubABytes, 32);
		hashInput.set(payload, 64);
		const digest = sha512Bytes(hashInput);
		let k = 0n;
		for (let i = digest.byteLength - 1; i >= 0; i--) {
			k = (k << 8n) | BigInt(digest[i]);
		}
		const sScalar = (2n + (k % orderL)) % orderL;
		const sBytes = new Uint8Array(32);
		let tmp = sScalar;
		for (let i = 0; i < 32; i++) {
			sBytes[i] = Number(tmp & 0xffn);
			tmp >>= 8n;
		}

		const mixedRSig = new Uint8Array(64);
		mixedRSig.set(mixedRBytes, 0);
		mixedRSig.set(sBytes, 32);

		const pubADesc = createPublicKeyDescriptor(pubABytes);
		const nobleResultMixedR = await verifyEd25519Signature(payload, mixedRSig, pubADesc, { backend: 'noble' });
		const webResultMixedR = await verifyEd25519Signature(payload, mixedRSig, pubADesc, { backend: 'webcrypto' });
		expect(nobleResultMixedR).toBe(false);
		expect(webResultMixedR).toBe(false);

		// Adversarial case 2: mixed-order public key A = B + T must also be rejected on both backends.
		const mixedPubBytes = ed.Point.BASE.add(torsionPoint).toBytes();
		const mixedPubDesc = createPublicKeyDescriptor(mixedPubBytes);
		expect(await verifyEd25519Signature(payload, mixedRSig, mixedPubDesc, { backend: 'noble' })).toBe(false);
		expect(await verifyEd25519Signature(payload, mixedRSig, mixedPubDesc, { backend: 'webcrypto' })).toBe(false);
	});

	it('enforces Gate 3 D8 ephemeral handle safety (no secret serialization, disposal zeros secret)', async () => {
		const seedHex = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
		const seed = hexToBytes(seedHex);
		const kp = await createEd25519SigningKeyHandleFromSeed(seed, { keyId: 'ephemeral-test' });

		// Handle exposes only public metadata; JSON.stringify and Object.keys never leak secret material
		const json = JSON.stringify(kp.handle);
		expect(json).not.toContain(seedHex);
		expect(Object.keys(kp.handle).sort()).toEqual(['algorithm', 'key_id', 'public_key_fingerprint']);
		expect(Object.isFrozen(kp.handle)).toBe(true);

		// Invalid seed length error does not include key bytes
		let seedErr = '';
		try {
			await createEd25519SigningKeyHandleFromSeed(new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
		} catch (err) {
			seedErr = err instanceof Error ? err.message : String(err);
		}
		expect(seedErr).toContain('32 bytes');
		expect(seedErr.toLowerCase()).not.toContain('deadbeef');

		// Disposal revokes handle so subsequent signing fails cleanly without leaking key material
		disposeSigningKeyHandle(kp.handle);
		const signer = new Ed25519Signer();
		await expect(signer.signCanonicalBytes(new Uint8Array([1, 2, 3]), kp.handle)).rejects.toThrow(/disposed|unrecognized/i);
	});

	it('supports non-extractable WebCrypto CryptoKey handles without exporting private key material', async () => {
		if (!(await supportsWebCryptoEd25519())) return;

		const rawPair = await globalThis.crypto.subtle.generateKey(
			{ name: 'Ed25519' },
			false,
			['sign', 'verify'],
		) as CryptoKeyPair;
		const pubBytes = new Uint8Array(await globalThis.crypto.subtle.exportKey('raw', rawPair.publicKey));
		const pubDesc = createPublicKeyDescriptor(pubBytes, { keyId: 'non-extractable-key' });

		const kp = createEd25519SigningKeyHandleFromCryptoKey(rawPair.privateKey, pubDesc);
		const signer = new Ed25519Signer({ backend: 'auto' });

		const signed = await signPackageManifest({
			manifest: releaseManifestFixture as unknown as PackageManifest,
			signer,
			key: kp.handle,
			signedAt: '2026-12-10T18:30:00.000Z',
		});

		expect(signed.manifest.signature?.key_id).toBe('non-extractable-key');
		expect(signed.manifest.signature?.public_key_fingerprint).toBe(pubDesc.public_key_fingerprint);
		expect(await verifyEd25519Signature(signed.canonicalBytes, signed.signatureBytes, pubDesc, { backend: 'noble' })).toBe(true);
		expect(await verifyEd25519Signature(signed.canonicalBytes, signed.signatureBytes, pubDesc, { backend: 'webcrypto' })).toBe(true);

		kp.dispose();
	});

	it('evaluates PinnedKeyTrustAnchor and NoTrustAnchor independently of signature validity', async () => {
		const trustedKp = await generateEd25519KeyPair({ keyId: 'trusted' });
		const otherKp = await generateEd25519KeyPair({ keyId: 'other' });
		const fpOnlyKp = await generateEd25519KeyPair({ keyId: 'fp-only' });

		const noAnchor = new NoTrustAnchor();
		expect(await noAnchor.evaluateTrust(trustedKp.publicKey)).toBe('unknown');

		const pinnedAnchor = new PinnedKeyTrustAnchor([
			trustedKp.publicKey,
			fpOnlyKp.publicKey.public_key_fingerprint,
		]);
		expect(await pinnedAnchor.evaluateTrust(trustedKp.publicKey)).toBe('trusted');
		expect(await pinnedAnchor.evaluateTrust(fpOnlyKp.publicKey)).toBe('trusted');
		expect(await pinnedAnchor.evaluateTrust(otherKp.publicKey)).toBe('untrusted');

		// Forged descriptor with trusted fingerprint but other key bytes must be rejected
		expect(
			await pinnedAnchor.evaluateTrust({
				...otherKp.publicKey,
				public_key_fingerprint: trustedKp.publicKey.public_key_fingerprint,
			}),
		).toBe('untrusted');

		const unknownModeAnchor = new PinnedKeyTrustAnchor([trustedKp.publicKey], {
			nonPinnedStatus: 'unknown',
		});
		expect(await unknownModeAnchor.evaluateTrust(otherKp.publicKey)).toBe('unknown');

		expect(() => new PinnedKeyTrustAnchor(['not-a-sha256' as `sha256-${string}`])).toThrow();

		trustedKp.dispose();
		otherKp.dispose();
		fpOnlyKp.dispose();
	});
});
