/**
 * contracts.test.ts — Unit tests for frozen v0.1.8 audit contracts,
 * canonical UTF-8 JSON codecs, safe-path validators, DI port semantics,
 * and additive Tier 1 `_crosswalker.execution_id` compatibility.
 */

import {
	CANONICAL_JSON_PROFILE,
	DEFAULT_EXECUTIONS_DIR,
	EXECUTION_RECORD_SCHEMA_VERSION,
	ExecutionAlreadyExistsError,
	PACKAGE_MANIFEST_FILENAME,
	PACKAGE_MANIFEST_SCHEMA_VERSION,
	PACKAGE_MANIFEST_SIGNATURE_FILENAME,
	assertSafeRelativePath,
	canonicalJsonBytes,
	canonicalJsonString,
	executionReceiptRelativePath,
	findDuplicatePaths,
	isExecutionRecord,
	isPackageManifest,
	isValidExecutionId,
	isValidSha256Digest,
	parseExecutionRecord,
	parsePackageManifest,
	serializeExecutionRecord,
	serializePackageManifest,
	sha256CanonicalJson,
	sha256DigestBytes,
	utf8EncodeBytes,
	validateExecutionRecord,
	validatePackageManifest,
	validateSafeRelativePath,
	type ExecutionId,
	type ExecutionRecord,
	type ExecutionStorePort,
	type PackageManifest,
	type PackageVerificationReport,
	type VerifierPort,
} from '../../src/audit/contracts';
import { initValidator, validateTier1Frontmatter } from '../../src/validation/validator';

import executionRecordSchema from '../../spec/execution-record.schema.json';
import packageManifestSchema from '../../spec/package-manifest.schema.json';

import importSucceededFixture from './fixtures/execution-import-succeeded.json';
import importPartialFixture from './fixtures/execution-import-partial.json';
import cancelledNotReachedFixture from './fixtures/execution-cancelled-not-reached.json';
import stackParentFixture from './fixtures/execution-stack-parent.json';
import stackChildFixture from './fixtures/execution-stack-child.json';
import releaseManifestFixture from './fixtures/package-manifest-release.json';
import auditSnapshotManifestFixture from './fixtures/package-manifest-audit-snapshot.json';

function clone<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

