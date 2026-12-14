/**
 * archive.test.ts — Tests for deterministic ZIP package carrier round-trip
 * (`release` and `audit-snapshot`), tamper detection inside ZIP carriers,
 * zip-slip path escape rejection, duplicate ZIP entry rejection, and
 * manifest/signature collision refusal.
 */

import { webcrypto } from 'node:crypto';
import { unzipSync, zipSync } from 'fflate';
import { load, JSON_SCHEMA } from 'js-yaml';
import { parseYaml } from 'obsidian';
import { classificationCases } from '../../package-classification';
import {
	PACKAGE_MANIFEST_FILENAME,
	PACKAGE_MANIFEST_SIGNATURE_FILENAME,
	canonicalJsonBytes,
	utf8EncodeBytes,
	type ExecutionId,
} from '../../../src/audit/contracts';
import {
	Ed25519Signer,
	PinnedKeyTrustAnchor,
	generateEd25519KeyPair,
	signPackageManifest,
} from '../../../src/audit/attestation';
import {
	buildPackageManifest,
	classifyArtifact,
	createMemoryByteReader,
	createPackageZip,
	openPackageZip,
	utf8DecodeBytes,
	verifyPackageZip,
} from '../../../src/audit/package';

import importSucceededFixture from '../fixtures/execution-import-succeeded.json';

if (!globalThis.crypto?.subtle) {
	Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
}

/**
 * Construct a raw minimal ZIP archive containing two entries with the EXACT
 * same filename (stored uncompressed) to test duplicate-entry rejection even
 * when `fflate.zipSync` cannot emit duplicate object keys.
 */
function buildDuplicateEntryZip(filename: string, payloadA: Uint8Array, payloadB: Uint8Array): Uint8Array {
	const singleA = zipSync({ [filename]: [payloadA, { level: 0, mtime: new Date(2000, 0, 1) }] });
	const singleB = zipSync({ [filename]: [payloadB, { level: 0, mtime: new Date(2000, 0, 1) }] });

	// Parse EOCD offsets from each single-entry stored ZIP
	const viewA = new DataView(singleA.buffer, singleA.byteOffset, singleA.byteLength);
	const viewB = new DataView(singleB.buffer, singleB.byteOffset, singleB.byteLength);
	const cdOffsetA = viewA.getUint32(singleA.byteLength - 6, true);
	const cdSizeA = viewA.getUint32(singleA.byteLength - 10, true);
	const cdOffsetB = viewB.getUint32(singleB.byteLength - 6, true);
	const cdSizeB = viewB.getUint32(singleB.byteLength - 10, true);

	const localA = singleA.subarray(0, cdOffsetA);
	const localB = singleB.subarray(0, cdOffsetB);
	const cdA = new Uint8Array(singleA.subarray(cdOffsetA, cdOffsetA + cdSizeA));
	const cdB = new Uint8Array(singleB.subarray(cdOffsetB, cdOffsetB + cdSizeB));

	// Patch cdB local header relative offset to point immediately after localA
	const cdBView = new DataView(cdB.buffer, cdB.byteOffset, cdB.byteLength);
	cdBView.setUint32(42, localA.byteLength, true);

	// Build EOCD with 2 entries
	const eocd = new Uint8Array(22);
	const eocdView = new DataView(eocd.buffer);
	eocdView.setUint32(0, 0x06054b50, true);
	eocdView.setUint16(8, 2, true);
	eocdView.setUint16(10, 2, true);
	eocdView.setUint32(12, cdA.byteLength + cdB.byteLength, true);
	eocdView.setUint32(16, localA.byteLength + localB.byteLength, true);

	const total = localA.byteLength + localB.byteLength + cdA.byteLength + cdB.byteLength + eocd.byteLength;
	const out = new Uint8Array(total);
	let pos = 0;
	for (const part of [localA, localB, cdA, cdB, eocd]) {
		out.set(part, pos);
		pos += part.byteLength;
	}
	return out;
}

