/**
 * verifier.test.ts — Tests for PackageVerifier covering all combinations of the
 * 3-axis verdict (inventory_intact, signature_valid, signer_trusted), tamper
 * detection, extra unlisted carrier files, unsafe carrier paths, key
 * fingerprint mismatches, and self-inclusion rejections.
 */

import { webcrypto } from 'node:crypto';
import {
	PACKAGE_MANIFEST_FILENAME,
	PACKAGE_MANIFEST_SIGNATURE_FILENAME,
	canonicalJsonBytes,
	utf8EncodeBytes,
	type ExecutionId,
	type PackageManifest,
} from '../../../src/audit/contracts';
import {
	Ed25519Signer,
	NoTrustAnchor,
	PinnedKeyTrustAnchor,
	generateEd25519KeyPair,
	signPackageManifest,
} from '../../../src/audit/attestation';
import {
	PackageVerifier,
	buildPackageManifest,
	createMemoryByteReader,
} from '../../../src/audit/package';

import importSucceededFixture from '../fixtures/execution-import-succeeded.json';
import auditSnapshotManifestFixture from '../fixtures/package-manifest-audit-snapshot.json';

if (!globalThis.crypto?.subtle) {
	Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
}

describe('PackageVerifier (3-axis trust verdicts and tamper detection)', () => {
	const execId = importSucceededFixture.execution_id as ExecutionId;

	async function createBasePackage() {
		const noteBytes = utf8EncodeBytes('---\ncurie: nist:AC-2\n---\n# Account Management\n');
		const recipeBytes = utf8EncodeBytes('{"recipe":"nist-800-53-linked"}\n');
		const files: Record<string, Uint8Array> = {
			'Frameworks/NIST-mini/AC/AC-2.md': noteBytes,
			'_crosswalker/import-recipes/nist-800-53-linked.json': recipeBytes,
		};
		const reader = createMemoryByteReader(files);

		const manifest = await buildPackageManifest({
			package_id: 'nist-mini-release',
			package_version: '1.0.0',
			package_kind: 'release',
			created_at: '2026-12-10T18:15:00.000Z',
			title: 'NIST Mini Curated Release',
			artifacts: [
				{ role: 'concept-note', path: 'Frameworks/NIST-mini/AC/AC-2.md', curie: 'nist:AC-2', execution_id: execId },
				{ role: 'recipe', path: '_crosswalker/import-recipes/nist-800-53-linked.json', identity: 'nist-800-53-linked' },
			],
			executions: [execId],
			reader,
		});

		return { files, noteBytes, recipeBytes, reader, manifest };
	}

	it('reports honest unsigned verdicts cleanly (intact + unsigned + not_applicable)', async () => {
		const { files, manifest } = await createBasePackage();
		const carrierReader = createMemoryByteReader({
			...files,
			[PACKAGE_MANIFEST_FILENAME]: canonicalJsonBytes(manifest),
		});

		const verifier = new PackageVerifier();
		const report = await verifier.verifyPackage({
			manifest,
			reader: carrierReader,
		});

		expect(report).toEqual({
			inventory_intact: true,
			signature_valid: false,
			signer_trusted: false,
			inventory_status: 'intact',
			signature_status: 'unsigned',
			signer_trust_status: 'not_applicable',
			errors: [],
			warnings: [],
		});
	});

	it('covers all combinations of the 3-axis verdict (inventory_intact, signature_valid, signer_trusted)', async () => {
		const { files, noteBytes, manifest } = await createBasePackage();
		const signerKp = await generateEd25519KeyPair({ keyId: 'release-signer' });
		const otherKp = await generateEd25519KeyPair({ keyId: 'other-signer' });
		const signer = new Ed25519Signer();
		const verifier = new PackageVerifier();

		const signed = await signPackageManifest({
			manifest,
			signer,
			key: signerKp.handle,
			signedAt: '2026-12-10T18:16:00.000Z',
		});

		const fullCarrier = createMemoryByteReader({
			...files,
			[PACKAGE_MANIFEST_FILENAME]: signed.canonicalBytes,
			[PACKAGE_MANIFEST_SIGNATURE_FILENAME]: signed.signatureBytes,
		});

		// 1. (true, true, true): intact + valid signature + trusted signer
		const trustedReport = await verifier.verifyPackage({
			manifest: signed.manifest,
			reader: fullCarrier,
			publicKey: signerKp.publicKey,
			trustAnchor: new PinnedKeyTrustAnchor([signerKp.publicKey]),
		});
		expect(trustedReport.inventory_intact).toBe(true);
		expect(trustedReport.signature_valid).toBe(true);
		expect(trustedReport.signer_trusted).toBe(true);
		expect(trustedReport.inventory_status).toBe('intact');
		expect(trustedReport.signature_status).toBe('valid');
		expect(trustedReport.signer_trust_status).toBe('trusted');
		expect(trustedReport.errors).toEqual([]);

		// 2. (true, true, false / untrusted): valid signature from non-pinned key
		const untrustedReport = await verifier.verifyPackage({
			manifest: signed.manifest,
			reader: fullCarrier,
			publicKey: signerKp.publicKey,
			trustAnchor: new PinnedKeyTrustAnchor([otherKp.publicKey]),
		});
		expect(untrustedReport.inventory_intact).toBe(true);
		expect(untrustedReport.signature_valid).toBe(true);
		expect(untrustedReport.signer_trusted).toBe(false);
		expect(untrustedReport.signer_trust_status).toBe('untrusted');

		// 3. (true, true, false / unknown): valid signature with NoTrustAnchor or omitted trustAnchor
		for (const anchor of [new NoTrustAnchor(), undefined]) {
			const unknownReport = await verifier.verifyPackage({
				manifest: signed.manifest,
				reader: fullCarrier,
				publicKey: signerKp.publicKey,
				trustAnchor: anchor,
			});
			expect(unknownReport.inventory_intact).toBe(true);
			expect(unknownReport.signature_valid).toBe(true);
			expect(unknownReport.signer_trusted).toBe(false);
			expect(unknownReport.signer_trust_status).toBe('unknown');
		}

		// 4. (false, true, true): 1-byte flip in payload corrupts inventory while manifest signature stays valid!
		const flippedNote = new Uint8Array(noteBytes);
		flippedNote[flippedNote.byteLength - 1] ^= 0x01;
		const tamperedPayloadCarrier = createMemoryByteReader({
			...files,
			'Frameworks/NIST-mini/AC/AC-2.md': flippedNote,
			[PACKAGE_MANIFEST_FILENAME]: signed.canonicalBytes,
			[PACKAGE_MANIFEST_SIGNATURE_FILENAME]: signed.signatureBytes,
		});
		const tamperedPayloadReport = await verifier.verifyPackage({
			manifest: signed.manifest,
			reader: tamperedPayloadCarrier,
			publicKey: signerKp.publicKey,
			trustAnchor: new PinnedKeyTrustAnchor([signerKp.publicKey]),
		});
		expect(tamperedPayloadReport.inventory_intact).toBe(false);
		expect(tamperedPayloadReport.inventory_status).toBe('corrupted');
		expect(tamperedPayloadReport.signature_valid).toBe(true);
		expect(tamperedPayloadReport.signer_trusted).toBe(true);
		expect(tamperedPayloadReport.errors.some((e) => e.includes('SHA-256 mismatch'))).toBe(true);

		// 5. (true, false, false): 1-byte flip in manifest metadata invalidates signature while payload remains intact
		const tamperedManifest: PackageManifest = {
			...signed.manifest,
			title: 'MIST Mini Curated Release',
		};
		const tamperedManifestReport = await verifier.verifyPackage({
			manifest: tamperedManifest,
			reader: fullCarrier,
			signatureBytes: signed.signatureBytes,
			publicKey: signerKp.publicKey,
			trustAnchor: new PinnedKeyTrustAnchor([signerKp.publicKey]),
		});
		expect(tamperedManifestReport.inventory_intact).toBe(true);
		expect(tamperedManifestReport.signature_valid).toBe(false);
		expect(tamperedManifestReport.signature_status).toBe('invalid');
		expect(tamperedManifestReport.signer_trusted).toBe(false);
		expect(tamperedManifestReport.signer_trust_status).toBe('not_applicable');

		// 6. (true, false, false): 1-byte flip in signature invalidates signature
		const flippedSig = new Uint8Array(signed.signatureBytes);
		flippedSig[10] ^= 0x01;
		const flippedSigReport = await verifier.verifyPackage({
			manifest: signed.manifest,
			reader: fullCarrier,
			signatureBytes: flippedSig,
			publicKey: signerKp.publicKey,
			trustAnchor: new PinnedKeyTrustAnchor([signerKp.publicKey]),
		});
		expect(flippedSigReport.inventory_intact).toBe(true);
		expect(flippedSigReport.signature_valid).toBe(false);
		expect(flippedSigReport.signature_status).toBe('invalid');
		expect(flippedSigReport.signer_trusted).toBe(false);

		// 7. (false, false, false): tampered payload AND flipped signature
		const bothCorruptReport = await verifier.verifyPackage({
			manifest: signed.manifest,
			reader: tamperedPayloadCarrier,
			signatureBytes: flippedSig,
			publicKey: signerKp.publicKey,
		});
		expect(bothCorruptReport.inventory_intact).toBe(false);
		expect(bothCorruptReport.signature_valid).toBe(false);
		expect(bothCorruptReport.signer_trusted).toBe(false);

		signerKp.dispose();
		otherKp.dispose();
	});

	it('rejects missing artifacts, extra unlisted carrier files, and unsafe carrier paths', async () => {
		const { files, manifest } = await createBasePackage();
		const verifier = new PackageVerifier();

		// Missing artifact
		const missingReader = createMemoryByteReader({
			'Frameworks/NIST-mini/AC/AC-2.md': files['Frameworks/NIST-mini/AC/AC-2.md'],
		});
		const missingReport = await verifier.verifyPackage({ manifest, reader: missingReader });
		expect(missingReport.inventory_intact).toBe(false);
		expect(missingReport.errors.some((e) => e.includes('Missing payload artifact'))).toBe(true);

		// Extra unlisted file detected via EnumerableByteReaderPort.listPaths()
		const extraReader = createMemoryByteReader({
			...files,
			[PACKAGE_MANIFEST_FILENAME]: canonicalJsonBytes(manifest),
			'Frameworks/NIST-mini/AC/SNEAKY-EXTRA.md': utf8EncodeBytes('unlisted'),
		});
		const extraReport = await verifier.verifyPackage({ manifest, reader: extraReader });
		expect(extraReport.inventory_intact).toBe(false);
		expect(extraReport.errors.some((e) => e.includes('Unexpected unlisted file'))).toBe(true);

		// Stray signature file in an UNSIGNED package is also rejected as an extra unlisted file
		const straySigReader = createMemoryByteReader({
			...files,
			[PACKAGE_MANIFEST_FILENAME]: canonicalJsonBytes(manifest),
			[PACKAGE_MANIFEST_SIGNATURE_FILENAME]: new Uint8Array(64),
		});
		const straySigReport = await verifier.verifyPackage({ manifest, reader: straySigReader });
		expect(straySigReport.inventory_intact).toBe(false);
		expect(straySigReport.errors.some((e) => e.includes('Unexpected unlisted file'))).toBe(true);

		// Unsafe / escaping carrier path passed via carrierPaths
		const escapingReport = await verifier.verifyPackage({
			manifest,
			reader: createMemoryByteReader(files),
			carrierPaths: [
				...Object.keys(files),
				PACKAGE_MANIFEST_FILENAME,
				'../outside-vault.md',
			],
		});
		expect(escapingReport.inventory_intact).toBe(false);
		expect(escapingReport.errors.some((e) => e.includes('Unsafe path in package carrier'))).toBe(true);
	});

	it('rejects key fingerprint mismatches, self-included manifest/signature, and custom manifestPath collisions', async () => {
		const { files, manifest } = await createBasePackage();
		const signerKp = await generateEd25519KeyPair();
		const wrongKp = await generateEd25519KeyPair();
		const signer = new Ed25519Signer();
		const verifier = new PackageVerifier();

		const signed = await signPackageManifest({ manifest, signer, key: signerKp.handle });
		const reader = createMemoryByteReader(files);

		// Key fingerprint mismatch (wrong public key)
		const mismatchReport = await verifier.verifyPackage({
			manifest: signed.manifest,
			reader,
			signatureBytes: signed.signatureBytes,
			publicKey: wrongKp.publicKey,
		});
		expect(mismatchReport.signature_valid).toBe(false);
		expect(mismatchReport.signature_status).toBe('invalid');
		expect(mismatchReport.errors.some((e) => e.includes('fingerprint mismatch'))).toBe(true);

		// PR 1 audit-snapshot fixture with placeholder fingerprint vs real key
		const fixtureMismatch = await verifier.verifyPackage({
			manifest: auditSnapshotManifestFixture as unknown as PackageManifest,
			reader,
			signatureBytes: new Uint8Array(64),
			publicKey: signerKp.publicKey,
		});
		expect(fixtureMismatch.signature_valid).toBe(false);
		expect(fixtureMismatch.errors.some((e) => e.includes('fingerprint mismatch'))).toBe(true);

		// Custom manifestPath colliding with signature_path
		const collidingManifest: PackageManifest = {
			...signed.manifest,
			signature: {
				...signed.manifest.signature!,
				signature_path: 'bundle/manifest.json',
			},
		};
		const collisionReport = await verifier.verifyPackage({
			manifest: collidingManifest,
			reader,
			signatureBytes: signed.signatureBytes,
			publicKey: signerKp.publicKey,
			manifestPath: 'bundle/manifest.json',
		});
		expect(collisionReport.inventory_intact).toBe(false);
		expect(collisionReport.errors.some((e) => e.includes('must not collide with the manifest path'))).toBe(true);

		// Self-included manifest in artifacts[]
		const selfIncluded: PackageManifest = {
			...manifest,
			artifacts: [
				...manifest.artifacts,
				{
					role: 'asset',
					path: PACKAGE_MANIFEST_FILENAME,
					sha256: 'sha256-1111111111111111111111111111111111111111111111111111111111111111',
				},
			],
		};
		const selfReport = await verifier.verifyPackage({ manifest: selfIncluded, reader });
		expect(selfReport.inventory_intact).toBe(false);
		expect(selfReport.errors.some((e) => e.includes('excluded from payload inventory'))).toBe(true);

		signerKp.dispose();
		wrongKp.dispose();
	});
});
