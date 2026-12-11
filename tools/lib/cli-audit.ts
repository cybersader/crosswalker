/**
 * Node/CLI audit helpers powering `cw runs` and `cw package`.
 *
 * Security invariants (Gate 3 D8):
 * - Private Ed25519 seeds read from `--sign-key` are decoded into an ephemeral
 *   `Uint8Array`, handed to `createEd25519SigningKeyHandleFromSeed`, immediately
 *   zeroed, and the handle is disposed in a `finally` block.
 * - Private key material is NEVER written to vault files, manifests, ZIPs,
 *   settings, stdout, stderr, or error messages.
 * - Verification always reports all three strictly separate trust axes
 *   (`inventory_intact`, `signature_valid`, `signer_trusted`).
 */

import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import * as yaml from 'js-yaml';
import {
	canonicalJsonString,
	DEFAULT_EXECUTIONS_DIR,
	EXECUTION_OPERATIONS,
	EXECUTION_STATUSES,
	isReservedManifestPath,
	isValidExecutionId,
	isValidSha256Digest,
	PACKAGE_KINDS,
	serializeExecutionRecord,
	validateSafeRelativePath,
	type ExecutionId,
	type ExecutionListFilter,
	type ExecutionOperation,
	type ExecutionStatus,
	type PackageArtifactRole,
	type PackageKind,
	type PackageManifest,
	type PublicKeyDescriptor,
	type Sha256Digest,
} from '../../src/audit/contracts';
import {
	buildFre90213CertificationDraftFromReader,
	createEd25519SigningKeyHandleFromSeed,
	createPublicKeyDescriptor,
	ED25519_PUBLIC_KEY_BYTE_LENGTH,
	ED25519_SEED_BYTE_LENGTH,
	Ed25519Signer,
	formatExecutionGitCommitMessage,
	PinnedKeyTrustAnchor,
	signPackageManifest,
	type EphemeralEd25519KeyPair,
} from '../../src/audit/attestation';
import {
	buildPackageManifest,
	createMemoryByteReader,
	createPackageZip,
	openPackageZip,
	readPackageManifestFromReader,
	verifyPackageZip,
	type PackageArtifactInput,
} from '../../src/audit/package';
import { FsExecutionStore } from './audit-execution-store';

export interface CliAuditIo {
	out: (line: string) => void;
	err: (line: string) => void;
}

export class CliAuditError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'CliAuditError';
	}
}

// ---------------------------------------------------------------------------
// Key file readers (32-byte raw or 64-char hex UTF-8)
// ---------------------------------------------------------------------------

function parseHexBytes(hex: string, expectedBytes: number, label: string): Uint8Array {
	const cleaned = hex.trim().replace(/^0x/i, '');
	if (cleaned.length !== expectedBytes * 2 || !/^[0-9a-fA-F]+$/.test(cleaned)) {
		throw new CliAuditError(
			`${label} must be exactly ${expectedBytes} raw bytes or ${expectedBytes * 2} hexadecimal characters.`,
		);
	}
	const out = new Uint8Array(expectedBytes);
	for (let i = 0; i < expectedBytes; i++) {
		out[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
	}
	return out;
}

function readFixedKeyBytesFromFile(filePath: string, expectedBytes: number, label: string): Uint8Array {
	const abs = nodePath.resolve(filePath);
	if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
		throw new CliAuditError(`${label} file not found: ${filePath}.`);
	}
	const rawBuf = fs.readFileSync(abs);
	try {
		if (rawBuf.byteLength === expectedBytes) {
			const out = new Uint8Array(expectedBytes);
			out.set(rawBuf);
			return out;
		}
		const text = rawBuf.toString('utf8').trim();
		return parseHexBytes(text, expectedBytes, label);
	} finally {
		rawBuf.fill(0);
	}
}

async function loadEphemeralSigningKeyFromFile(
	keyFilePath: string,
	keyId?: string,
): Promise<EphemeralEd25519KeyPair> {
	const seed = readFixedKeyBytesFromFile(keyFilePath, ED25519_SEED_BYTE_LENGTH, 'Ed25519 signing key');
	try {
		return await createEd25519SigningKeyHandleFromSeed(seed, keyId ? { keyId } : {});
	} finally {
		seed.fill(0);
	}
}