describe('Package ZIP carrier (createPackageZip / openPackageZip / verifyPackageZip)', () => {
	const execId = importSucceededFixture.execution_id as ExecutionId;

	it('keeps a date-like release identity as text rather than a YAML timestamp', () => {
		const text = 'mapping_set_id: 2026-12-14';
		expect(load(text)).toEqual({ mapping_set_id: expect.any(Date) });
		expect(load(text, { schema: JSON_SCHEMA })).toEqual({ mapping_set_id: '2026-12-14' });
	});

	it.each(classificationCases)('agrees on the role and identity of $path for both YAML parsers', ({ path, text, role, identity }) => {
		const bytes = utf8EncodeBytes(text);
		const desktop = classifyArtifact(path, bytes, parseYaml);
		const cli = classifyArtifact(path, bytes, source => load(source, { schema: JSON_SCHEMA }));
		expect(cli).toEqual(desktop);
		expect(cli.role).toBe(role);
		expect(cli.identity).toBe(identity);
		if (!path.endsWith('.md')) expect(cli.media_type).not.toBe('text/markdown');
	});

	it.each([
		['concept', 'concept-note'], ['concept-note', 'concept-note'], ['facet', 'concept-note'], ['hub', 'concept-note'],
		['crosswalk-edge', 'crosswalk-edge'], ['junction-note', 'junction-note'], ['mapping-set', 'mapping-set'],
		['not-a-known-kind', 'other'], ['constructor', 'other'],
	])('classifies %s by staged properties, even in a renamed note', (kind, role) => {
		const bytes = utf8EncodeBytes(`---\r\nkind: ${kind}\r\ncurie: test:item\r\n_crosswalker:\r\n  execution_id: ${execId}\r\n---\r\n`);
		expect(classifyArtifact('_crosswalker/queries/LICENSE.md', bytes, load)).toMatchObject({ role, execution_id: execId, curie: 'test:item' });
	});

	it.each([
		['Entry.md', '---\ncurie: test:one\n---\n', 'concept-note'], ['Readme.md', 'Text', 'documentation'],
		['Broken.md', '---\nkind: [\n---\n', 'other'], ['LICENSE', 'Terms', 'license'], ['View.base', '', 'query'],
		['rows.tsv', '# crosswalker_format: "crosswalker-mapping-table-v1"\n', 'mapping-table'],
		['Demo.stack.json', '{}', 'stack'], ['recipe-one.json', '{}', 'recipe'], ['picture.png', '', 'asset'],
		['renamed.json', JSON.stringify(importSucceededFixture), 'execution-record'],
		['release.json', '{"kind":"mapping-set","mapping_set_id":"demo"}', 'mapping-set'],
	])('classifies %s in a folder selection', (path, text, role) => {
		expect(classifyArtifact(path, utf8EncodeBytes(text), load).role).toBe(role);
	});

	it('still verifies a release note inventoried as documentation by an earlier producer', async () => {
		const files = { 'Release.md': utf8EncodeBytes('---\nkind: mapping-set\n---\n') };
		const manifest = await buildPackageManifest({
			package_id: 'previous', package_version: '1', package_kind: 'release', title: 'Previous',
			created_at: '2026-12-10T18:15:00.000Z', reader: createMemoryByteReader(files),
			artifacts: [{ role: 'documentation', path: 'Release.md' }],
		});
		const result = await verifyPackageZip({ zipBytes: createPackageZip({ manifest, files }) });
		expect(result.report.inventory_intact).toBe(true);
		expect(result.manifest?.artifacts[0].role).toBe('documentation');
	});

	it('round-trips unsigned release and signed audit-snapshot ZIPs deterministically', async () => {
		const noteBytes = utf8EncodeBytes('---\ncurie: nist:AC-2\n---\n# AC-2 Account Management\n');
		const execBytes = utf8EncodeBytes(JSON.stringify(importSucceededFixture));
		const files = {
			'Frameworks/NIST-mini/AC/AC-2.md': noteBytes,
			[`_crosswalker/executions/${execId}.json`]: execBytes,
		};
		const reader = createMemoryByteReader(files);

		// 1. Unsigned release round-trip
		const releaseManifest = await buildPackageManifest({
			package_id: 'nist-mini-release',
			package_version: '1.0.0',
			package_kind: 'release',
			created_at: '2026-12-10T18:15:00.000Z',
			title: 'NIST Mini Release',
			artifacts: [
				{ role: 'concept-note', path: 'Frameworks/NIST-mini/AC/AC-2.md', curie: 'nist:AC-2' },
				{ role: 'execution-record', path: `_crosswalker/executions/${execId}.json`, identity: execId },
			],
			executions: [execId],
			reader,
		});

		const zipA = createPackageZip({ manifest: releaseManifest, files });
		const zipB = createPackageZip({ manifest: releaseManifest, files });
		expect(zipA).toEqual(zipB); // byte-for-byte deterministic ZIP

		const releaseVerify = await verifyPackageZip({ zipBytes: zipA });
		expect(releaseVerify.manifest).toEqual(releaseManifest);
		expect(releaseVerify.report.inventory_intact).toBe(true);
		expect(releaseVerify.report.signature_valid).toBe(false);
		expect(releaseVerify.report.signature_status).toBe('unsigned');
		expect(releaseVerify.report.signer_trusted).toBe(false);
		expect(releaseVerify.report.signer_trust_status).toBe('not_applicable');

		// 2. Signed audit-snapshot round-trip
		const snapshotManifest = await buildPackageManifest({
			package_id: 'nist-mini-audit-2026-12',
			package_version: '2026.12.10',
			package_kind: 'audit-snapshot',
			created_at: '2026-12-10T18:20:00.000Z',
			title: 'NIST Mini Audit Snapshot',
			artifacts: [
				{ role: 'concept-note', path: 'Frameworks/NIST-mini/AC/AC-2.md', curie: 'nist:AC-2', execution_id: execId },
				{ role: 'execution-record', path: `_crosswalker/executions/${execId}.json`, identity: execId },
			],
			executions: [execId],
			reader,
		});

		const kp = await generateEd25519KeyPair({ keyId: 'audit-key-2026' });
		const signer = new Ed25519Signer();
		const signed = await signPackageManifest({
			manifest: snapshotManifest,
			signer,
			key: kp.handle,
			signedAt: '2026-12-10T18:20:05.000Z',
		});

		const signedZip = createPackageZip({
			manifest: signed.manifest,
			files,
			signatureBytes: signed.signatureBytes,
		});

		const verified = await verifyPackageZip({
			zipBytes: signedZip,
			publicKey: kp.publicKey,
			trustAnchor: new PinnedKeyTrustAnchor([kp.publicKey]),
		});
		expect(verified.report).toEqual({
			inventory_intact: true,
			signature_valid: true,
			signer_trusted: true,
			inventory_status: 'intact',
			signature_status: 'valid',
			signer_trust_status: 'trusted',
			errors: [],
			warnings: [],
		});

		kp.dispose();
	});

	it('detects 1-byte tamper in payload, manifest, signature, and injected extra files inside a ZIP', async () => {
		const noteBytes = utf8EncodeBytes('---\ncurie: nist:AC-2\n---\n# AC-2\n');
		const files = { 'Frameworks/NIST-mini/AC/AC-2.md': noteBytes };
		const reader = createMemoryByteReader(files);

		const unsignedManifest = await buildPackageManifest({
			package_id: 'tamper-test',
			package_version: '1.0.0',
			package_kind: 'audit-snapshot',
			created_at: '2026-12-10T18:20:00.000Z',
			title: 'Tamper Test Snapshot',
			artifacts: [{ role: 'concept-note', path: 'Frameworks/NIST-mini/AC/AC-2.md' }],
			reader,
		});

		const kp = await generateEd25519KeyPair();
		const signer = new Ed25519Signer();
		const signed = await signPackageManifest({ manifest: unsignedManifest, signer, key: kp.handle });
		const anchor = new PinnedKeyTrustAnchor([kp.publicKey]);

		const goodZip = createPackageZip({
			manifest: signed.manifest,
			files,
			signatureBytes: signed.signatureBytes,
		});
		const baseEntries = unzipSync(goodZip);

		// 1. 1-byte flip in payload inside ZIP
		const flippedPayload = new Uint8Array(baseEntries['Frameworks/NIST-mini/AC/AC-2.md']);
		flippedPayload[0] ^= 0x01;
		const payloadTamperedZip = zipSync({
			...baseEntries,
			'Frameworks/NIST-mini/AC/AC-2.md': flippedPayload,
		});
		const payloadRes = await verifyPackageZip({ zipBytes: payloadTamperedZip, publicKey: kp.publicKey, trustAnchor: anchor });
		expect(payloadRes.report.inventory_intact).toBe(false);
		expect(payloadRes.report.signature_valid).toBe(true);

		// 2. 1-byte flip in manifest JSON (still valid JSON: changes title letter)
		const flippedManifestBytes = new Uint8Array(baseEntries[PACKAGE_MANIFEST_FILENAME]);
		const titleIndex = utf8DecodeBytes(flippedManifestBytes).indexOf('Tamper Test');
		flippedManifestBytes[titleIndex] ^= 0x01; // 'T' -> 'U'
		const manifestTamperedZip = zipSync({
			...baseEntries,
			[PACKAGE_MANIFEST_FILENAME]: flippedManifestBytes,
		});
		const manifestRes = await verifyPackageZip({ zipBytes: manifestTamperedZip, publicKey: kp.publicKey, trustAnchor: anchor });
		expect(manifestRes.report.signature_valid).toBe(false);
		expect(manifestRes.report.signer_trusted).toBe(false);

		// 3. 1-byte flip in detached signature
		const flippedSig = new Uint8Array(baseEntries[PACKAGE_MANIFEST_SIGNATURE_FILENAME]);
		flippedSig[0] ^= 0x01;
		const sigTamperedZip = zipSync({
			...baseEntries,
			[PACKAGE_MANIFEST_SIGNATURE_FILENAME]: flippedSig,
		});
		const sigRes = await verifyPackageZip({ zipBytes: sigTamperedZip, publicKey: kp.publicKey, trustAnchor: anchor });
		expect(sigRes.report.inventory_intact).toBe(true);
		expect(sigRes.report.signature_valid).toBe(false);
		expect(sigRes.report.signer_trusted).toBe(false);

		// 4. Extra unlisted file injected into ZIP
		const extraFileZip = zipSync({
			...baseEntries,
			'Frameworks/NIST-mini/AC/UNLISTED.md': utf8EncodeBytes('sneaky'),
		});
		const extraRes = await verifyPackageZip({ zipBytes: extraFileZip, publicKey: kp.publicKey, trustAnchor: anchor });
		expect(extraRes.report.inventory_intact).toBe(false);
		expect(extraRes.report.errors.some((e) => e.includes('Unexpected unlisted file'))).toBe(true);

		kp.dispose();
	});

	it('rejects zip-slip paths, unsafe entries, duplicate entries, and case collisions in openPackageZip', async () => {
		const payload = utf8EncodeBytes('hello');

		for (const unsafeName of [
			'../escape.md',
			'Frameworks/../../escape.md',
			'/etc/passwd',
			'D:/evil.md',
			'Frameworks\\AC-2.md',
			'CON.md',
			'Frameworks/NUL.txt',
			'../evil-dir/',
		]) {
			const badZip = zipSync({ [unsafeName]: payload });
			expect(() => openPackageZip(badZip)).toThrow(/Unsafe ZIP/i);
			const res = await verifyPackageZip({ zipBytes: badZip });
			expect(res.manifest).toBeNull();
			expect(res.report.inventory_intact).toBe(false);
			expect(res.report.signature_valid).toBe(false);
		}

		// Exact duplicate entry in ZIP
		const dupZip = buildDuplicateEntryZip('Frameworks/AC-2.md', utf8EncodeBytes('first'), utf8EncodeBytes('second'));
		expect(() => openPackageZip(dupZip)).toThrow(/Duplicate ZIP entry/i);

		// Case-colliding entries in ZIP
		const caseCollideZip = zipSync({
			'Frameworks/AC-2.md': utf8EncodeBytes('one'),
			'frameworks/ac-2.md': utf8EncodeBytes('two'),
		});
		expect(() => openPackageZip(caseCollideZip)).toThrow(/Case-colliding ZIP entry/i);
	});

	it('refuses creating ZIPs with missing/extra payload files or signature/manifest collisions', async () => {
		const noteBytes = utf8EncodeBytes('# AC-2\n');
		const files = { 'Frameworks/AC-2.md': noteBytes };
		const manifest = await buildPackageManifest({
			package_id: 'zip-guard-test',
			package_version: '1.0.0',
			package_kind: 'release',
			created_at: '2026-12-10T18:00:00.000Z',
			title: 'Zip Guard Test',
			artifacts: [{ role: 'concept-note', path: 'Frameworks/AC-2.md' }],
			reader: createMemoryByteReader(files),
		});

		// Missing payload file
		expect(() => createPackageZip({ manifest, files: {} })).toThrow(/Missing payload file/);

		// Extra unlisted payload file
		expect(() =>
			createPackageZip({
				manifest,
				files: { ...files, 'Frameworks/EXTRA.md': utf8EncodeBytes('extra') },
			}),
		).toThrow(/Extra unlisted payload file/);

		// Including manifest inside payload files
		expect(() =>
			createPackageZip({
				manifest,
				files: { ...files, [PACKAGE_MANIFEST_FILENAME]: canonicalJsonBytes(manifest) },
			}),
		).toThrow(/reserved manifest or detached signature/i);

		// Supplying signatureBytes when manifest is unsigned
		expect(() =>
			createPackageZip({
				manifest,
				files,
				signatureBytes: new Uint8Array(64),
			}),
		).toThrow(/manifest.signature is not declared/i);

		// Omitting signatureBytes when manifest is signed
		const kp = await generateEd25519KeyPair();
		const signed = await signPackageManifest({
			manifest,
			signer: new Ed25519Signer(),
			key: kp.handle,
		});
		expect(() => createPackageZip({ manifest: signed.manifest, files })).toThrow(/signatureBytes were not provided/i);
		kp.dispose();
	});

	it('handles prototype-property payload filenames like __proto__ and constructor safely in ZIP round trips', async () => {
		const protoBytes = utf8EncodeBytes('# Proto payload\n');
		const ctorBytes = utf8EncodeBytes('# Constructor payload\n');
		const files = new Map<string, Uint8Array>([
			['__proto__', protoBytes],
			['constructor', ctorBytes],
		]);

		const manifest = await buildPackageManifest({
			package_id: 'proto-safe-zip-test',
			package_version: '1.0.0',
			package_kind: 'release',
			created_at: '2026-12-10T18:20:00.000Z',
			title: 'Prototype-Safe ZIP Test',
			artifacts: [
				{ role: 'asset', path: '__proto__' },
				{ role: 'asset', path: 'constructor' },
			],
			reader: createMemoryByteReader(files),
		});

		const zipBytes = createPackageZip({ manifest, files });
		const verified = await verifyPackageZip({ zipBytes });
		expect(verified.report.inventory_intact).toBe(true);
		expect(verified.report.errors).toEqual([]);
		expect(await verified.reader!.readBytes('__proto__')).toEqual(protoBytes);
		expect(await verified.reader!.readBytes('constructor')).toEqual(ctorBytes);
	});
});
