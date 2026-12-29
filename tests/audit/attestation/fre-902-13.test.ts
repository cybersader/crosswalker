/**
 * fre-902-13.test.ts — Tests for FRE 902(13) certification draft generation,
 * tamper/invalid-signature refusal, honest unsigned vs signed labeling, and
 * strict separation of machine-verified vs blank human-attested fields.
 */

import { webcrypto } from 'node:crypto';
import {
	serializeExecutionRecord,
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
	buildFre90213CertificationDraftFromReader,
	formatSignerTrustVerdict,
	generateEd25519KeyPair,
	renderFre90213DraftMarkdown,
	renderFre90213DraftPlainText,
	signPackageManifest,
} from '../../../src/audit/attestation';
import { PackageInspectorModal } from '../../../src/audit/ui/package-inspector-modal';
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
		const execBytes = utf8EncodeBytes(serializeExecutionRecord(execRecord));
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
		expect(draft1.machine_verified.verification.signer_trust_status).toBe('not_applicable');
		expect(draft1.markdown).toContain('UNSIGNED PACKAGE');
		expect(draft1.plain_text).toContain('UNSIGNED PACKAGE');
		expect(draft1.markdown).toContain('- **Signer Trusted:** Not applicable. This package is not signed, so there is no signer to trust.');
		expect(draft1.plain_text).toContain('  Signer Trusted: Not applicable. This package is not signed, so there is no signer to trust.');
		expect(draft1.markdown).not.toContain('not_applicable');
		expect(draft1.plain_text).not.toContain('not_applicable');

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
		expect(draft.machine_verified.verified_execution_ids).toEqual([]);
		expect(draft.machine_verified.executions).toEqual([]);
		expect(draft.machine_verified.input_digests).toEqual([]);
		expect(draft.unverified_external_executions.execution_ids).toEqual([otherExec.execution_id]);
		expect(draft.markdown).toContain('Referenced Execution Records Not Supplied');
		expect(draft.markdown).toContain('Supplemental Unverified External Execution Records');

		expect(() =>
			buildFre90213CertificationDraft({
				manifest,
				verification,
				executions: [otherExec],
				requireAllReferencedExecutions: true,
			}),
		).toThrow(/Missing package-verified Execution Record/i);
	});

	it('refuses modified execution records that diverge from verified package bytes and binds via reader', async () => {
		const { execRecord, reader, manifest } = await buildSampleArtifacts();
		const kp = await generateEd25519KeyPair({ keyId: 'pinned-signer' });
		const signer = new Ed25519Signer();
		const verifier = new PackageVerifier();

		const signed = await signPackageManifest({
			manifest,
			signer,
			key: kp.handle,
		});
		const trustedVerification = await verifier.verifyPackage({
			manifest: signed.manifest,
			reader,
			signatureBytes: signed.signatureBytes,
			publicKey: kp.publicKey,
			trustAnchor: new PinnedKeyTrustAnchor([kp.publicKey]),
		});

		// Adversarial repro: keep original execution_id, fabricate an input digest.
		const fabricatedRecord: ExecutionRecord = JSON.parse(JSON.stringify(execRecord)) as ExecutionRecord;
		fabricatedRecord.inputs[0].sha256 = 'sha256-ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff';

		expect(() =>
			buildFre90213CertificationDraft({
				manifest: signed.manifest,
				verification: trustedVerification,
				executions: [fabricatedRecord],
				requireAllReferencedExecutions: true,
			}),
		).toThrow(/does not match verified artifact/i);

		// Carrier-verified helper supports non-canonical pretty-printed JSON staged inside the package.
		const prettyExecBytes = utf8EncodeBytes(JSON.stringify(execRecord, null, 2));
		const prettyReader = createMemoryByteReader({
			'Frameworks/NIST-mini/AC/AC-2.md': utf8EncodeBytes('# AC-2\n'),
			[`_crosswalker/executions/${execRecord.execution_id}.json`]: prettyExecBytes,
		});
		const prettyManifest = await buildPackageManifest({
			package_id: 'pretty-json-audit',
			package_version: '1.0.0',
			package_kind: 'audit-snapshot',
			created_at: '2026-12-10T18:20:00.000Z',
			title: 'Pretty JSON Receipt Snapshot',
			artifacts: [
				{ role: 'concept-note', path: 'Frameworks/NIST-mini/AC/AC-2.md' },
				{
					role: 'execution-record',
					path: `_crosswalker/executions/${execRecord.execution_id}.json`,
					identity: execRecord.execution_id,
				},
			],
			executions: [execRecord.execution_id],
			reader: prettyReader,
		});
		const prettyVerification = await verifier.verifyPackage({ manifest: prettyManifest, reader: prettyReader });
		const readerDraft = await buildFre90213CertificationDraftFromReader({
			manifest: prettyManifest,
			verification: prettyVerification,
			reader: prettyReader,
			requireAllReferencedExecutions: true,
		});
		expect(readerDraft.machine_verified.verified_execution_ids).toEqual([execRecord.execution_id]);
		expect(readerDraft.machine_verified.input_digests[0].sha256).toBe(execRecord.inputs[0].sha256);
		expect(readerDraft.unverified_external_executions.execution_ids).toEqual([]);

		// Even if an execution ID is referenced in manifest.executions WITHOUT a bundled execution-record
		// artifact, an externally supplied record never enters machine_verified.
		const releaseOnlyReader = createMemoryByteReader({
			'Frameworks/NIST-mini/AC/AC-2.md': utf8EncodeBytes('# AC-2\n'),
		});
		const releaseOnlyManifest = await buildPackageManifest({
			package_id: 'release-no-bundled-exec',
			package_version: '1.0.0',
			package_kind: 'release',
			created_at: '2026-12-10T18:20:00.000Z',
			title: 'Release Without Bundled Receipt',
			artifacts: [{ role: 'concept-note', path: 'Frameworks/NIST-mini/AC/AC-2.md' }],
			executions: [execRecord.execution_id],
			reader: releaseOnlyReader,
		});
		const releaseOnlyVerification = await verifier.verifyPackage({
			manifest: releaseOnlyManifest,
			reader: releaseOnlyReader,
		});
		const externalDraft = buildFre90213CertificationDraft({
			manifest: releaseOnlyManifest,
			verification: releaseOnlyVerification,
			executions: [fabricatedRecord],
		});
		expect(externalDraft.machine_verified.verified_execution_ids).toEqual([]);
		expect(externalDraft.machine_verified.executions).toEqual([]);
		expect(externalDraft.machine_verified.input_digests).toEqual([]);
		expect(externalDraft.machine_verified.missing_execution_ids).toEqual([execRecord.execution_id]);
		expect(externalDraft.unverified_external_executions.execution_ids).toEqual([execRecord.execution_id]);
		expect(externalDraft.plain_text).toContain('UNVERIFIED EXTERNAL RECORDS');

		expect(() =>
			buildFre90213CertificationDraft({
				manifest: releaseOnlyManifest,
				verification: releaseOnlyVerification,
				executions: [fabricatedRecord],
				requireAllReferencedExecutions: true,
			}),
		).toThrow(/Missing package-verified Execution Record/i);

		kp.dispose();
	});

	it('formats each signer trust outcome in plain language in both draft text and PackageInspectorModal', () => {
		const cases: Array<{
			report: PackageVerificationReport;
			expected: string;
		}> = [
			{
				report: {
					inventory_intact: true, inventory_status: 'intact',
					signature_valid: false, signature_status: 'unsigned',
					signer_trusted: false, signer_trust_status: 'not_applicable',
					errors: [], warnings: [],
				},
				expected: 'Not applicable. This package is not signed, so there is no signer to trust.',
			},
			{
				report: {
					inventory_intact: true, inventory_status: 'intact',
					signature_valid: false, signature_status: 'invalid',
					signer_trusted: false, signer_trust_status: 'not_applicable',
					errors: [], warnings: [],
				},
				expected: 'Not applicable. The signature could not be verified, so signer trust was not checked.',
			},
			{
				report: {
					inventory_intact: true, inventory_status: 'intact',
					signature_valid: true, signature_status: 'valid',
					signer_trusted: true, signer_trust_status: 'trusted',
					errors: [], warnings: [],
				},
				expected: 'Yes. The signer key matched a trusted fingerprint.',
			},
			{
				report: {
					inventory_intact: true, inventory_status: 'intact',
					signature_valid: true, signature_status: 'valid',
					signer_trusted: false, signer_trust_status: 'untrusted',
					errors: [], warnings: [],
				},
				expected: 'No. The signer key is not in the trusted key list.',
			},
			{
				report: {
					inventory_intact: true, inventory_status: 'intact',
					signature_valid: true, signature_status: 'valid',
					signer_trusted: false, signer_trust_status: 'unknown',
					errors: [], warnings: [],
				},
				expected: 'Not checked. No trusted key fingerprints were supplied.',
			},
		];

		const makeEl = (tag: string, opts?: { text?: string; cls?: string }) => {
			const el = {
				tag, cls: opts?.cls ?? '', text: opts?.text ?? '', children: [] as any[],
				createDiv(o?: any) { const c = makeEl('div', o); el.children.push(c); return c; },
				createSpan(o?: any) { const c = makeEl('span', o); el.children.push(c); return c; },
				createEl(t: string, o?: any) { const c = makeEl(t, o); el.children.push(c); return c; },
				setText(t: string) { el.text = t; },
				addClass(c: string) { el.cls += ` ${c}`; },
			};
			return el;
		};

		const seen = new Set<string>();
		for (const { report, expected } of cases) {
			const formatted = formatSignerTrustVerdict(report);
			expect(formatted).toBe(expected);
			expect(formatted).not.toMatch(/not_applicable|No \(|false \(/);
			seen.add(formatted);

			const root = makeEl('div');
			const modal = Object.create(PackageInspectorModal.prototype);
			modal.renderVerificationResults(root, { report, manifest: null, reader: null });
			const axesDiv = root.children.find((c: any) => c.cls === 'crosswalker-audit-axes');
			const signerRow = axesDiv.children.find((r: any) => r.children[0].text === 'Signer trusted');
			expect(signerRow.children[1].text).toBe(expected);
		}
		expect(seen.size).toBe(cases.length);
	});
});