describe('Execution Record contract', () => {
	it('accepts all valid execution record fixture vectors', () => {
		const fixtures = [
			['import succeeded', importSucceededFixture],
			['partial failure with retained writes', importPartialFixture],
			['cancelled run with not_reached outputs', cancelledNotReachedFixture],
			['stack parent execution', stackParentFixture],
			['stack child execution', stackChildFixture],
		] as const;

		for (const [label, fixture] of fixtures) {
			const result = validateExecutionRecord(fixture);
			expect({ label, valid: result.valid, errors: result.errors }).toEqual({
				label,
				valid: true,
				errors: [],
			});
			expect(isExecutionRecord(fixture)).toBe(true);
		}
	});

	it('validates all examples embedded in spec/execution-record.schema.json', () => {
		expect(executionRecordSchema.examples.length).toBeGreaterThan(0);
		for (const example of executionRecordSchema.examples) {
			const result = validateExecutionRecord(example);
			expect(result.valid).toBe(true);
			expect(result.errors).toEqual([]);
		}
	});

	it('explicitly distinguishes outputs not_reached from recorded zero outputs', () => {
		const notReached = clone(cancelledNotReachedFixture);
		expect(validateExecutionRecord(notReached).valid).toBe(true);

		const recordedZero = clone(importSucceededFixture);
		recordedZero.outputs = { state: 'recorded', items: [] };
		expect(validateExecutionRecord(recordedZero).valid).toBe(true);

		const invalidNotReachedWithItems = clone(cancelledNotReachedFixture) as Record<string, unknown>;
		invalidNotReachedWithItems.outputs = { state: 'not_reached', items: [] };
		expect(validateExecutionRecord(invalidNotReachedWithItems).valid).toBe(false);

		const invalidRecordedWithoutItems = clone(importSucceededFixture) as Record<string, unknown>;
		invalidRecordedWithoutItems.outputs = { state: 'recorded' };
		expect(validateExecutionRecord(invalidRecordedWithoutItems).valid).toBe(false);
	});

	it('enforces sha256 presence on written outputs and absence on deleted outputs', () => {
		const missingHashOnCreated = clone(importSucceededFixture) as Record<string, unknown>;
		(missingHashOnCreated.outputs as { items: Array<Record<string, unknown>> }).items[0] = {
			path: 'Frameworks/NIST-mini/AC/AC-2.md',
			action: 'created',
		};
		expect(validateExecutionRecord(missingHashOnCreated).valid).toBe(false);

		const hashOnDeleted = clone(importPartialFixture) as Record<string, unknown>;
		(hashOnDeleted.outputs as { items: Array<Record<string, unknown>> }).items[1].sha256 =
			'sha256-1111111111111111111111111111111111111111111111111111111111111111';
		expect(validateExecutionRecord(hashOnDeleted).valid).toBe(false);
	});

	it('rejects recipe compatibility stamps instead of recipe_document_digest', () => {
		const withCompatHash = clone(importSucceededFixture) as Record<string, unknown>;
		withCompatHash.recipe = {
			id: 'nist-800-53-linked',
			hash: 'sha256-7f3c0e6b9a5d2f7c1e3a2c7e8b9d4f1c0e6b8a5d3f7c1e9b4a8d6f2c5e7b1a4d',
		};
		const result = validateExecutionRecord(withCompatHash);
		expect(result.valid).toBe(false);
		expect(result.errors.length).toBeGreaterThan(0);
	});

	it('rejects duplicate output paths, traversal paths, and absolute paths', () => {
		const dupOutputs = clone(importSucceededFixture);
		dupOutputs.outputs.items.push(clone(dupOutputs.outputs.items[0]));
		const dupResult = validateExecutionRecord(dupOutputs);
		expect(dupResult.valid).toBe(false);
		expect(dupResult.errors.some((e) => e.includes('duplicate output path'))).toBe(true);

		const traversal = clone(importSucceededFixture);
		traversal.outputs.items[0].path = '../outside/AC-2.md';
		expect(validateExecutionRecord(traversal).valid).toBe(false);

		const absolutePosix = clone(importSucceededFixture);
		absolutePosix.destination = '/var/vault/NIST-mini';
		expect(validateExecutionRecord(absolutePosix).valid).toBe(false);

		const absoluteDrive = clone(importSucceededFixture);
		absoluteDrive.destination = 'D:/vault/NIST-mini';
		expect(validateExecutionRecord(absoluteDrive).valid).toBe(false);
	});

	it('rejects missing required fields, invalid SHA-256 hex, and unknown enum values', () => {
		const missingExecId = clone(importSucceededFixture) as Record<string, unknown>;
		delete missingExecId.execution_id;
		expect(validateExecutionRecord(missingExecId).valid).toBe(false);

		const badOperation = clone(importSucceededFixture) as Record<string, unknown>;
		badOperation.operation = 'sync-remote';
		expect(validateExecutionRecord(badOperation).valid).toBe(false);

		const badStatus = clone(importSucceededFixture) as Record<string, unknown>;
		badStatus.status = 'running';
		expect(validateExecutionRecord(badStatus).valid).toBe(false);

		const badDigestCases = [
			'sha256:3a2c7e8b9d4f1c0e6b8a5d3f7c1e9b4a8d6f2c5e7b1a4d8f3c0e6b9a5d2f7c1e',
			'sha256-3A2C7E8B9D4F1C0E6B8A5D3F7C1E9B4A8D6F2C5E7B1A4D8F3C0E6B9A5D2F7C1E',
			'sha256-1234',
			'3a2c7e8b9d4f1c0e6b8a5d3f7c1e9b4a8d6f2c5e7b1a4d8f3c0e6b9a5d2f7c1e',
			'sha256-zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz',
		];
		for (const badDigest of badDigestCases) {
			const record = clone(importSucceededFixture);
			record.inputs[0].sha256 = badDigest;
			expect(validateExecutionRecord(record).valid).toBe(false);
			expect(isValidSha256Digest(badDigest)).toBe(false);
		}
	});

	it('rejects finished_at preceding started_at and inconsistent validation counts', () => {
		const invertedClock = clone(importSucceededFixture);
		invertedClock.started_at = '2026-12-10T18:05:00.000Z';
		invertedClock.finished_at = '2026-12-10T18:00:00.000Z';
		const clockResult = validateExecutionRecord(invertedClock);
		expect(clockResult.valid).toBe(false);
		expect(clockResult.errors.some((e) => e.includes('finished_at'))).toBe(true);

		const badCounts = clone(importSucceededFixture);
		badCounts.validation.checked_count = 1;
		badCounts.validation.passed_count = 1;
		badCounts.validation.failed_count = 1;
		const countsResult = validateExecutionRecord(badCounts);
		expect(countsResult.valid).toBe(false);
		expect(countsResult.errors.some((e) => e.includes('checked_count'))).toBe(true);
	});

	it('links stack child execution cleanly to stack parent execution', () => {
		expect(stackParentFixture.operation).toBe('stack-build');
		expect(stackParentFixture.write_policy.target_kind).toBe('isolated-zip');
		expect(stackParentFixture.write_policy.receipt_destination).toBe('separate-file');
		expect(stackChildFixture.parent_execution_id).toBe(stackParentFixture.execution_id);
		expect(stackChildFixture.mapping_set.membership_digest).toMatch(/^sha256-[a-f0-9]{64}$/);
		expect(stackChildFixture.mapping_set.content_digest).toMatch(/^sha256-[a-f0-9]{64}$/);
	});

	it('round-trips via serializeExecutionRecord and parseExecutionRecord', () => {
		const typed = importSucceededFixture as unknown as ExecutionRecord;
		const serialized = serializeExecutionRecord(typed);
		const parsed = parseExecutionRecord(serialized);
		expect(parsed.ok).toBe(true);
		if (parsed.ok) {
			expect(parsed.value.schema_version).toBe(EXECUTION_RECORD_SCHEMA_VERSION);
			expect(parsed.value).toEqual(typed);
		}

		expect(parseExecutionRecord('{not json').ok).toBe(false);
	});
});