export function loadPublicKeyFromFile(publicKeyPath: string): PublicKeyDescriptor {
	const pubBytes = readFixedKeyBytesFromFile(
		publicKeyPath,
		ED25519_PUBLIC_KEY_BYTE_LENGTH,
		'Ed25519 public key',
	);
	return createPublicKeyDescriptor(pubBytes);
}

// ---------------------------------------------------------------------------
// cw runs
// ---------------------------------------------------------------------------

export interface RunsListOptions {
	vaultDir: string;
	operation?: string;
	status?: string;
	limit?: string;
	json?: boolean;
}

export async function runCliRunsList(options: RunsListOptions, io: CliAuditIo): Promise<number> {
	const filter: ExecutionListFilter = {};
	if (options.operation !== undefined) {
		if (!(EXECUTION_OPERATIONS as readonly string[]).includes(options.operation)) {
			throw new CliAuditError(
				`Invalid --operation "${options.operation}". Expected one of: ${EXECUTION_OPERATIONS.join(', ')}.`,
			);
		}
		filter.operation = options.operation as ExecutionOperation;
	}
	if (options.status !== undefined) {
		if (!(EXECUTION_STATUSES as readonly string[]).includes(options.status)) {
			throw new CliAuditError(
				`Invalid --status "${options.status}". Expected one of: ${EXECUTION_STATUSES.join(', ')}.`,
			);
		}
		filter.status = options.status as ExecutionStatus;
	}
	if (options.limit !== undefined) {
		if (!/^\d+$/.test(options.limit)) {
			throw new CliAuditError(`--limit must be a non-negative integer, not "${options.limit}".`);
		}
		filter.limit = Number(options.limit);
	}

	const store = FsExecutionStore.forVault(options.vaultDir);
	const summaries = await store.list(filter);
	if (options.json) {
		io.out(JSON.stringify(summaries, null, 2));
		return 0;
	}
	if (summaries.length === 0) {
		io.out(`No execution records found in ${nodePath.join(options.vaultDir, DEFAULT_EXECUTIONS_DIR)}.`);
		return 0;
	}
	for (const item of summaries) {
		io.out(`${item.execution_id}  ${item.operation}  ${item.status}  ${item.finished_at}  ${item.path}`);
	}
	return 0;
}

export async function runCliRunsShow(
	options: { vaultDir: string; executionId: string; json?: boolean },
	io: CliAuditIo,
): Promise<number> {
	if (!isValidExecutionId(options.executionId)) {
		throw new CliAuditError(`Invalid execution id "${options.executionId}". Expected exec-<id> format.`);
	}
	const store = FsExecutionStore.forVault(options.vaultDir);
	const record = await store.get(options.executionId);
	if (!record) {
		throw new CliAuditError(
			`Execution record "${options.executionId}" not found under ${DEFAULT_EXECUTIONS_DIR}.`,
		);
	}
	if (options.json) {
		io.out(JSON.stringify(record, null, 2));
		return 0;
	}
	io.out(`Execution ID: ${record.execution_id}`);
	if (record.parent_execution_id) io.out(`Parent Execution ID: ${record.parent_execution_id}`);
	io.out(`Operation: ${record.operation}`);
	io.out(`Status: ${record.status}`);
	io.out(`Started: ${record.started_at}`);
	io.out(`Finished: ${record.finished_at}`);
	if (record.destination) io.out(`Destination: ${record.destination}`);
	if (record.import_set_id) io.out(`Import Set ID: ${record.import_set_id}`);
	if (record.recipe) {
		io.out(`Recipe: ${record.recipe.id} (${record.recipe.recipe_document_digest})`);
	}
	io.out(`Inputs: ${record.inputs.length}`);
	for (const inp of record.inputs) {
		io.out(`  - [${inp.role}] ${inp.label}: ${inp.sha256}`);
	}
	if (record.outputs.state === 'not_reached') {
		io.out(`Outputs: not_reached${record.outputs.reason ? ` (${record.outputs.reason})` : ''}`);
	} else {
		io.out(`Outputs: ${record.outputs.items.length} recorded`);
	}
	io.out(
		`Validation: ${record.validation.status} (checked=${record.validation.checked_count}, passed=${record.validation.passed_count}, failed=${record.validation.failed_count})`,
	);
	io.out(`Warnings: ${record.warnings.length}, Errors: ${record.errors.length}`);
	return 0;
}

