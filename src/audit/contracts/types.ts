/**
 * Frozen v0.1.8 audit contract types and constants.
 *
 * Pure TypeScript definitions shared across browser/Obsidian, CLI, and external
 * verifiers. Zero Node or Obsidian runtime dependencies.
 */

export const EXECUTION_RECORD_SCHEMA_ID = 'https://crosswalker.dev/spec/execution-record.schema.json' as const;
export const EXECUTION_RECORD_SCHEMA_VERSION = '1.0.0' as const;

export const PACKAGE_MANIFEST_SCHEMA_ID = 'https://crosswalker.dev/spec/package-manifest.schema.json' as const;
export const PACKAGE_MANIFEST_SCHEMA_VERSION = '1.0.0' as const;

export const CANONICAL_JSON_PROFILE = 'crosswalker-canonical-json-v1' as const;
export const DEFAULT_EXECUTIONS_DIR = '_crosswalker/executions' as const;
export const PACKAGE_MANIFEST_FILENAME = 'package-manifest.json' as const;
export const PACKAGE_MANIFEST_SIGNATURE_FILENAME = 'package-manifest.json.sig' as const;

/** Lowercase hex SHA-256 digest in Crosswalker wire syntax (`sha256-<64 hex>`). */
export type Sha256Digest = `sha256-${string}`;

/** Filename-safe terminal execution identifier (`exec-...`). */
export type ExecutionId = `exec-${string}`;

/** Durable ownership import-set identifier (`iset-<6 lowercase alnum>`). */
export type ImportSetId = `iset-${string}`;

export const EXECUTION_OPERATIONS = [
	'import',
	'replay',
	'crosswalk-import',
	'export',
	'stack-build',
] as const;
export type ExecutionOperation = (typeof EXECUTION_OPERATIONS)[number];

export const EXECUTION_STATUSES = [
	'succeeded',
	'failed',
	'cancelled',
	'partial',
] as const;
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];

export const EXECUTION_PRODUCER_KINDS = [
	'plugin-engine',
	'cli',
	'external-cli',
	'agent',
	'other',
] as const;
export type ExecutionProducerKind = (typeof EXECUTION_PRODUCER_KINDS)[number];

export const EXECUTION_INPUT_ROLES = [
	'source',
	'recipe',
	'stack',
	'bindings',
	'catalog',
	'mappings',
	'license',
	'other',
] as const;
export type ExecutionInputRole = (typeof EXECUTION_INPUT_ROLES)[number];

export const RECIPE_SOURCES = ['built-in', 'vault', 'file', 'inline'] as const;
export type RecipeSourceKind = (typeof RECIPE_SOURCES)[number];

export const WRITE_OVERWRITE_MODES = ['skip', 'replace', 'error'] as const;
export type WriteOverwriteMode = (typeof WRITE_OVERWRITE_MODES)[number];

export const WRITE_TARGET_KINDS = [
	'active-vault',
	'isolated-zip',
	'external-directory',
	'stdout',
	'none',
] as const;
export type WriteTargetKind = (typeof WRITE_TARGET_KINDS)[number];

export const RECEIPT_DESTINATIONS = [
	'vault-executions',
	'separate-file',
	'memory',
] as const;
export type ReceiptDestination = (typeof RECEIPT_DESTINATIONS)[number];

export const SOURCE_COPY_POLICIES = ['none', 'retained'] as const;
export type SourceCopyPolicy = (typeof SOURCE_COPY_POLICIES)[number];

export const EXECUTION_OUTPUT_ACTIONS = [
	'created',
	'updated',
	'kept',
	'deleted',
] as const;
export type ExecutionOutputAction = (typeof EXECUTION_OUTPUT_ACTIONS)[number];

export const VALIDATION_STATUSES = [
	'passed',
	'failed',
	'skipped',
	'not_reached',
] as const;
export type ValidationStatus = (typeof VALIDATION_STATUSES)[number];

export const PACKAGE_KINDS = ['release', 'audit-snapshot'] as const;
export type PackageKind = (typeof PACKAGE_KINDS)[number];

export const PACKAGE_ARTIFACT_ROLES = [
	'concept-note',
	'junction-note',
	'crosswalk-edge',
	'mapping-set',
	'mapping-table',
	'recipe',
	'stack',
	'execution-record',
	'query',
	'license',
	'documentation',
	'asset',
	'other',
] as const;
export type PackageArtifactRole = (typeof PACKAGE_ARTIFACT_ROLES)[number];

export const SIGNATURE_ALGORITHMS = ['ed25519'] as const;
export type SignatureAlgorithm = (typeof SIGNATURE_ALGORITHMS)[number];

export interface ExecutionProducerInfo {
	kind: ExecutionProducerKind;
	name: string;
	version?: string;
}

export interface ExecutionInputSelectors {
	format?: string;
	sheet?: string;
	header_row?: number;
	iterator?: string;
	filter?: string;
}

export interface ExecutionInput {
	role: ExecutionInputRole;
	label: string;
	path?: string;
	sha256: Sha256Digest;
	byte_length?: number;
	media_type?: string;
	selectors?: ExecutionInputSelectors;
}