describe('Package Manifest contract', () => {
	it('accepts valid release and audit-snapshot package manifest fixtures', () => {
		const releaseResult = validatePackageManifest(releaseManifestFixture);
		expect(releaseResult.valid).toBe(true);
		expect(releaseResult.errors).toEqual([]);
		expect(isPackageManifest(releaseManifestFixture)).toBe(true);

		const auditResult = validatePackageManifest(auditSnapshotManifestFixture);
		expect(auditResult.valid).toBe(true);
		expect(auditResult.errors).toEqual([]);
		expect(isPackageManifest(auditSnapshotManifestFixture)).toBe(true);
		expect(auditSnapshotManifestFixture.package_kind).toBe('audit-snapshot');
	});

	it('validates all examples embedded in spec/package-manifest.schema.json', () => {
		expect(packageManifestSchema.examples.length).toBeGreaterThan(0);
		for (const example of packageManifestSchema.examples) {
			const result = validatePackageManifest(example);
			expect(result.valid).toBe(true);
			expect(result.errors).toEqual([]);
		}
	});

	it('rejects path traversal, absolute paths, and duplicate artifact paths', () => {
		const badPaths = [
			'../escape.md',
			'Frameworks/../../escape.md',
			'./Frameworks/AC-2.md',
			'/etc/hosts',
			'D:/vault/note.md',
			'Frameworks\\NIST\\AC-2.md',
			'Frameworks/NIST//AC-2.md',
			'Frameworks/NIST/',
			'Frameworks/NIST./AC-2.md',
			'Frameworks/NIST /AC-2.md',
			'CON',
			'NUL.md',
			'Frameworks/aux.txt',
			'Frameworks/COM1/AC-2.md',
			'Frameworks/lpt9.json',
			'Frameworks/NUL .md',
			'Frameworks/a?.md',
			'Frameworks/a*b.md',
			'Frameworks/a<b.md',
			'Frameworks/a>b.md',
			'Frameworks/a|b.md',
			'Frameworks/a"b.md',
		];

		for (const badPath of badPaths) {
			const manifest = clone(releaseManifestFixture);
			manifest.artifacts[0].path = badPath;
			expect(validatePackageManifest(manifest).valid).toBe(false);
			expect(validateSafeRelativePath(badPath).valid).toBe(false);
		}

		// Legitimate filenames that share prefixes with Windows device names remain valid.
		for (const goodPath of [
			'Frameworks/controls.md',
			'Frameworks/con-1.md',
			'Frameworks/com10.md',
			'Frameworks/nullable/AC-2.md',
			'Frameworks/.hidden/v1.0/AC-2 (1).md',
		]) {
			expect(validateSafeRelativePath(goodPath).valid).toBe(true);
		}

		const duplicateArtifacts = clone(releaseManifestFixture);
		duplicateArtifacts.artifacts.push(clone(duplicateArtifacts.artifacts[0]));
		const dupResult = validatePackageManifest(duplicateArtifacts);
		expect(dupResult.valid).toBe(false);
		expect(dupResult.errors.some((e) => e.includes('duplicate artifact path'))).toBe(true);
	});

	it('rejects including the manifest or detached signature file in payload inventory', () => {
		const selfIncluded = clone(releaseManifestFixture);
		selfIncluded.artifacts.push({
			role: 'asset',
			path: PACKAGE_MANIFEST_FILENAME,
			sha256: 'sha256-1111111111111111111111111111111111111111111111111111111111111111',
		});
		const selfResult = validatePackageManifest(selfIncluded);
		expect(selfResult.valid).toBe(false);
		expect(selfResult.errors.some((e) => e.includes('excluded from payload inventory'))).toBe(true);

		const sigIncluded = clone(auditSnapshotManifestFixture);
		sigIncluded.artifacts.push({
			role: 'asset',
			path: PACKAGE_MANIFEST_SIGNATURE_FILENAME,
			sha256: 'sha256-2222222222222222222222222222222222222222222222222222222222222222',
		});
		const sigResult = validatePackageManifest(sigIncluded);
		expect(sigResult.valid).toBe(false);
		expect(sigResult.errors.some((e) => e.includes('excluded from payload inventory'))).toBe(true);

		const customSigIncluded = clone(auditSnapshotManifestFixture);
		customSigIncluded.signature.signature_path = 'attestations/release.sig';
		customSigIncluded.artifacts.push({
			role: 'asset',
			path: 'attestations/release.sig',
			sha256: 'sha256-3333333333333333333333333333333333333333333333333333333333333333',
		});
		const customSigResult = validatePackageManifest(customSigIncluded);
		expect(customSigResult.valid).toBe(false);
		expect(customSigResult.errors.some((e) => e.includes('excluded from payload inventory'))).toBe(true);

		const customManifestPathIncluded = clone(releaseManifestFixture);
		customManifestPathIncluded.artifacts.push({
			role: 'asset',
			path: 'bundle/manifest.json',
			sha256: 'sha256-4444444444444444444444444444444444444444444444444444444444444444',
		});
		const customManifestResult = validatePackageManifest(customManifestPathIncluded, {
			manifestPath: 'bundle/manifest.json',
		});
		expect(customManifestResult.valid).toBe(false);
	});

	it('rejects detached signature_path colliding with the default or custom manifest path', () => {
		const sameAsDefault = clone(auditSnapshotManifestFixture);
		sameAsDefault.signature.signature_path = PACKAGE_MANIFEST_FILENAME;
		const defaultCollision = validatePackageManifest(sameAsDefault);
		expect(defaultCollision.valid).toBe(false);
		expect(defaultCollision.errors.some((e) => e.includes('must not collide with the manifest path'))).toBe(true);

		const sameAsDefaultCaseInsensitive = clone(auditSnapshotManifestFixture);
		sameAsDefaultCaseInsensitive.signature.signature_path = 'Package-Manifest.json';
		expect(validatePackageManifest(sameAsDefaultCaseInsensitive).valid).toBe(false);

		const sameAsCustom = clone(auditSnapshotManifestFixture);
		sameAsCustom.signature.signature_path = 'bundle/manifest.json';
		const customCollision = validatePackageManifest(sameAsCustom, {
			manifestPath: 'bundle/manifest.json',
		});
		expect(customCollision.valid).toBe(false);
		expect(customCollision.errors.some((e) => e.includes('bundle/manifest.json'))).toBe(true);

		// A distinct custom manifest path with the default signature_path remains valid.
		const distinctCustom = clone(auditSnapshotManifestFixture);
		expect(validatePackageManifest(distinctCustom, { manifestPath: 'bundle/manifest.json' }).valid).toBe(true);
	});

	it('rejects missing required fields, invalid SHA-256 hex, and unknown enum values', () => {
		const missingTitle = clone(releaseManifestFixture) as Record<string, unknown>;
		delete missingTitle.title;
		expect(validatePackageManifest(missingTitle).valid).toBe(false);

		const badKind = clone(releaseManifestFixture) as Record<string, unknown>;
		badKind.package_kind = 'backup';
		expect(validatePackageManifest(badKind).valid).toBe(false);

		const badRole = clone(releaseManifestFixture) as Record<string, unknown>;
		(badRole.artifacts as Array<Record<string, unknown>>)[0].role = 'package-manifest';
		expect(validatePackageManifest(badRole).valid).toBe(false);

		const badAlgorithm = clone(auditSnapshotManifestFixture) as Record<string, unknown>;
		(badAlgorithm.signature as Record<string, unknown>).algorithm = 'rsa-sha1';
		expect(validatePackageManifest(badAlgorithm).valid).toBe(false);

		const badArtifactHash = clone(releaseManifestFixture);
		badArtifactHash.artifacts[0].sha256 = 'sha256-not-valid-hex';
		expect(validatePackageManifest(badArtifactHash).valid).toBe(false);
	});

	it('round-trips via serializePackageManifest and parsePackageManifest', () => {
		const typed = auditSnapshotManifestFixture as unknown as PackageManifest;
		const serialized = serializePackageManifest(typed);
		const parsed = parsePackageManifest(serialized);
		expect(parsed.ok).toBe(true);
		if (parsed.ok) {
			expect(parsed.value.schema_version).toBe(PACKAGE_MANIFEST_SCHEMA_VERSION);
			expect(parsed.value.signature?.canonicalization).toBe(CANONICAL_JSON_PROFILE);
			expect(parsed.value).toEqual(typed);
		}
	});
});