export async function runCliRunsExport(
	options: { vaultDir: string; executionId: string; outFile: string },
	io: CliAuditIo,
): Promise<number> {
	if (!isValidExecutionId(options.executionId)) {
		throw new CliAuditError(`Invalid execution id "${options.executionId}". Expected exec-<id> format.`);
	}
	const store = FsExecutionStore.forVault(options.vaultDir);
	const record = await store.get(options.executionId);
	if (!record) {
		throw new CliAuditError(
			`Execution record "${options.executionId}" not found under ${DEFAULT_EXECUTIONS_DIR}.`,
		);
	}
	const canonical = serializeExecutionRecord(record);
	const outAbs = nodePath.resolve(options.outFile);
	fs.mkdirSync(nodePath.dirname(outAbs), { recursive: true });
	fs.writeFileSync(outAbs, `${canonical}\n`, 'utf8');
	io.out(`Exported execution record ${record.execution_id} to ${options.outFile}.`);
	return 0;
}

export async function runCliRunsCommitMessage(
	options: { vaultDir: string; executionId: string; allowNonSucceeded?: boolean },
	io: CliAuditIo,
): Promise<number> {
	if (!isValidExecutionId(options.executionId)) {
		throw new CliAuditError(`Invalid execution id "${options.executionId}". Expected exec-<id> format.`);
	}
	const store = FsExecutionStore.forVault(options.vaultDir);
	const record = await store.get(options.executionId);
	if (!record) {
		throw new CliAuditError(
			`Execution record "${options.executionId}" not found under ${DEFAULT_EXECUTIONS_DIR}.`,
		);
	}
	const message = formatExecutionGitCommitMessage(record, {
		allowNonSucceeded: options.allowNonSucceeded === true,
	});
	io.out(message.replace(/\n$/, ''));
	return 0;
}

// ---------------------------------------------------------------------------
// cw package
// ---------------------------------------------------------------------------

