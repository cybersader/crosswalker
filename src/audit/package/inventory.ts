/**
 * Deterministic Package Manifest assembly (`release` and `audit-snapshot`)
 * and in-memory enumerable byte-reader helpers.
 *
 * Pure browser-safe module: zero Node builtins, zero Obsidian runtime imports.
 */

import {
	PACKAGE_MANIFEST_FILENAME,
	PACKAGE_MANIFEST_SCHEMA_VERSION,
	findDuplicatePaths,
	isReservedManifestPath,
	sha256DigestBytes,
	validatePackageManifest,
	validateSafeRelativePath,
	type ByteReaderPort,
	type ClockPort,
	type DetachedSignatureMetadata,
	type ExecutionId,
	type PackageArtifact,
	type PackageArtifactRole,
	type PackageDependency,
	type PackageKind,
	type PackageManifest,
} from '../contracts';

function compareCodeUnits(a: string, b: string): number {
	if (a < b) return -1;
	if (a > b) return 1;
	return 0;
}

/**
 * Extended `ByteReaderPort` whose carrier can enumerate all staged relative
 * paths for completeness checks (rejecting unlisted extra files).
 */
export interface EnumerableByteReaderPort extends ByteReaderPort {
	/** Return all safe relative paths present in the staged carrier. */
	listPaths(): Promise<readonly string[]>;
}

/** Type guard checking whether a `ByteReaderPort` supports `listPaths()`. */
export function isEnumerableByteReader(
	reader: ByteReaderPort,
): reader is EnumerableByteReaderPort {
	return typeof (reader as Partial<EnumerableByteReaderPort>).listPaths === 'function';
}

function isReadonlyByteMap(
	value: ReadonlyMap<string, Uint8Array> | Readonly<Record<string, Uint8Array>>,
): value is ReadonlyMap<string, Uint8Array> {
	return value instanceof Map;
}

/**
 * In-memory `EnumerableByteReaderPort` validating safe relative paths and
 * rejecting duplicate or case-colliding entries on construction.
 */
export class MemoryByteReader implements EnumerableByteReaderPort {
	private readonly entries = new Map<string, Uint8Array>();
	private readonly sortedPaths: readonly string[];

	constructor(
		files: ReadonlyMap<string, Uint8Array> | Readonly<Record<string, Uint8Array>>,
	) {
		const rawEntries: Array<[string, Uint8Array]> = isReadonlyByteMap(files)
			? Array.from(files.entries())
			: Object.entries(files);

		const seenLower = new Map<string, string>();
		for (const [relativePath, bytes] of rawEntries) {
			const check = validateSafeRelativePath(relativePath);
			if (!check.valid) {
				throw new Error(`Invalid carrier path ${JSON.stringify(relativePath)}: ${check.reason}`);
			}
			const lower = relativePath.toLowerCase();
			const existing = seenLower.get(lower);
			if (existing !== undefined) {
				throw new Error(
					`Duplicate or case-colliding carrier path ${JSON.stringify(relativePath)} (conflicts with ${JSON.stringify(existing)})`,
				);
			}
			if (!(bytes instanceof Uint8Array)) {
				throw new TypeError(`Carrier entry "${relativePath}" must be a Uint8Array.`);
			}
			seenLower.set(lower, relativePath);
			const copy = new Uint8Array(bytes.byteLength);
			copy.set(bytes);
			this.entries.set(relativePath, copy);
		}

		this.sortedPaths = Object.freeze(
			Array.from(this.entries.keys()).sort(compareCodeUnits),
		);
	}

	readBytes(relativePath: string): Promise<Uint8Array | null> {
		const found = this.entries.get(relativePath);
		if (!found) return Promise.resolve(null);
		const copy = new Uint8Array(found.byteLength);
		copy.set(found);
		return Promise.resolve(copy);
	}

	exists(relativePath: string): Promise<boolean> {
		return Promise.resolve(this.entries.has(relativePath));
	}