describe('Deterministic canonical UTF-8 JSON codec', () => {
	it('produces identical strings, bytes, and SHA-256 digests regardless of object key order', () => {
		const a = {
			z: 1,
			a: { second: true, first: 'alpha', nested: { b: 2, a: [3, 2, 1] } },
			m: null,
			omitted: undefined,
		};
		const b = {
			m: null,
			a: { nested: { a: [3, 2, 1], b: 2 }, first: 'alpha', second: true },
			z: 1,
		};

		expect(canonicalJsonString(a)).toBe(canonicalJsonString(b));
		expect(canonicalJsonString(a)).toBe('{"a":{"first":"alpha","nested":{"a":[3,2,1],"b":2},"second":true},"m":null,"z":1}');
		expect(Array.from(canonicalJsonBytes(a))).toEqual(Array.from(canonicalJsonBytes(b)));
		expect(sha256CanonicalJson(a)).toBe(sha256CanonicalJson(b));
		expect(isValidSha256Digest(sha256CanonicalJson(a))).toBe(true);
	});

	it('produces identical canonical bytes for reordered package manifests', () => {
		const manifestA = clone(auditSnapshotManifestFixture);
		const manifestB = {
			signature: {
				signed_at: manifestA.signature.signed_at,
				public_key_fingerprint: manifestA.signature.public_key_fingerprint,
				key_id: manifestA.signature.key_id,
				signature_path: manifestA.signature.signature_path,
				canonicalization: manifestA.signature.canonicalization,
				algorithm: manifestA.signature.algorithm,
			},
			executions: [...manifestA.executions],
			dependencies: [...manifestA.dependencies],
			artifacts: manifestA.artifacts.map((art) => ({
				sha256: art.sha256,
				path: art.path,
				role: art.role,
				...(art.curie ? { curie: art.curie } : {}),
				...(art.execution_id ? { execution_id: art.execution_id } : {}),
				...(art.media_type ? { media_type: art.media_type } : {}),
				...(art.identity ? { identity: art.identity } : {}),
			})),
			description: manifestA.description,
			title: manifestA.title,
			created_at: manifestA.created_at,
			package_kind: manifestA.package_kind,
			package_version: manifestA.package_version,
			package_id: manifestA.package_id,
			schema_version: manifestA.schema_version,
		};

		expect(canonicalJsonBytes(manifestA)).toEqual(canonicalJsonBytes(manifestB));
		expect(sha256CanonicalJson(manifestA)).toBe(sha256CanonicalJson(manifestB));
	});

	it('preserves array order, normalizes -0, encodes UTF-8 identically, and rejects non-JSON values', () => {
		expect(sha256CanonicalJson([1, 2])).not.toBe(sha256CanonicalJson([2, 1]));
		expect(canonicalJsonString(-0)).toBe('0');

		// Multi-byte UTF-8: Latin accented, CJK, and 4-byte emoji surrogate pair
		const unicodeText = '{"label":"café 日本語 🔒"}';
		const encoded = utf8EncodeBytes(unicodeText);
		expect(encoded).toEqual(new Uint8Array(Buffer.from(unicodeText, 'utf8')));
		expect(sha256DigestBytes(encoded)).toMatch(/^sha256-[a-f0-9]{64}$/);

		expect(() => canonicalJsonString(Number.NaN)).toThrow(TypeError);
		expect(() => canonicalJsonString(Number.POSITIVE_INFINITY)).toThrow(TypeError);
		expect(() => canonicalJsonString(undefined)).toThrow(TypeError);
		expect(() => canonicalJsonString([1, undefined])).toThrow(TypeError);

		const circular: Record<string, unknown> = {};
		circular.self = circular;
		expect(() => canonicalJsonString(circular)).toThrow(TypeError);
	});
});