function inferArtifactMetadata(
	relPath: string,
	bytes: Uint8Array,
): { role: PackageArtifactRole; media_type?: string; curie?: string; identity?: string; execution_id?: ExecutionId } {
	const lower = relPath.toLowerCase();
	const execMatch = /(?:^|\/)(exec-[A-Za-z0-9][A-Za-z0-9_-]{5,122})\.json$/.exec(relPath);
	if (execMatch && isValidExecutionId(execMatch[1])) {
		return {
			role: 'execution-record',
			media_type: 'application/json',
			identity: execMatch[1],
		};
	}
	if (lower.endsWith('.stack.json')) {
		return { role: 'stack', media_type: 'application/json' };
	}
	if (lower.endsWith('.mapping-set.json')) {
		return { role: 'mapping-set', media_type: 'application/json' };
	}
	if (lower.endsWith('.sssom.tsv') || lower.endsWith('.typed-mappings.tsv')) {
		return { role: 'mapping-table', media_type: 'text/tab-separated-values' };
	}
	if (lower.startsWith('_crosswalker/import-recipes/') || /(?:^|\/)recipe-.*\.json$/i.test(relPath)) {
		return { role: 'recipe', media_type: 'application/json' };
	}
	if (lower.endsWith('.base') || lower.startsWith('_crosswalker/queries/')) {
		return { role: 'query', media_type: lower.endsWith('.md') ? 'text/markdown' : 'text/yaml' };
	}
	if (/(?:^|\/)license(?:\.[^/]*)?$/i.test(relPath)) {
		return { role: 'license', media_type: lower.endsWith('.md') ? 'text/markdown' : 'text/plain' };
	}
	if (lower.endsWith('.md')) {
		const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
		const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
		if (fmMatch) {
			try {
				const fm = yaml.load(fmMatch[1]) as Record<string, unknown> | undefined;
				if (fm && typeof fm === 'object') {
					const kind = typeof fm.kind === 'string' ? fm.kind : '';
					const curie = typeof fm.curie === 'string' && fm.curie.trim().length > 0 ? fm.curie : undefined;
					const cw = fm._crosswalker && typeof fm._crosswalker === 'object'
						? (fm._crosswalker as Record<string, unknown>)
						: undefined;
					const execId = typeof cw?.execution_id === 'string' && isValidExecutionId(cw.execution_id)
						? cw.execution_id
						: undefined;
					let role: PackageArtifactRole = 'documentation';
					if (kind === 'crosswalk-edge') role = 'crosswalk-edge';
					else if (kind === 'junction-note') role = 'junction-note';
					else if (kind === 'concept' || curie) role = 'concept-note';
					return {
						role,
						media_type: 'text/markdown',
						...(curie ? { curie } : {}),
						...(execId ? { execution_id: execId } : {}),
					};
				}
			} catch {
				// Treat unreadable frontmatter as generic documentation.
			}
		}
		return { role: 'documentation', media_type: 'text/markdown' };
	}
	if (lower.endsWith('.json')) {
		return { role: 'asset', media_type: 'application/json' };
	}
	return { role: 'asset' };
}

function isPathInsideDir(candidateReal: string, dirReal: string): boolean {
	if (candidateReal === dirReal) return true;
	const prefix = dirReal.endsWith(nodePath.sep) ? dirReal : `${dirReal}${nodePath.sep}`;
	return candidateReal.startsWith(prefix);
}

/**
 * Gate 3 D8: CLI signing keys must live strictly outside the vault being
 * packaged so private key material can never be staged into a package ZIP.
 */
function assertExternalSigningKeyPath(signKeyFile: string, vaultDir: string): void {
	const resolvedVault = nodePath.resolve(vaultDir);
	if (!fs.existsSync(resolvedVault) || !fs.statSync(resolvedVault).isDirectory()) {
		throw new CliAuditError(`Vault directory not found: ${vaultDir}.`);
	}
	const canonicalVault = fs.realpathSync(resolvedVault);

	const resolvedKey = nodePath.resolve(signKeyFile);
	if (isPathInsideDir(resolvedKey, resolvedVault) || isPathInsideDir(resolvedKey, canonicalVault)) {
		throw new CliAuditError(
			`Refusing --sign-key "${signKeyFile}": signing key must be stored outside the vault directory (Gate 3 D8).`,
		);
	}
	if (fs.existsSync(resolvedKey)) {
		const canonicalKey = fs.realpathSync(resolvedKey);
		if (isPathInsideDir(canonicalKey, canonicalVault)) {
			throw new CliAuditError(
				`Refusing --sign-key "${signKeyFile}": signing key resolves inside the vault directory (Gate 3 D8).`,
			);
		}
	}
}

function assertNoSymlinkEscape(
	resolvedRoot: string,
	canonicalRoot: string,
	relNormalized: string,
	displayLabel: string,
): string {
	let current = resolvedRoot;
	for (const segment of relNormalized.split('/')) {
		current = nodePath.join(current, segment);
		let lst: fs.Stats;
		try {
			lst = fs.lstatSync(current);
		} catch {
			throw new CliAuditError(`Included path not found in vault: "${displayLabel}".`);
		}
		if (lst.isSymbolicLink()) {
			throw new CliAuditError(
				`Refusing symbolic link in package path "${displayLabel}" (segment "${segment}").`,
			);
		}
	}
	const canonicalTarget = fs.realpathSync(current);
	if (!isPathInsideDir(canonicalTarget, canonicalRoot)) {
		throw new CliAuditError(`--include path "${displayLabel}" resolves outside the vault directory.`);
	}
	return current;
}