export interface ExecutionRecipeRef {
	id: string;
	/** Full normalized canonical recipe document digest (not compatibility stamp). */
	recipe_document_digest: Sha256Digest;
	source?: RecipeSourceKind;
}

export interface ExecutionMappingSetRef {
	mapping_set_id: string;
	id_origin?: 'declared' | 'minted';
	mapping_set_version?: string;
	import_set_id?: ImportSetId;
	assertion_count?: number;
	membership_digest?: Sha256Digest;
	content_digest?: Sha256Digest;
}

export interface ExecutionWritePolicy {
	overwrite_mode: WriteOverwriteMode;
	target_kind: WriteTargetKind;
	receipt_destination?: ReceiptDestination;
	source_copy?: SourceCopyPolicy;
}

export interface ExecutionOutputWrittenItem {
	path: string;
	action: 'created' | 'updated' | 'kept';
	sha256: Sha256Digest;
	previous_sha256?: Sha256Digest;
	byte_length?: number;
	curie?: string;
	kind?: string;
}

export interface ExecutionOutputDeletedItem {
	path: string;
	action: 'deleted';
	previous_sha256?: Sha256Digest;
	byte_length?: number;
	curie?: string;
	kind?: string;
}

export type ExecutionOutputItem = ExecutionOutputWrittenItem | ExecutionOutputDeletedItem;

export interface ExecutionOutputsNotReached {
	state: 'not_reached';
	reason?: string;
}

export interface ExecutionOutputsRecorded {
	state: 'recorded';
	items: ExecutionOutputItem[];
}

export type ExecutionOutputs = ExecutionOutputsNotReached | ExecutionOutputsRecorded;

export interface ExecutionValidationSummary {
	status: ValidationStatus;
	checked_count: number;
	passed_count: number;
	failed_count: number;
	warning_count?: number;
	schema_ids?: string[];
}

export interface ExecutionDiagnostic {
	code: string;
	message: string;
	path?: string;
	row?: number;
	stage?: string;
}

export interface ExecutionRecord {
	schema_version: typeof EXECUTION_RECORD_SCHEMA_VERSION;
	execution_id: ExecutionId;
	parent_execution_id?: ExecutionId;
	operation: ExecutionOperation;
	status: ExecutionStatus;
	started_at: string;
	finished_at: string;
	producer?: ExecutionProducerInfo;
	inputs: ExecutionInput[];
	recipe?: ExecutionRecipeRef;
	mapping_set?: ExecutionMappingSetRef;
	import_set_id?: ImportSetId;
	destination?: string;
	write_policy: ExecutionWritePolicy;
	outputs: ExecutionOutputs;
	validation: ExecutionValidationSummary;
	warnings: ExecutionDiagnostic[];
	errors: ExecutionDiagnostic[];
	trace_id?: string;
}

export interface PackageArtifact {
	role: PackageArtifactRole;
	path: string;
	sha256: Sha256Digest;
	byte_length?: number;
	media_type?: string;
	curie?: string;
	identity?: string;
	license?: string;
	attribution?: string;
	execution_id?: ExecutionId;
}

export interface PackageDependency {
	package_id: string;
	version_range: string;
	required?: boolean;
	sha256?: Sha256Digest;
}

export interface DetachedSignatureMetadata {
	algorithm: SignatureAlgorithm;
	canonicalization: typeof CANONICAL_JSON_PROFILE;
	signature_path: string;
	key_id?: string;
	public_key_fingerprint: Sha256Digest;
	signed_at?: string;
}

export interface PackageManifest {
	schema_version: typeof PACKAGE_MANIFEST_SCHEMA_VERSION;
	package_id: string;
	package_version: string;
	package_kind: PackageKind;
	created_at: string;
	title: string;
	description?: string;
	publisher?: string;
	license?: string;
	attribution?: string;
	artifacts: PackageArtifact[];
	dependencies: PackageDependency[];
	executions: ExecutionId[];
	signature?: DetachedSignatureMetadata;
}

export type InventoryStatus = 'intact' | 'corrupted';
export type SignatureStatus = 'valid' | 'invalid' | 'unsigned' | 'unsupported' | 'not_applicable';
export type SignerTrustStatus = 'trusted' | 'untrusted' | 'unknown' | 'not_applicable';

/**
 * Three strictly separate verification verdicts. Never collapsed into a single
 * boolean so unsigned or untrusted packages cannot be mistaken for authenticated
 * audit evidence.
 */
export interface PackageTrustVerdicts {
	inventory_intact: boolean;
	signature_valid: boolean;
	signer_trusted: boolean;
}

export interface PackageVerificationReport extends PackageTrustVerdicts {
	/** Distinct carrier paths that failed inventory checks, not parsed from error text. */
	affected_files?: string[];
	inventory_status: InventoryStatus;
	signature_status: SignatureStatus;
	signer_trust_status: SignerTrustStatus;
	errors: string[];
	warnings: string[];
}