describe('Path helpers and DI port contracts', () => {
	it('resolves default receipt paths and validates execution IDs and duplicates', () => {
		const id: ExecutionId = 'exec-019b0a12-4c7d-7a8e-9f10-2b3c4d5e6f70';
		expect(isValidExecutionId(id)).toBe(true);
		expect(executionReceiptRelativePath(id)).toBe(`${DEFAULT_EXECUTIONS_DIR}/${id}.json`);
		expect(() => executionReceiptRelativePath('bad-id' as ExecutionId)).toThrow();
		expect(() => assertSafeRelativePath('../bad')).toThrow();
		expect(findDuplicatePaths(['a.md', 'b.md', 'a.md', 'c.md', 'b.md'])).toEqual(['a.md', 'b.md']);
	});

	it('supports create-once ExecutionStorePort semantics and 3 separate VerifierPort trust verdicts', async () => {
		const storeMap = new Map<ExecutionId, ExecutionRecord>();
		const store: ExecutionStorePort = {
			async createOnce(record) {
				if (storeMap.has(record.execution_id)) {
					throw new ExecutionAlreadyExistsError(record.execution_id);
				}
				storeMap.set(record.execution_id, record);
				return {
					execution_id: record.execution_id,
					destination: 'vault-executions',
					path: executionReceiptRelativePath(record.execution_id),
				};
			},
			async get(executionId) {
				return storeMap.get(executionId) ?? null;
			},
			async has(executionId) {
				return storeMap.has(executionId);
			},
			async list() {
				return [...storeMap.values()].map((r) => ({
					execution_id: r.execution_id,
					parent_execution_id: r.parent_execution_id,
					operation: r.operation,
					status: r.status,
					started_at: r.started_at,
					finished_at: r.finished_at,
					path: executionReceiptRelativePath(r.execution_id),
				}));
			},
		};

		const record = importSucceededFixture as unknown as ExecutionRecord;
		const loc = await store.createOnce(record);
		expect(loc.path).toBe(`${DEFAULT_EXECUTIONS_DIR}/${record.execution_id}.json`);
		await expect(store.createOnce(record)).rejects.toThrow(ExecutionAlreadyExistsError);
		expect(await store.has(record.execution_id)).toBe(true);
		expect((await store.list()).length).toBe(1);

		const stubVerifier: VerifierPort = {
			async verifySignature() {
				return true;
			},
			async verifyPackage(input): Promise<PackageVerificationReport> {
				const signed = Boolean(input.manifest.signature && input.signatureBytes && input.publicKey);
				const trust = signed && input.trustAnchor && input.publicKey
					? await input.trustAnchor.evaluateTrust(input.publicKey)
					: 'not_applicable';
				return {
					inventory_intact: true,
					signature_valid: signed,
					signer_trusted: trust === 'trusted',
					inventory_status: 'intact',
					signature_status: signed ? 'valid' : 'unsigned',
					signer_trust_status: trust,
					errors: [],
					warnings: [],
				};
			},
		};

		const unsignedReport = await stubVerifier.verifyPackage({
			manifest: releaseManifestFixture as unknown as PackageManifest,
			reader: { async readBytes() { return new Uint8Array(); } },
		});
		expect(unsignedReport.inventory_intact).toBe(true);
		expect(unsignedReport.signature_valid).toBe(false);
		expect(unsignedReport.signer_trusted).toBe(false);
		expect(unsignedReport.signature_status).toBe('unsigned');
	});
});