function collectVaultFiles(
	vaultRoot: string,
	includes: readonly string[],
): Map<string, Uint8Array> {
	const files = new Map<string, Uint8Array>();
	const resolvedRoot = nodePath.resolve(vaultRoot);
	if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
		throw new CliAuditError(`Vault directory not found: ${vaultRoot}.`);
	}
	const canonicalRoot = fs.realpathSync(resolvedRoot);

	const addFile = (absFile: string): void => {
		const rel = nodePath.relative(resolvedRoot, absFile).split(nodePath.sep).join('/');
		const check = validateSafeRelativePath(rel);
		if (!check.valid) {
			throw new CliAuditError(`Unsafe vault path "${rel}": ${check.reason}`);
		}
		const canonicalFile = fs.realpathSync(absFile);
		if (!isPathInsideDir(canonicalFile, canonicalRoot)) {
			throw new CliAuditError(`Vault path "${rel}" resolves outside the vault directory.`);
		}
		if (isReservedManifestPath(rel)) return;
		const buf = fs.readFileSync(absFile);
		files.set(rel, new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
	};

	const walkDir = (absDir: string, rejectSymlinks: boolean): void => {
		const entries = fs.readdirSync(absDir, { withFileTypes: true })
			.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
		for (const entry of entries) {
			if (entry.name.startsWith('.')) continue;
			const full = nodePath.join(absDir, entry.name);
			if (entry.isSymbolicLink()) {
				if (rejectSymlinks) {
					const rel = nodePath.relative(resolvedRoot, full).split(nodePath.sep).join('/');
					throw new CliAuditError(`Refusing symbolic link inside included directory: "${rel}".`);
				}
				continue;
			}
			if (entry.isDirectory()) walkDir(full, rejectSymlinks);
			else if (entry.isFile()) addFile(full);
		}
	};

	if (includes.length === 0) {
		walkDir(resolvedRoot, false);
		return files;
	}

	for (const rawInc of includes) {
		const normalized = rawInc.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
		const check = validateSafeRelativePath(normalized);
		if (!check.valid) {
			throw new CliAuditError(`Invalid --include path "${rawInc}": ${check.reason}`);
		}
		const targetAbs = assertNoSymlinkEscape(resolvedRoot, canonicalRoot, normalized, normalized);
		const stat = fs.lstatSync(targetAbs);
		if (stat.isDirectory()) {
			walkDir(targetAbs, true);
		} else if (stat.isFile()) {
			addFile(targetAbs);
		} else {
			throw new CliAuditError(`Included path is neither a file nor directory: "${normalized}".`);
		}
	}

	return files;
}

export interface PackageCreateOptions {
	vaultDir: string;
	outZip: string;
	packageId: string;
	packageVersion: string;
	title: string;
	kind?: string;
	description?: string;
	publisher?: string;
	license?: string;
	attribution?: string;
	includes: readonly string[];
	executions: readonly string[];
	signKeyFile?: string;
	keyId?: string;
}