	listPaths(): Promise<readonly string[]> {
		return Promise.resolve([...this.sortedPaths]);
	}
}

/** Create an in-memory `EnumerableByteReaderPort` from a Map or Record of bytes. */
export function createMemoryByteReader(
	files: ReadonlyMap<string, Uint8Array> | Readonly<Record<string, Uint8Array>>,
): MemoryByteReader {
	return new MemoryByteReader(files);
}

export interface PackageArtifactInput {
	role: PackageArtifactRole;
	path: string;
	media_type?: string;
	curie?: string;
	identity?: string;
	license?: string;
	attribution?: string;
	execution_id?: ExecutionId;
}

export interface BuildPackageManifestOptions {
	package_id: string;
	package_version: string;
	package_kind: PackageKind;
	title: string;
	description?: string;
	publisher?: string;
	license?: string;
	attribution?: string;
	/** Staged payload artifacts to read and digest from `reader`. Must be non-empty. */
	artifacts: readonly PackageArtifactInput[];
	/** Byte reader supplying exact bytes for every declared artifact path. */
	reader: ByteReaderPort;
	dependencies?: readonly PackageDependency[];
	executions?: readonly ExecutionId[];
	/** Explicit ISO 8601 UTC timestamp for `created_at` (overrides `clock`). */
	created_at?: string;
	/** Injectable wall clock for `created_at` when `created_at` is omitted. */
	clock?: ClockPort;
	/** Optional detached signature metadata (must not collide with manifest or payload paths). */
	signature?: DetachedSignatureMetadata;
	/** Custom manifest path for reserved-path checks. Defaults to `package-manifest.json`. */
	manifestPath?: string;
	/** Custom detached signature path for reserved-path checks. */
	signaturePath?: string;
}

/**
 * Assemble and validate a deterministic `release` or `audit-snapshot`
 * `PackageManifest` from staged payload files read via `ByteReaderPort`.
 *
 * Enforces:
 * - Non-empty artifact list
 * - Safe cross-platform relative paths (rejecting traversal, absolute, and Windows-reserved paths)
 * - No duplicate or case-colliding artifact paths
 * - Strict exclusion of the manifest and detached signature paths from `artifacts[]`
 * - Exact SHA-256 digests and `byte_length` read from `reader`
 * - Code-unit deterministic sorting of `artifacts` (by `path`) and `executions` (deduped)
 * - Full schema and semantic validation via `validatePackageManifest`
 */