describe('Additive Tier 1 _crosswalker.execution_id compatibility', () => {
	beforeAll(() => {
		initValidator();
	});

	const baseProvenance = {
		spec_version: 'https://crosswalker.dev/spec/tier1.schema.json',
		source_ref: { file: 'nist-mini.csv' },
		produced_at: '2026-12-10T18:00:00Z',
	};

	const withExecutionId = {
		...baseProvenance,
		execution_id: 'exec-019b0a12-4c7d-7a8e-9f10-2b3c4d5e6f70',
	};

	it('accepts legacy Tier 1 notes without execution_id AND new Tier 1 notes with execution_id', () => {
		const notes: Array<{ name: string; doc: Record<string, unknown> }> = [
			{
				name: 'concept note',
				doc: { curie: 'nist:AC-2', title: 'Account Management' },
			},
			{
				name: 'junction note',
				doc: {
					curie: 'cwk:jn-112233',
					kind: 'junction-note',
					subject: 'Frameworks/NIST-mini/AC/AC-2',
					predicate: 'covers',
					object: 'Evidence/MFA-Policy',
				},
			},
			{
				name: 'crosswalk edge',
				doc: {
					curie: 'cwk:cw-445566',
					kind: 'crosswalk-edge',
					subject_id: 'nist:AC-2',
					predicate_id: 'is_equivalent_to',
					object_id: 'iso27001:A.9.2.1',
				},
			},
			{
				name: 'mapping set',
				doc: {
					kind: 'mapping-set',
					mapping_set_id: 'https://example.org/mapping-sets/nist-to-iso',
					id_origin: 'declared',
					assertion_count: 1,
					membership_digest: 'sha256-1111111111111111111111111111111111111111111111111111111111111111',
					content_digest: 'sha256-2222222222222222222222222222222222222222222222222222222222222222',
				},
			},
		];

		for (const { name, doc } of notes) {
			const legacyResult = validateTier1Frontmatter({ ...doc, _crosswalker: baseProvenance });
			expect({ name, mode: 'legacy', valid: legacyResult.valid, errors: legacyResult.errors }).toEqual({
				name,
				mode: 'legacy',
				valid: true,
				errors: [],
			});

			const linkedResult = validateTier1Frontmatter({ ...doc, _crosswalker: withExecutionId });
			expect({ name, mode: 'linked', valid: linkedResult.valid, errors: linkedResult.errors }).toEqual({
				name,
				mode: 'linked',
				valid: true,
				errors: [],
			});
		}
	});

	it('rejects malformed _crosswalker.execution_id values', () => {
		for (const badId of ['', 'not-exec-prefix', 'exec-../escape', 'exec-short']) {
			const result = validateTier1Frontmatter({
				curie: 'nist:AC-2',
				_crosswalker: {
					...baseProvenance,
					execution_id: badId,
				},
			});
			expect(result.valid).toBe(false);
		}
	});
});