export async function runCliPackageCreate(options: PackageCreateOptions, io: CliAuditIo): Promise<number> {
	const rawKind = options.kind ?? 'release';
	if (!(PACKAGE_KINDS as readonly string[]).includes(rawKind)) {
		throw new CliAuditError(
			`Invalid --kind "${rawKind}". Expected one of: ${PACKAGE_KINDS.join(', ')}.`,
		);
	}
	const packageKind = rawKind as PackageKind;

	if (options.signKeyFile) {
		assertExternalSigningKeyPath(options.signKeyFile, options.vaultDir);
	}

	const stagedFiles = options.includes.length > 0 || options.executions.length === 0
		? collectVaultFiles(options.vaultDir, options.includes)
		: new Map<string, Uint8Array>();

	const executionIds: ExecutionId[] = [];
	const store = FsExecutionStore.forVault(options.vaultDir);
	for (const rawId of options.executions) {
		if (!isValidExecutionId(rawId)) {
			throw new CliAuditError(`Invalid --execution id "${rawId}". Expected exec-<id> format.`);
		}
		const rec = await store.get(rawId);
		if (!rec) {
			throw new CliAuditError(
				`Referenced execution record "${rawId}" was not found under ${DEFAULT_EXECUTIONS_DIR}.`,
			);
		}
		executionIds.push(rawId);
		const receiptRelPath = `${DEFAULT_EXECUTIONS_DIR}/${rawId}.json`;
		if (!stagedFiles.has(receiptRelPath)) {
			const absPath = store.absolutePathFor(rawId);
			const buf = fs.readFileSync(absPath);
			stagedFiles.set(receiptRelPath, new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
		}
	}

	if (stagedFiles.size === 0) {
		throw new CliAuditError('No package artifacts found to include. Pass --include <path> or --execution <id>.');
	}

	const artifactInputs: PackageArtifactInput[] = [];
	for (const [relPath, bytes] of stagedFiles.entries()) {
		const meta = inferArtifactMetadata(relPath, bytes);
		artifactInputs.push({
			path: relPath,
			role: meta.role,
			...(meta.media_type ? { media_type: meta.media_type } : {}),
			...(meta.curie ? { curie: meta.curie } : {}),
			...(meta.identity ? { identity: meta.identity } : {}),
			...(meta.execution_id ? { execution_id: meta.execution_id } : {}),
		});
		if (meta.role === 'execution-record' && meta.identity && isValidExecutionId(meta.identity)) {
			executionIds.push(meta.identity);
		}
	}

	const reader = createMemoryByteReader(stagedFiles);
	let manifest: PackageManifest = await buildPackageManifest({
		package_id: options.packageId,
		package_version: options.packageVersion,
		package_kind: packageKind,
		title: options.title,
		...(options.description ? { description: options.description } : {}),
		...(options.publisher ? { publisher: options.publisher } : {}),
		...(options.license ? { license: options.license } : {}),
		...(options.attribution ? { attribution: options.attribution } : {}),
		artifacts: artifactInputs,
		reader,
		executions: executionIds,
	});

	let signatureBytes: Uint8Array | undefined;
	if (options.signKeyFile) {
		const keyPair = await loadEphemeralSigningKeyFromFile(options.signKeyFile, options.keyId);
		try {
			const signer = new Ed25519Signer();
			const signed = await signPackageManifest({
				manifest,
				signer,
				key: keyPair.handle,
			});
			manifest = signed.manifest;
			signatureBytes = signed.signatureBytes;
		} finally {
			keyPair.dispose();
		}
	}

	const zipBytes = createPackageZip({
		manifest,
		files: stagedFiles,
		...(signatureBytes ? { signatureBytes } : {}),
	});

	const outAbs = nodePath.resolve(options.outZip);
	fs.mkdirSync(nodePath.dirname(outAbs), { recursive: true });
	fs.writeFileSync(outAbs, zipBytes);

	const posture = manifest.signature
		? `signed (Ed25519 fingerprint ${manifest.signature.public_key_fingerprint})`
		: 'unsigned (run history / integrity manifest only; not cryptographically authenticated)';
	io.out(
		`Created package ${manifest.package_id}@${manifest.package_version} (${manifest.package_kind}) with ${manifest.artifacts.length} artifacts at ${options.outZip}: ${posture}.`,
	);
	return 0;
}

function readZipBytes(zipPath: string): Uint8Array {
	const abs = nodePath.resolve(zipPath);
	if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
		throw new CliAuditError(`Package ZIP not found: ${zipPath}.`);
	}
	const buf = fs.readFileSync(abs);
	return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

export async function runCliPackageInspect(
	options: { zipPath: string; json?: boolean },
	io: CliAuditIo,
): Promise<number> {
	const zipBytes = readZipBytes(options.zipPath);
	const reader = openPackageZip(zipBytes);
	const manifestRes = await readPackageManifestFromReader(reader);
	if (!manifestRes.ok) {
		throw new CliAuditError(`Invalid package manifest: ${manifestRes.errors.join('; ')}`);
	}
	const files = await reader.listPaths();
	const manifest = manifestRes.manifest;
	if (options.json) {
		io.out(JSON.stringify({
			manifest,
			carrier_files: files,
			signed: Boolean(manifest.signature),
		}, null, 2));
		return 0;
	}
	io.out(`Package: ${manifest.package_id}@${manifest.package_version} (${manifest.package_kind})`);
	io.out(`Title: ${manifest.title}`);
	io.out(`Created: ${manifest.created_at}`);
	io.out(`Artifacts: ${manifest.artifacts.length}`);
	io.out(`Executions: ${manifest.executions.length}`);
	if (manifest.signature) {
		io.out(`Signature: ${manifest.signature.algorithm} (${manifest.signature.signature_path}), fingerprint ${manifest.signature.public_key_fingerprint}`);
	} else {
		io.out('Signature: unsigned (version/run history only; not cryptographically authenticated)');
	}
	for (const art of manifest.artifacts) {
		io.out(`  - [${art.role}] ${art.path} (${art.sha256})`);
	}
	return 0;
}

function buildTrustAnchor(fingerprints: readonly string[]): PinnedKeyTrustAnchor | undefined {
	if (fingerprints.length === 0) return undefined;
	const valid: Sha256Digest[] = [];
	for (const fp of fingerprints) {
		if (!isValidSha256Digest(fp)) {
			throw new CliAuditError(`Invalid --trust-fingerprint "${fp}". Expected sha256-<64 lowercase hex>.`);
		}
		valid.push(fp);
	}
	return new PinnedKeyTrustAnchor(valid);
}

export interface PackageVerifyOptions {
	zipPath: string;
	publicKeyFile?: string;
	trustFingerprints: readonly string[];
	json?: boolean;
}

export async function runCliPackageVerify(options: PackageVerifyOptions, io: CliAuditIo): Promise<number> {
	const zipBytes = readZipBytes(options.zipPath);
	const publicKey = options.publicKeyFile ? loadPublicKeyFromFile(options.publicKeyFile) : undefined;
	const trustAnchor = buildTrustAnchor(options.trustFingerprints);
	const result = await verifyPackageZip({
		zipBytes,
		publicKey,
		trustAnchor,
	});

	const { report, manifest } = result;
	if (options.json) {
		io.out(JSON.stringify({
			package_id: manifest?.package_id ?? null,
			package_version: manifest?.package_version ?? null,
			package_kind: manifest?.package_kind ?? null,
			...report,
		}, null, 2));
	} else {
		io.out(`Inventory intact: ${String(report.inventory_intact)} (${report.inventory_status})`);
		io.out(`Signature valid: ${String(report.signature_valid)} (${report.signature_status})`);
		io.out(`Signer trusted: ${String(report.signer_trusted)} (${report.signer_trust_status})`);
		if (report.signature_status === 'unsigned') {
			io.out('Note: Unsigned package (integrity/version history only; not cryptographically authenticated).');
		}
		for (const warning of report.warnings) io.err(`warning: ${warning}`);
		for (const error of report.errors) io.err(`error: ${error}`);
	}

	const invalidSignature = report.signature_status === 'invalid' || report.signature_status === 'unsupported';
	return !report.inventory_intact || invalidSignature ? 1 : 0;
}

export async function runCliPackageExportManifest(
	options: { zipPath: string; outFile: string },
	io: CliAuditIo,
): Promise<number> {
	const zipBytes = readZipBytes(options.zipPath);
	const reader = openPackageZip(zipBytes);
	const manifestRes = await readPackageManifestFromReader(reader);
	if (!manifestRes.ok) {
		throw new CliAuditError(`Invalid package manifest: ${manifestRes.errors.join('; ')}`);
	}
	const outAbs = nodePath.resolve(options.outFile);
	fs.mkdirSync(nodePath.dirname(outAbs), { recursive: true });
	fs.writeFileSync(outAbs, `${canonicalJsonString(manifestRes.manifest)}\n`, 'utf8');
	io.out(`Exported package manifest for ${manifestRes.manifest.package_id}@${manifestRes.manifest.package_version} to ${options.outFile}.`);
	return 0;
}

export async function runCliPackageSign(
	options: { zipPath: string; outZip: string; signKeyFile: string; keyId?: string },
	io: CliAuditIo,
): Promise<number> {
	const zipBytes = readZipBytes(options.zipPath);
	const verified = await verifyPackageZip({ zipBytes });
	if (!verified.manifest || !verified.reader || !verified.report.inventory_intact) {
		const details = verified.report.errors.join('; ') || 'inventory verification failed';
		throw new CliAuditError(`Refusing to sign tampered or invalid package: ${details}`);
	}

	const payloadFiles = new Map<string, Uint8Array>();
	for (const artifact of verified.manifest.artifacts) {
		const bytes = await verified.reader.readBytes(artifact.path);
		if (!bytes) {
			throw new CliAuditError(`Missing artifact "${artifact.path}" while staging package for signing.`);
		}
		payloadFiles.set(artifact.path, bytes);
	}

	const unsignedManifest: PackageManifest = { ...verified.manifest };
	delete unsignedManifest.signature;

	const keyPair = await loadEphemeralSigningKeyFromFile(options.signKeyFile, options.keyId);
	try {
		const signer = new Ed25519Signer();
		const signed = await signPackageManifest({
			manifest: unsignedManifest,
			signer,
			key: keyPair.handle,
		});
		const signedZip = createPackageZip({
			manifest: signed.manifest,
			files: payloadFiles,
			signatureBytes: signed.signatureBytes,
		});
		const outAbs = nodePath.resolve(options.outZip);
		fs.mkdirSync(nodePath.dirname(outAbs), { recursive: true });
		fs.writeFileSync(outAbs, signedZip);
		io.out(
			`Signed package ${signed.manifest.package_id}@${signed.manifest.package_version} to ${options.outZip} (fingerprint ${keyPair.publicKey.public_key_fingerprint}).`,
		);
		return 0;
	} finally {
		keyPair.dispose();
	}
}

export interface PackageFre90213Options {
	zipPath: string;
	outFile: string;
	format?: string;
	publicKeyFile?: string;
	trustFingerprints: readonly string[];
}

export async function runCliPackageFre90213(
	options: PackageFre90213Options,
	io: CliAuditIo,
): Promise<number> {
	const format = options.format ?? 'md';
	if (format !== 'md' && format !== 'txt' && format !== 'json') {
		throw new CliAuditError(`Invalid --format "${format}". Choose md, txt, or json.`);
	}
	const zipBytes = readZipBytes(options.zipPath);
	const publicKey = options.publicKeyFile ? loadPublicKeyFromFile(options.publicKeyFile) : undefined;
	const trustAnchor = buildTrustAnchor(options.trustFingerprints);
	const verified = await verifyPackageZip({ zipBytes, publicKey, trustAnchor });
	if (!verified.manifest || !verified.reader) {
		throw new CliAuditError(
			`Cannot generate FRE 902(13) draft: ${verified.report.errors.join('; ') || 'invalid package archive'}.`,
		);
	}
	const draft = await buildFre90213CertificationDraftFromReader({
		manifest: verified.manifest,
		verification: verified.report,
		reader: verified.reader,
	});
	const content = format === 'md'
		? draft.markdown
		: format === 'txt'
			? draft.plain_text
			: `${JSON.stringify({
				draft_notice: draft.draft_notice,
				machine_verified: draft.machine_verified,
				unverified_external_executions: draft.unverified_external_executions,
				human_attested: draft.human_attested,
			}, null, 2)}\n`;

	const outAbs = nodePath.resolve(options.outFile);
	fs.mkdirSync(nodePath.dirname(outAbs), { recursive: true });
	fs.writeFileSync(outAbs, content, 'utf8');
	io.out(`Wrote FRE 902(13) certification draft (${format}) for ${verified.manifest.package_id}@${verified.manifest.package_version} to ${options.outFile}.`);
	return 0;
}
