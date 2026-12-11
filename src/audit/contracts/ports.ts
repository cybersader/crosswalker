/**
 * Dependency-injection port interfaces for v0.1.8 audit execution recording,
 * package assembly, and detached cryptographic attestation.
 *
 * Pure contracts only: zero filesystem, Obsidian vault, or crypto
 * implementations live here.
 */

import type {
	CANONICAL_JSON_PROFILE,
	ExecutionId,
	ExecutionOperation,
	ExecutionRecord,
	ExecutionStatus,
	PackageManifest,
	PackageVerificationReport,
	ReceiptDestination,
	Sha256Digest,
	SignatureAlgorithm,
	SignerTrustStatus,
} from './types';

/**
 * Thrown by `ExecutionStorePort.createOnce` when a receipt with the same
 * `execution_id` already exists. Receipts are immutable once written.
 */
export class ExecutionAlreadyExistsError extends Error {
	readonly executionId: ExecutionId;

	constructor(executionId: ExecutionId, message?: string) {
		super(message ?? `Execution record "${executionId}" already exists and cannot be overwritten.`);
		this.name = 'ExecutionAlreadyExistsError';
		this.executionId = executionId;
	}
}

export interface ExecutionReceiptLocation {
	execution_id: ExecutionId;
	destination: ReceiptDestination;
	/** Safe relative path (vault-relative) or adapter-reported location label. */
	path: string;
}

export interface ExecutionRecordSummary {
	execution_id: ExecutionId;
	parent_execution_id?: ExecutionId;
	operation: ExecutionOperation;
	status: ExecutionStatus;
	started_at: string;
	finished_at: string;
	path: string;
}

export interface ExecutionListFilter {
	operation?: ExecutionOperation;
	status?: ExecutionStatus;
	parent_execution_id?: ExecutionId;
	limit?: number;
}

/**
 * Create-once persistence port for terminal Execution Records.
 *
 * Default bound-run adapter writes `_crosswalker/executions/<execution-id>.json`
 * (kept after set deletion, no automatic expiry, no source-file copies).
 * Isolated stack builds bind a separate store destination chosen before the run.
 */
export interface ExecutionStorePort {
	/**
	 * Persist a terminal Execution Record exactly once.
	 * MUST throw `ExecutionAlreadyExistsError` if `record.execution_id` already exists.
	 */
	createOnce(record: ExecutionRecord): Promise<ExecutionReceiptLocation>;
	/** Retrieve an existing Execution Record by id, or null if not found. */
	get(executionId: ExecutionId): Promise<ExecutionRecord | null>;
	/** Check whether a receipt already exists for `executionId`. */
	has(executionId: ExecutionId): Promise<boolean>;
	/** List recorded terminal executions, newest first by convention. */
	list(filter?: ExecutionListFilter): Promise<readonly ExecutionRecordSummary[]>;
}

/**
 * Pure byte reader port over a vault, staged directory, or archive carrier.
 */
export interface ByteReaderPort {
	/** Read exact bytes at a safe relative path, returning null when absent. */
	readBytes(relativePath: string): Promise<Uint8Array | null>;
	/** Optional existence probe for a safe relative path. */
	exists?(relativePath: string): Promise<boolean>;
}

/**
 * Injectable wall clock for execution timing and manifest creation timestamps.
 */
export interface ClockPort {
	/** Return the current ISO 8601 UTC timestamp. */
	nowIso(): string;
}

/**
 * Injectable execution identifier generator.
 *
 * Implementations MUST stay independent of CLI deterministic clock or PRNG
 * flags so every real execution gets a distinct terminal receipt identity.
 */
export interface ExecutionIdGeneratorPort {
	nextExecutionId(): ExecutionId;
}

/**
 * Public verification key descriptor (never holds secret material).
 */
export interface PublicKeyDescriptor {
	algorithm: SignatureAlgorithm;
	key_id?: string;
	public_key_bytes: Uint8Array;
	public_key_fingerprint: Sha256Digest;
}

/**
 * Opaque per-operation signing key handle.
 *
 * Gate 3 D8 rule: Obsidian and OpenClast select keys per operation and never
 * persist private keys in vault files, plugin settings, or logs.
 */
export interface SigningKeyHandle {
	algorithm: SignatureAlgorithm;
	key_id?: string;
	public_key_fingerprint: Sha256Digest;
}

export interface DetachedSignatureResult {
	algorithm: SignatureAlgorithm;
	canonicalization: typeof CANONICAL_JSON_PROFILE;
	signature_bytes: Uint8Array;
	public_key_fingerprint: Sha256Digest;
	key_id?: string;
	signed_at?: string;
}

/**
 * Opt-in detached signer port over canonical UTF-8 manifest bytes.
 */
export interface SignerPort {
	readonly algorithm: SignatureAlgorithm;
	signCanonicalBytes(
		canonicalBytes: Uint8Array,
		key: SigningKeyHandle,
	): Promise<DetachedSignatureResult>;
}

/**
 * Trust-anchor evaluator answering `signer_trusted` independently of
 * cryptographic signature validity (`signature_valid`).
 */
export interface TrustAnchorPort {
	evaluateTrust(publicKey: PublicKeyDescriptor): Promise<SignerTrustStatus>;
}

export interface VerifyPackageInput {
	manifest: PackageManifest;
	/** Byte reader over the staged carrier containing the payload artifacts. */
	reader: ByteReaderPort;
	/** Detached signature bytes when the manifest declares `signature`. */
	signatureBytes?: Uint8Array | null;
	/** Public key provided for verification when the manifest is signed. */
	publicKey?: PublicKeyDescriptor | null;
	/** Optional trust anchor evaluator; absent yields `signer_trusted: false`. */
	trustAnchor?: TrustAnchorPort;
	/** Optional custom manifest path for self-inclusion checks. */
	manifestPath?: string;
}

/**
 * Package and detached-signature verifier port.
 *
 * `verifyPackage` MUST always return the three strictly separate trust verdicts
 * (`inventory_intact`, `signature_valid`, `signer_trusted`).
 */
export interface VerifierPort {
	verifySignature(
		canonicalBytes: Uint8Array,
		signatureBytes: Uint8Array,
		publicKey: PublicKeyDescriptor,
	): Promise<boolean>;
	verifyPackage(input: VerifyPackageInput): Promise<PackageVerificationReport>;
}
