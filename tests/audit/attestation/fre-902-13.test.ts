/**
 * fre-902-13.test.ts — Tests for FRE 902(13) certification draft generation,
 * tamper/invalid-signature refusal, honest unsigned vs signed labeling, and
 * strict separation of machine-verified vs blank human-attested fields.
 */

import { webcrypto } from 'node:crypto';
import {
	sha256CanonicalJson,
	utf8EncodeBytes,
	type ExecutionRecord,
	type PackageVerificationReport,
} from '../../../src/audit/contracts';
import {
	Ed25519Signer,
	NoTrustAnchor,
	PinnedKeyTrustAnchor,
	buildFre90213CertificationDraft,
	generateEd25519KeyPair,
	renderFre90213DraftMarkdown,
	renderFre90213DraftPlainText,
	signPackageManifest,
} from '../../../src/audit/attestation';
import {
	PackageVerifier,
	buildPackageManifest,
	createMemoryByteReader,
} from '../../../src/audit/package';

import importSucceededFixture from '../fixtures/execution-import-succeeded.json';
import stackChildFixture from '../fixtures/execution-stack-child.json';

if (!globalThis.crypto?.subtle) {
	Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
}

const MIDDLE_DOT_RE = /[·•∙]/;

describe('FRE 902(13) certification draft builder', () => {
	async function buildSampleArtifacts() {
		const execRecord = importSucceededFixture as unknown as ExecutionRecord;
		const noteBytes = utf8EncodeBytes('---\ncurie: nist:AC-2\n---\n# Account Management\n');
		const execBytes = utf8EncodeBytes(JSON.stringify(execRecord));
		const reader = createMemoryByteReader({
			'Frameworks/NIST-mini/AC/AC-2.md': noteBytes,
			[`_crosswalker/executions/${execRecord.execution_id}.json`]: execBytes,
		});

		const manifest = await buildPackageManifest({
			package_id: 'nist-mini-audit-2026-12',
			package_version: '2026.12.10',
			package_kind: 'audit-snapshot',
			created_at: '2026-12-10T18:20:00.000Z',
			title: 'NIST Mini Audit Snapshot',
			publisher: 'Example GRC Team',
			license: 'CC0-1.0',
			artifacts: [
				{
					role: 'concept-note',
					path: 'Frameworks/NIST-mini/AC/AC-2.md',
					curie: 'nist:AC-2',
					execution_id: execRecord.execution_id,
				},
				{
					role: 'execution-record',
					path: `_crosswalker/executions/${execRecord.execution_id}.json`,
					identity: execRecord.execution_id,
				},
			],
			executions: [execRecord.execution_id],
			reader,
		});

		return { execRecord, reader, manifest };
	}

	it('generates deterministic draft with blank human fields and honest unsigned labeling', async () => {
		const { execRecord, reader, manifest } = await buildSampleArtifacts();
		const verifier = new PackageVerifier();
		const verification = await verifier.verifyPackage({ manifest, reader });

		const draft1 = buildFre90213CertificationDraft({
			manifest,
			verification,
			executions: [execRecord],
		});
		const draft2 = buildFre90213CertificationDraft({
			manifest,
			verification,
			executions: [execRecord],
		});

		expect(draft1).toEqual(draft2);
		expect(draft1.markdown).toBe(renderFre90213DraftMarkdown(draft1));
		expect(draft1.plain_text).toBe(renderFre90213DraftPlainText(draft1));
		expect(draft1.markdown).not.toMatch(MIDDLE_DOT_RE);
		expect(draft1.plain_text).not.toMatch(MIDDLE_DOT_RE);

		// Machine-verified evidence fields
		expect(draft1.machine_verified.package_id).toBe('nist-mini-audit-2026-12');
		expect(draft1.machine_verified.package_kind).toBe('audit-snapshot');
		expect(draft1.machine_verified.canonical_manifest_sha256).toBe(sha256CanonicalJson(manifest));
		expect(draft1.machine_verified.artifact_count).toBe(2);
		expect(draft1.machine_verified.referenced_execution_ids).toEqual([execRecord.execution_id]);
		expect(draft1.machine_verified.missing_execution_ids).toEqual([]);
		expect(draft1.machine_verified.recipe_digests).toEqual([
			{
				execution_id: execRecord.execution_id,
				recipe_id: execRecord.recipe!.id,
				recipe_document_digest: execRecord.recipe!.recipe_document_digest,
				source: execRecord.recipe!.source,
			},
		]);
		expect(draft1.machine_verified.input_digests[0].sha256).toBe(execRecord.inputs[0].sha256);

		// Honest unsigned posture
		expect(draft1.machine_verified.verification.attestation_posture).toBe('unsigned_integrity_only');
		expect(draft1.machine_verified.verification.inventory_intact).toBe(true);
		expect(draft1.machine_verified.verification.signature_valid).toBe(false);
		expect(draft1.machine_verified.verification.signer_trusted).toBe(false);
		expect(draft1.markdown).toContain('UNSIGNED PACKAGE');
		expect(draft1.plain_text).toContain('UNSIGNED PACKAGE');

		// Explicit blank human-attested fields (never fabricated by software)
		expect(draft1.human_attested.qualified_person_name).toBe('');
		expect(draft1.human_attested.title_and_organization).toBe('');
		expect(draft1.human_attested.certification_date).toBe('');
		expect(draft1.human_attested.human_review_required).toBe(true);
		expect(draft1.human_attested.human_signature_placeholder).toContain('SIGNATURE REQUIRED');
	});

	it('distinguishes signed-and-trusted from signed-untrusted/unknown packages', async () => {
		const { execRecord, reader, manifest } = await buildSampleArtifacts();
		const kp = await generateEd25519KeyPair({ keyId: 'audit-key-2026' });
		const signer = new Ed25519Signer();
		const verifier = new PackageVerifier();

		const signed = await signPackageManifest({
			manifest,
			signer,
			key: kp.handle,
			signedAt: '2026-12-10T18:25:00.000Z',
		});

		const trustedVerification = await verifier.verifyPackage({
			manifest: signed.manifest,
			reader,
			signatureBytes: signed.signatureBytes,
			publicKey: kp.publicKey,
			trustAnchor: new PinnedKeyTrustAnchor([kp.publicKey]),
		});
		const trustedDraft = buildFre90213CertificationDraft({
			manifest: signed.manifest,
			verification: trustedVerification,
			executions: [execRecord],
		});
		expect(trustedDraft.machine_verified.verification.attestation_posture).toBe('signed_and_trusted');
		expect(trustedDraft.machine_verified.verification.signature_metadata?.key_id).toBe('audit-key-2026');
		expect(trustedDraft.markdown).toContain('SIGNED PACKAGE (TRUSTED SIGNER)');
		expect(trustedDraft.human_attested.qualified_person_name).toBe('');

		const unknownVerification = await verifier.verifyPackage({
			manifest: signed.manifest,
			reader,
			signatureBytes: signed.signatureBytes,
			publicKey: kp.publicKey,
			trustAnchor: new NoTrustAnchor(),
		});
		const unknownDraft = buildFre90213CertificationDraft({
			manifest: signed.manifest,
			verification: unknownVerification,
			executions: [execRecord],
		});
		expect(unknownDraft.machine_verified.verification.attestation_posture).toBe('signed_untrusted_or_unknown');
		expect(unknownDraft.markdown).toContain('SIGNER TRUST NOT ESTABLISHED');

		kp.dispose();
	});

	it('refuses tampered packages, invalid signatures, and inconsistent reports', async () => {
		const { execRecord, reader, manifest } = await buildSampleArtifacts();

		const corruptedReport: PackageVerificationReport = {
			inventory_intact: false,
			signature_valid: false,
			signer_trusted: false,
			inventory_status: 'corrupted',
			signature_status: 'unsigned',
			signer_trust_status: 'not_applicable',
			errors: ['SHA-256 mismatch'],
			warnings: [],
		};
		expect(() =>
			buildFre90213CertificationDraft({
				manifest,
				verification: corruptedReport,
				executions: [execRecord],
			}),
		).toThrow(/tampered or corrupted/i);

		// Signed manifest with invalid signature must be refused
		const kp = await generateEd25519KeyPair();
		const signer = new Ed25519Signer();
		const signed = await signPackageManifest({ manifest, signer, key: kp.handle });
		const badSig = new Uint8Array(signed.signatureBytes);
		badSig[0] ^= 0xff;
		const verifier = new PackageVerifier();
		const invalidSigReport = await verifier.verifyPackage({
			manifest: signed.manifest,
			reader,
			signatureBytes: badSig,
			publicKey: kp.publicKey,
		});
		expect(invalidSigReport.inventory_intact).toBe(true);
		expect(invalidSigReport.signature_valid).toBe(false);
		expect(() =>
			buildFre90213CertificationDraft({
				manifest: signed.manifest,
				verification: invalidSigReport,
				executions: [execRecord],
			}),
		).toThrow(/invalid or unverified signature/i);

		// Unsigned manifest claiming signature_valid=true is rejected as inconsistent
		const inconsistentReport: PackageVerificationReport = {
			inventory_intact: true,
			signature_valid: true,
			signer_trusted: false,
			inventory_status: 'intact',
			signature_status: 'valid',
			signer_trust_status: 'unknown',
			errors: [],
			warnings: [],
		};
		expect(() =>
			buildFre90213CertificationDraft({
				manifest,
				verification: inconsistentReport,
				executions: [execRecord],
			}),
		).toThrow(/Inconsistent verification report/i);

		kp.dispose();
	});

	it('tracks missing referenced execution IDs and optionally enforces completeness', async () => {
		const { reader, manifest } = await buildSampleArtifacts();
		const verifier = new PackageVerifier();
		const verification = await verifier.verifyPackage({ manifest, reader });
		const otherExec = stackChildFixture as unknown as ExecutionRecord;

		const draft = buildFre90213CertificationDraft({
			manifest,
			verification,
			executions: [otherExec],
		});
		expect(draft.machine_verified.missing_execution_ids).toEqual(manifest.executions);
		expect(draft.markdown).toContain('Referenced Execution Records Not Supplied');

		expect(() =>
			buildFre90213CertificationDraft({
				manifest,
				verification,
				executions: [],
				requireAllReferencedExecutions: true,
			}),
		).toThrow(/Missing referenced Execution Record/i);
	});
});
