/**
 * inventory.test.ts — Tests for deterministic Package Manifest assembly
 * (`release` and `audit-snapshot`), exact SHA-256 + byte_length digests,
 * sorting/deduping, and refusal of missing, duplicate, unsafe, Windows-reserved,
 * or self-included manifest/signature paths.
 */

import {
	PACKAGE_MANIFEST_FILENAME,
	PACKAGE_MANIFEST_SCHEMA_VERSION,
	PACKAGE_MANIFEST_SIGNATURE_FILENAME,
	canonicalJsonString,
	sha256DigestBytes,
	utf8EncodeBytes,
	validatePackageManifest,
	type ExecutionId,
} from '../../../src/audit/contracts';
import {
	buildPackageManifest,
	createMemoryByteReader,
} from '../../../src/audit/package';

import importSucceededFixture from '../fixtures/execution-import-succeeded.json';

describe('Package Manifest assembly (buildPackageManifest)', () => {
	const execId1 = importSucceededFixture.execution_id as ExecutionId;
	const execId2 = 'exec-019b0a12-4c7d-7a8e-9f10-2b3c4d5e6f71' as ExecutionId;

	it('assembles deterministic release and audit-snapshot manifests with exact digests and code-unit sorting', async () => {
		const noteBytes = utf8EncodeBytes('---\ncurie: nist:AC-2\n---\n# AC-2\n');
		const recipeBytes = utf8EncodeBytes('{"recipe":"nist-800-53-linked"}\n');
		const execBytes = utf8EncodeBytes(JSON.stringify(importSucceededFixture));

		const reader = createMemoryByteReader({
			'Frameworks/NIST-mini/AC/AC-2.md': noteBytes,
			'_crosswalker/import-recipes/nist-800-53-linked.json': recipeBytes,
			[`_crosswalker/executions/${execId1}.json`]: execBytes,
		});

		const fixedClock = { nowIso: () => '2026-12-10T18:15:00.000Z' };

		// Supply artifacts and executions out of order with duplicate execution IDs
		const release = await buildPackageManifest({
			package_id: 'nist-mini-release',
			package_version: '1.0.0',
			package_kind: 'release',
			title: 'NIST Mini Release',
			license: 'CC0-1.0',
			clock: fixedClock,
			artifacts: [
				{ role: 'recipe', path: '_crosswalker/import-recipes/nist-800-53-linked.json', identity: 'nist-800-53-linked' },
				{ role: 'concept-note', path: 'Frameworks/NIST-mini/AC/AC-2.md', curie: 'nist:AC-2', execution_id: execId1 },
			],
			executions: [execId2, execId1, execId2],
			reader,
		});

		expect(release.schema_version).toBe(PACKAGE_MANIFEST_SCHEMA_VERSION);
		expect(release.package_kind).toBe('release');
		expect(release.created_at).toBe('2026-12-10T18:15:00.000Z');
		// Code-unit order: 'F' (0x46) < '_' (0x5f)
		expect(release.artifacts.map((a) => a.path)).toEqual([
			'Frameworks/NIST-mini/AC/AC-2.md',
			'_crosswalker/import-recipes/nist-800-53-linked.json',
		]);
		expect(release.artifacts[0].sha256).toBe(sha256DigestBytes(noteBytes));
		expect(release.artifacts[0].byte_length).toBe(noteBytes.byteLength);
		expect(release.artifacts[1].sha256).toBe(sha256DigestBytes(recipeBytes));
		expect(release.artifacts[1].byte_length).toBe(recipeBytes.byteLength);
		expect(release.executions).toEqual([execId1, execId2]);
		expect(validatePackageManifest(release).valid).toBe(true);

		// Reversed input order produces byte-identical canonical JSON
		const releaseReversed = await buildPackageManifest({
			package_id: 'nist-mini-release',
			package_version: '1.0.0',
			package_kind: 'release',
			title: 'NIST Mini Release',
			license: 'CC0-1.0',
			clock: fixedClock,
			artifacts: [
				{ role: 'concept-note', path: 'Frameworks/NIST-mini/AC/AC-2.md', curie: 'nist:AC-2', execution_id: execId1 },
				{ role: 'recipe', path: '_crosswalker/import-recipes/nist-800-53-linked.json', identity: 'nist-800-53-linked' },
			],
			executions: [execId1, execId2],
			reader,
		});
		expect(canonicalJsonString(release)).toBe(canonicalJsonString(releaseReversed));

		// Audit snapshot variant
		const snapshot = await buildPackageManifest({
			package_id: 'nist-mini-audit-2026-12',
			package_version: '2026.12.10',
			package_kind: 'audit-snapshot',
			title: 'NIST Mini Audit Snapshot',
			created_at: '2026-12-10T18:20:00.000Z',
			artifacts: [
				{ role: 'concept-note', path: 'Frameworks/NIST-mini/AC/AC-2.md', curie: 'nist:AC-2', execution_id: execId1 },
				{ role: 'execution-record', path: `_crosswalker/executions/${execId1}.json`, identity: execId1 },
			],
			executions: [execId1],
			reader,
		});
		expect(snapshot.package_kind).toBe('audit-snapshot');
		expect(validatePackageManifest(snapshot).valid).toBe(true);
	});

	it('rejects missing artifacts, empty artifact lists, duplicate paths, and case collisions', async () => {
		const reader = createMemoryByteReader({
			'Frameworks/AC-2.md': utf8EncodeBytes('# AC-2\n'),
		});

		const base = {
			package_id: 'test-pkg',
			package_version: '1.0.0',
			package_kind: 'release' as const,
			created_at: '2026-12-10T18:00:00.000Z',
			title: 'Test Package',
			reader,
		};

		await expect(buildPackageManifest({ ...base, artifacts: [] })).rejects.toThrow(/at least one/i);

		await expect(
			buildPackageManifest({
				...base,
				artifacts: [{ role: 'concept-note', path: 'Frameworks/MISSING.md' }],
			}),
		).rejects.toThrow(/Missing staged package artifact/);

		await expect(
			buildPackageManifest({
				...base,
				artifacts: [
					{ role: 'concept-note', path: 'Frameworks/AC-2.md' },
					{ role: 'concept-note', path: 'Frameworks/AC-2.md' },
				],
			}),
		).rejects.toThrow(/Duplicate artifact path/);

		await expect(
			buildPackageManifest({
				...base,
				artifacts: [
					{ role: 'concept-note', path: 'Frameworks/AC-2.md' },
					{ role: 'concept-note', path: 'frameworks/ac-2.md' },
				],
			}),
		).rejects.toThrow(/Case-colliding artifact paths/);
	});

	it('rejects unsafe paths, Windows-reserved names, and self-included manifest or signature paths', async () => {
		const reader = {
			async readBytes() {
				return utf8EncodeBytes('payload');
			},
		};
		const base = {
			package_id: 'test-pkg',
			package_version: '1.0.0',
			package_kind: 'release' as const,
			created_at: '2026-12-10T18:00:00.000Z',
			title: 'Test Package',
			reader,
		};

		for (const badPath of [
			'../escape.md',
			'/etc/passwd',
			'C:/vault/note.md',
			'Frameworks\\AC-2.md',
			'CON.md',
			'Frameworks/NUL.txt',
			'Frameworks/COM1/AC-2.md',
			'Frameworks/trailing./AC-2.md',
		]) {
			await expect(
				buildPackageManifest({
					...base,
					artifacts: [{ role: 'concept-note', path: badPath }],
				}),
			).rejects.toThrow(/Unsafe artifact path/);
		}

		// Default manifest and signature paths
		for (const reserved of [PACKAGE_MANIFEST_FILENAME, PACKAGE_MANIFEST_SIGNATURE_FILENAME]) {
			await expect(
				buildPackageManifest({
					...base,
					artifacts: [{ role: 'asset', path: reserved }],
				}),
			).rejects.toThrow(/reserved/i);
		}

		// Custom manifest and signature paths
		await expect(
			buildPackageManifest({
				...base,
				manifestPath: 'bundle/custom-manifest.json',
				artifacts: [{ role: 'asset', path: 'bundle/custom-manifest.json' }],
			}),
		).rejects.toThrow(/reserved/i);

		await expect(
			buildPackageManifest({
				...base,
				signaturePath: 'attestations/release.sig',
				artifacts: [{ role: 'asset', path: 'attestations/release.sig' }],
			}),
		).rejects.toThrow(/reserved/i);

		// Colliding manifestPath and signaturePath
		await expect(
			buildPackageManifest({
				...base,
				manifestPath: 'bundle/manifest.json',
				signaturePath: 'bundle/Manifest.json',
				artifacts: [{ role: 'concept-note', path: 'Frameworks/AC-2.md' }],
			}),
		).rejects.toThrow(/must not collide/);
	});
});
