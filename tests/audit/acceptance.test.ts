/** @jest-environment node */
/**
 * End-to-end v0.1.8 Acceptance Tests:
 * 1. Full artifact chain: bound import -> unchanged replay (0 note writes, 1 receipt)
 *    -> buildPackageManifest (audit-snapshot) -> Ed25519 sign -> createPackageZip
 *    -> verifyPackageZip (all 3 axes true) -> 1-byte tamper in payload / manifest / sig
 *    -> FRE 902(13) draft succeeds on intact and refuses every tampered variant.
 * 2. CLI/UI parity: `cw package verify --json` and browser `verifyPackageZip`
 *    return identical 3-axis verdicts across unsigned, signed-untrusted,
 *    signed-trusted, and tampered ZIP archives.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { unzipSync, zipSync, type Zippable } from 'fflate';
import { runCli } from '../../cli/crosswalker';
import {
	canonicalJsonBytes,
	DEFAULT_EXECUTIONS_DIR,
	PACKAGE_MANIFEST_FILENAME,
	PACKAGE_MANIFEST_SIGNATURE_FILENAME,
	utf8EncodeBytes,
	type ExecutionId,
} from '../../src/audit/contracts';
import {
	buildFre90213CertificationDraftFromReader,
	createPublicKeyDescriptor,
	Ed25519Signer,
	generateEd25519KeyPair,
	PinnedKeyTrustAnchor,
	signPackageManifest,
} from '../../src/audit/attestation';
import {
	buildPackageManifest,
	createMemoryByteReader,
	createPackageZip,
	verifyPackageZip,
	type PackageArtifactInput,
} from '../../src/audit/package';
import { FsExecutionStore } from '../../tools/lib/audit-execution-store';
import { captureIo, installByteFile, readTree, REPO, tempDir } from '../cli/helpers';

installByteFile();

const SOURCE = path.join(REPO, 'tools/fixtures/synthetic/nist-mini.csv');
const DESTINATION = 'Frameworks/NIST-mini';

/** Rebuild a ZIP with 1 byte flipped in `targetEntry` to simulate tampering. */
function tamperZipEntryByte(zipBytes: Uint8Array, targetEntry: string): Uint8Array {
	const unzipped = unzipSync(zipBytes);
	const original = unzipped[targetEntry];
	if (!original || original.byteLength === 0) {
		throw new Error(`Entry "${targetEntry}" not found in ZIP for tampering.`);
	}
	const mutated = new Uint8Array(original);
	// Flip a non-whitespace byte near the middle so JSON/payload changes cleanly.
	const idx = Math.min(Math.floor(mutated.byteLength / 2), mutated.byteLength - 1);
	mutated[idx] = mutated[idx] ^ 0x01;
	const entries = Object.create(null) as Zippable;
	for (const [k, v] of Object.entries(unzipped)) {
		entries[k] = [k === targetEntry ? mutated : v, { level: 0, mtime: new Date(2000, 0, 1) }];
	}
	const out = zipSync(entries, { level: 0, mtime: new Date(2000, 0, 1) }) as unknown as Uint8Array;
	return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

function bytesToHex(bytes: Uint8Array): string {
	return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

describe('v0.1.8 end-to-end artifact chain acceptance', () => {
	it('proves import -> unchanged replay (0 note writes, 1 receipt) -> audit-snapshot -> sign -> verify -> 1-byte tamper rejection -> FRE 902(13)', async () => {
		const vault = tempDir('v018-chain');
		const store = FsExecutionStore.forVault(vault);

		// 1. Bound import (non-deterministic -> persists terminal Execution Record + durable audit event)
		const impIo = captureIo();
		const impCode = await runCli(
			['import', '--vault', vault, '--source', SOURCE, '--ontology', 'nist-mini', '--destination', DESTINATION],
			impIo.io,
		);
		expect(impCode).toBe(0);
		expect(impIo.err.filter((l) => !l.startsWith('warning:'))).toEqual([]);

		const setIdMatch = /Set id: (iset-[a-z0-9]{6})\./.exec(impIo.out.join('\n'));
		expect(setIdMatch).not.toBeNull();
		const setId = setIdMatch![1];

		const runsAfterImport = await store.list();
		expect(runsAfterImport).toHaveLength(1);
		const importExecId = runsAfterImport[0].execution_id;
		const importRecord = await store.get(importExecId);
		expect(importRecord).not.toBeNull();
		expect(importRecord!.operation).toBe('import');
		expect(importRecord!.status).toBe('succeeded');
		expect(importRecord!.outputs.state).toBe('recorded');

		// Capture every Markdown note before unchanged replay.
		const notesBefore = new Map(
			[...readTree(vault).entries()].filter(([p]) => p.endsWith('.md')),
		);
		expect(notesBefore.size).toBeGreaterThan(0);

		// 2. Unchanged replay -> ZERO note writes, 1 new terminal receipt!
		const replayIo = captureIo();
		const replayCode = await runCli(
			['replay', '--vault', vault, '--set', setId, '--source', SOURCE],
			replayIo.io,
		);
		expect(replayCode).toBe(0);
		expect(replayIo.out.join('\n')).toContain('0 created, 0 updated');

		const notesAfter = new Map(
			[...readTree(vault).entries()].filter(([p]) => p.endsWith('.md')),
		);
		expect([...notesAfter.keys()].sort()).toEqual([...notesBefore.keys()].sort());
		for (const [notePath, beforeBytes] of notesBefore) {
			expect(notesAfter.get(notePath)?.equals(beforeBytes)).toBe(true);
		}

		const runsAfterReplay = await store.list();
		expect(runsAfterReplay).toHaveLength(2);
		const replaySummary = runsAfterReplay.find((r) => r.execution_id !== importExecId)!;
		const replayRecord = await store.get(replaySummary.execution_id);
		expect(replayRecord).not.toBeNull();
		expect(replayRecord!.operation).toBe('replay');
		expect(replayRecord!.status).toBe('succeeded');
		expect(replayRecord!.outputs.state).toBe('recorded');
		if (replayRecord!.outputs.state === 'recorded') {
			expect(replayRecord!.outputs.items.every((item) => item.action === 'kept')).toBe(true);
		}

		// 3. Stage notes + both Execution Records into an `audit-snapshot` package manifest
		const staged = new Map<string, Uint8Array>();
		const artifactInputs: PackageArtifactInput[] = [];
		const sampleNotePath = [...notesAfter.keys()].sort()[0];
		for (const [notePath, buf] of notesAfter.entries()) {
			staged.set(notePath, new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
			artifactInputs.push({ role: 'concept-note', path: notePath, media_type: 'text/markdown' });
		}
		const execIds: ExecutionId[] = [importExecId, replaySummary.execution_id];
		for (const execId of execIds) {
			const relPath = `${DEFAULT_EXECUTIONS_DIR}/${execId}.json`;
			const raw = fs.readFileSync(store.absolutePathFor(execId));
			staged.set(relPath, new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
			artifactInputs.push({
				role: 'execution-record',
				path: relPath,
				media_type: 'application/json',
				identity: execId,
			});
		}

		const unsignedManifest = await buildPackageManifest({
			package_id: 'nist-mini-audit-snapshot',
			package_version: '1.0.0',
			package_kind: 'audit-snapshot',
			title: 'NIST Mini Audit Snapshot',
			artifacts: artifactInputs,
			reader: createMemoryByteReader(staged),
			executions: execIds,
		});

		// 4. Sign with ephemeral Ed25519 keypair and pack deterministic ZIP
		const keyPair = await generateEd25519KeyPair({ keyId: 'acceptance-key-1' });
		const signer = new Ed25519Signer();
		let signedManifest;
		let signatureBytes: Uint8Array;
		try {
			const signed = await signPackageManifest({
				manifest: unsignedManifest,
				signer,
				key: keyPair.handle,
			});
			signedManifest = signed.manifest;
			signatureBytes = signed.signatureBytes;
		} finally {
			keyPair.dispose();
		}

		const signedZip = createPackageZip({
			manifest: signedManifest,
			files: staged,
			signatureBytes,
		});

		// 5. Verify intact signed + trusted ZIP -> all 3 axes true
		const trustAnchor = new PinnedKeyTrustAnchor([keyPair.publicKey.public_key_fingerprint]);
		const intact = await verifyPackageZip({
			zipBytes: signedZip,
			publicKey: keyPair.publicKey,
			trustAnchor,
		});
		expect(intact.report.inventory_intact).toBe(true);
		expect(intact.report.signature_valid).toBe(true);
		expect(intact.report.signer_trusted).toBe(true);
		expect(intact.report.errors).toEqual([]);

		// 6. Flip 1 byte in a payload artifact -> inventory_intact: false
		const tamperedPayloadZip = tamperZipEntryByte(signedZip, sampleNotePath);
		const tamperedPayload = await verifyPackageZip({
			zipBytes: tamperedPayloadZip,
			publicKey: keyPair.publicKey,
			trustAnchor,
		});
		expect(tamperedPayload.report.inventory_intact).toBe(false);

		// 7. Flip 1 byte in package-manifest.json -> signature_valid: false
		const tamperedManifestZip = tamperZipEntryByte(signedZip, PACKAGE_MANIFEST_FILENAME);
		const tamperedManifest = await verifyPackageZip({
			zipBytes: tamperedManifestZip,
			publicKey: keyPair.publicKey,
			trustAnchor,
		});
		expect(tamperedManifest.report.signature_valid).toBe(false);

		// 8. Flip 1 byte in package-manifest.json.sig -> signature_valid: false
		const tamperedSigZip = tamperZipEntryByte(signedZip, PACKAGE_MANIFEST_SIGNATURE_FILENAME);
		const tamperedSig = await verifyPackageZip({
			zipBytes: tamperedSigZip,
			publicKey: keyPair.publicKey,
			trustAnchor,
		});
		expect(tamperedSig.report.inventory_intact).toBe(true);
		expect(tamperedSig.report.signature_valid).toBe(false);
		expect(tamperedSig.report.signer_trusted).toBe(false);

		// 9. FRE 902(13) draft succeeds on intact and refuses every tampered variant
		const draft = await buildFre90213CertificationDraftFromReader({
			manifest: intact.manifest!,
			verification: intact.report,
			reader: intact.reader!,
		});
		expect(draft.machine_verified.verified_execution_ids).toEqual([...execIds].sort());
		expect(draft.machine_verified.verification.attestation_posture).toBe('signed_and_trusted');
		expect(draft.human_attested.qualified_person_name).toBe('');
		expect(draft.human_attested.human_review_required).toBe(true);
		expect(draft.markdown).toContain('FRE 902(13)');

		await expect(
			buildFre90213CertificationDraftFromReader({
				manifest: tamperedPayload.manifest!,
				verification: tamperedPayload.report,
				reader: tamperedPayload.reader!,
			}),
		).rejects.toThrow(/tampered|corrupted|inventory_intact/i);

		await expect(
			buildFre90213CertificationDraftFromReader({
				manifest: tamperedSig.manifest!,
				verification: tamperedSig.report,
				reader: tamperedSig.reader!,
			}),
		).rejects.toThrow(/signature/i);
	}, 60000);
});

describe('CLI vs browser verifyPackageZip 3-axis parity', () => {
	it('reports identical 3-axis verdicts for unsigned, signed-untrusted, signed-trusted, and tampered ZIPs', async () => {
		const work = tempDir('v018-parity');
		const payload = utf8EncodeBytes('# Sample note\nBody text.\n');
		const files = new Map<string, Uint8Array>([['Notes/sample.md', payload]]);
		const baseManifest = await buildPackageManifest({
			package_id: 'parity-check-pkg',
			package_version: '0.1.0',
			package_kind: 'release',
			title: 'Parity Check Package',
			artifacts: [{ role: 'documentation', path: 'Notes/sample.md', media_type: 'text/markdown' }],
			reader: createMemoryByteReader(files),
		});

		// Unsigned ZIP
		const unsignedZipBytes = createPackageZip({ manifest: baseManifest, files });
		const unsignedZipPath = path.join(work, 'unsigned.zip');
		fs.writeFileSync(unsignedZipPath, unsignedZipBytes);

		// Signed ZIP
		const keyPair = await generateEd25519KeyPair({ keyId: 'parity-key' });
		const pubKeyHexPath = path.join(work, 'pub.hex');
		fs.writeFileSync(pubKeyHexPath, bytesToHex(keyPair.publicKey.public_key_bytes), 'utf8');
		const signed = await signPackageManifest({
			manifest: baseManifest,
			signer: new Ed25519Signer(),
			key: keyPair.handle,
		});
		keyPair.dispose();

		const signedZipBytes = createPackageZip({
			manifest: signed.manifest,
			files,
			signatureBytes: signed.signatureBytes,
		});
		const signedZipPath = path.join(work, 'signed.zip');
		fs.writeFileSync(signedZipPath, signedZipBytes);

		// Tampered ZIP (1 byte flipped in payload)
		const tamperedZipBytes = tamperZipEntryByte(signedZipBytes, 'Notes/sample.md');
		const tamperedZipPath = path.join(work, 'tampered.zip');
		fs.writeFileSync(tamperedZipPath, tamperedZipBytes);

		// Tampered signature ZIP
		const badSigZipBytes = tamperZipEntryByte(signedZipBytes, PACKAGE_MANIFEST_SIGNATURE_FILENAME);
		const badSigZipPath = path.join(work, 'bad-sig.zip');
		fs.writeFileSync(badSigZipPath, badSigZipBytes);

		// Helper to compare CLI JSON output and browser verifyPackageZip output
		const assertParity = async (
			cliArgs: string[],
			expectedExitCode: number,
			browserOpts: Parameters<typeof verifyPackageZip>[0],
		) => {
			const io = captureIo();
			const code = await runCli(['package', 'verify', ...cliArgs, '--json'], io.io);
			expect(code).toBe(expectedExitCode);
			const cliReport = JSON.parse(io.out.join('\n')) as Record<string, unknown>;
			const browserReport = (await verifyPackageZip(browserOpts)).report;

			expect({
				inventory_intact: cliReport.inventory_intact,
				signature_valid: cliReport.signature_valid,
				signer_trusted: cliReport.signer_trusted,
				inventory_status: cliReport.inventory_status,
				signature_status: cliReport.signature_status,
				signer_trust_status: cliReport.signer_trust_status,
			}).toEqual({
				inventory_intact: browserReport.inventory_intact,
				signature_valid: browserReport.signature_valid,
				signer_trusted: browserReport.signer_trusted,
				inventory_status: browserReport.inventory_status,
				signature_status: browserReport.signature_status,
				signer_trust_status: browserReport.signer_trust_status,
			});
			return browserReport;
		};

		const pubDesc = createPublicKeyDescriptor(keyPair.publicKey.public_key_bytes);
		const wrongTrust = new PinnedKeyTrustAnchor(['sha256-' + '0'.repeat(64)]);
		const rightTrust = new PinnedKeyTrustAnchor([pubDesc.public_key_fingerprint]);

		// Case 1: Unsigned intact
		const r1 = await assertParity([unsignedZipPath], 0, { zipBytes: unsignedZipBytes });
		expect(r1).toMatchObject({ inventory_intact: true, signature_valid: false, signer_trusted: false, signature_status: 'unsigned' });

		// Case 2: Signed, valid signature, untrusted signer
		const r2 = await assertParity(
			[signedZipPath, '--public-key', pubKeyHexPath, '--trust-fingerprint', 'sha256-' + '0'.repeat(64)],
			0,
			{ zipBytes: signedZipBytes, publicKey: pubDesc, trustAnchor: wrongTrust },
		);
		expect(r2).toMatchObject({ inventory_intact: true, signature_valid: true, signer_trusted: false, signer_trust_status: 'untrusted' });

		// Case 3: Signed, valid signature, trusted signer
		const r3 = await assertParity(
			[signedZipPath, '--public-key', pubKeyHexPath, '--trust-fingerprint', pubDesc.public_key_fingerprint],
			0,
			{ zipBytes: signedZipBytes, publicKey: pubDesc, trustAnchor: rightTrust },
		);
		expect(r3).toMatchObject({ inventory_intact: true, signature_valid: true, signer_trusted: true, signer_trust_status: 'trusted' });

		// Case 4: Tampered payload
		const r4 = await assertParity(
			[tamperedZipPath, '--public-key', pubKeyHexPath, '--trust-fingerprint', pubDesc.public_key_fingerprint],
			1,
			{ zipBytes: tamperedZipBytes, publicKey: pubDesc, trustAnchor: rightTrust },
		);
		expect(r4.inventory_intact).toBe(false);

		// Case 5: Tampered signature
		const r5 = await assertParity(
			[badSigZipPath, '--public-key', pubKeyHexPath, '--trust-fingerprint', pubDesc.public_key_fingerprint],
			1,
			{ zipBytes: badSigZipBytes, publicKey: pubDesc, trustAnchor: rightTrust },
		);
		expect(r5).toMatchObject({ inventory_intact: true, signature_valid: false, signer_trusted: false });
	});
});