export async function buildPackageManifest(
	options: BuildPackageManifestOptions,
): Promise<PackageManifest> {
	const manifestPath = options.manifestPath ?? PACKAGE_MANIFEST_FILENAME;
	const manifestPathCheck = validateSafeRelativePath(manifestPath);
	if (!manifestPathCheck.valid) {
		throw new Error(`Invalid manifestPath ${JSON.stringify(manifestPath)}: ${manifestPathCheck.reason}`);
	}

	const effectiveSigPath = options.signaturePath ?? options.signature?.signature_path;
	if (effectiveSigPath !== undefined) {
		const sigPathCheck = validateSafeRelativePath(effectiveSigPath);
		if (!sigPathCheck.valid) {
			throw new Error(`Invalid signaturePath ${JSON.stringify(effectiveSigPath)}: ${sigPathCheck.reason}`);
		}
		if (effectiveSigPath.toLowerCase() === manifestPath.toLowerCase()) {
			throw new Error(
				`Detached signature path ${JSON.stringify(effectiveSigPath)} must not collide with manifestPath ${JSON.stringify(manifestPath)}.`,
			);
		}
	}

	const artifactInputs: readonly PackageArtifactInput[] = options.artifacts;
	if (!artifactInputs || artifactInputs.length === 0) {
		throw new Error('Cannot build PackageManifest: artifacts must contain at least one payload entry.');
	}

	const inputPaths: string[] = [];
	const seenLower = new Map<string, string>();
	for (const entry of artifactInputs) {
		const pathCheck = validateSafeRelativePath(entry.path);
		if (!pathCheck.valid) {
			throw new Error(`Unsafe artifact path ${JSON.stringify(entry.path)}: ${pathCheck.reason}`);
		}
		if (isReservedManifestPath(entry.path, { manifestPath, signaturePath: effectiveSigPath })) {
			throw new Error(
				`Artifact path ${JSON.stringify(entry.path)} is reserved for the package manifest or detached signature and must be excluded from artifacts[].`,
			);
		}
		inputPaths.push(entry.path);
		const lower = entry.path.toLowerCase();
		const prior = seenLower.get(lower);
		if (prior !== undefined && prior !== entry.path) {
			throw new Error(
				`Case-colliding artifact paths ${JSON.stringify(prior)} and ${JSON.stringify(entry.path)} are not allowed in portable packages.`,
			);
		}
		seenLower.set(lower, entry.path);
	}

	const duplicates = findDuplicatePaths(inputPaths);
	if (duplicates.length > 0) {
		throw new Error(`Duplicate artifact path(s) in package inventory: ${duplicates.join(', ')}`);
	}

	const sortedInputs = [...artifactInputs].sort((a, b) => compareCodeUnits(a.path, b.path));
	const assembledArtifacts: PackageArtifact[] = [];

	for (const entry of sortedInputs) {
		const bytes = await options.reader.readBytes(entry.path);
		if (bytes === null) {
			throw new Error(`Missing staged package artifact: "${entry.path}"`);
		}
		const artifact: PackageArtifact = {
			role: entry.role,
			path: entry.path,
			sha256: sha256DigestBytes(bytes),
			byte_length: bytes.byteLength,
			...(entry.media_type !== undefined ? { media_type: entry.media_type } : {}),
			...(entry.curie !== undefined ? { curie: entry.curie } : {}),
			...(entry.identity !== undefined ? { identity: entry.identity } : {}),
			...(entry.license !== undefined ? { license: entry.license } : {}),
			...(entry.attribution !== undefined ? { attribution: entry.attribution } : {}),
			...(entry.execution_id !== undefined ? { execution_id: entry.execution_id } : {}),
		};
		assembledArtifacts.push(artifact);
	}

	const dedupedExecutions = Array.from(new Set(options.executions ?? [])).sort(compareCodeUnits);
	const dependencies: PackageDependency[] = (options.dependencies ?? []).map((dep) => ({
		package_id: dep.package_id,
		version_range: dep.version_range,
		...(dep.required !== undefined ? { required: dep.required } : {}),
		...(dep.sha256 !== undefined ? { sha256: dep.sha256 } : {}),
	}));

	const createdAt = options.created_at ?? options.clock?.nowIso() ?? new Date().toISOString();

	const manifest: PackageManifest = {
		schema_version: PACKAGE_MANIFEST_SCHEMA_VERSION,
		package_id: options.package_id,
		package_version: options.package_version,
		package_kind: options.package_kind,
		created_at: createdAt,
		title: options.title,
		...(options.description !== undefined ? { description: options.description } : {}),
		...(options.publisher !== undefined ? { publisher: options.publisher } : {}),
		...(options.license !== undefined ? { license: options.license } : {}),
		...(options.attribution !== undefined ? { attribution: options.attribution } : {}),
		artifacts: assembledArtifacts,
		dependencies,
		executions: dedupedExecutions,
		...(options.signature !== undefined ? { signature: { ...options.signature } } : {}),
	};

	const validation = validatePackageManifest(manifest, {
		manifestPath,
		signaturePath: effectiveSigPath,
	});
	if (!validation.valid) {
		throw new Error(`Assembled PackageManifest failed validation: ${validation.errors.join('; ')}`);
	}

	return manifest;
}
