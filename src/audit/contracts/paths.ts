/**
 * Safe relative path, identifier, digest, duplicate-path, and reserved
 * manifest-inventory path validators for v0.1.8 audit contracts.
 *
 * Pure browser-safe functions with zero Node `path` imports.
 */

import {
	DEFAULT_EXECUTIONS_DIR,
	PACKAGE_MANIFEST_FILENAME,
	PACKAGE_MANIFEST_SIGNATURE_FILENAME,
	type ExecutionId,
	type Sha256Digest,
} from './types';

export const SHA256_DIGEST_RE = /^sha256-[a-f0-9]{64}$/;
export const EXECUTION_ID_RE = /^exec-[A-Za-z0-9][A-Za-z0-9_-]{5,122}$/;
const WINDOWS_FORBIDDEN_CHAR_RE = /[<>:"|?*]/;
const WINDOWS_RESERVED_DEVICE_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function hasControlChar(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) return true;
	}
	return false;
}

export type PathValidationResult =
	| { valid: true }
	| { valid: false; reason: string };

export function isValidSha256Digest(value: unknown): value is Sha256Digest {
	return typeof value === 'string' && SHA256_DIGEST_RE.test(value);
}

export function isValidExecutionId(value: unknown): value is ExecutionId {
	return typeof value === 'string' && EXECUTION_ID_RE.test(value);
}

/**
 * Validate that a path is a canonical forward-slash relative path safe for
 * vaults, zip carriers, and cross-platform filesystems.
 */
export function validateSafeRelativePath(value: unknown): PathValidationResult {
	if (typeof value !== 'string' || value.length === 0) {
		return { valid: false, reason: 'path must be a non-empty string' };
	}
	if (hasControlChar(value)) {
		return { valid: false, reason: 'path must not contain control characters' };
	}
	if (value.includes('\\')) {
		return { valid: false, reason: 'path must use forward slashes and must not contain backslashes' };
	}
	if (value.startsWith('/')) {
		return { valid: false, reason: 'path must be relative and must not start with "/"' };
	}
	if (value.includes(':')) {
		return { valid: false, reason: 'path must not contain ":" or drive specifiers' };
	}
	if (WINDOWS_FORBIDDEN_CHAR_RE.test(value)) {
		return { valid: false, reason: 'path must not contain cross-platform forbidden characters (<, >, :, ", |, ?, *)' };
	}
	if (value.endsWith('/')) {
		return { valid: false, reason: 'path must not end with a trailing "/"' };
	}

	const segments = value.split('/');
	for (const segment of segments) {
		if (segment.length === 0) {
			return { valid: false, reason: 'path must not contain empty segments ("//")' };
		}
		if (segment === '.' || segment === '..') {
			return { valid: false, reason: `path must not contain "${segment}" traversal or dot segments` };
		}
		if (segment.endsWith('.') || segment.endsWith(' ')) {
			return { valid: false, reason: `path segment "${segment}" must not end with a dot or space` };
		}
		const baseName = segment.split('.', 1)[0].replace(/ +$/, '');
		if (WINDOWS_RESERVED_DEVICE_RE.test(baseName)) {
			return { valid: false, reason: `path segment "${segment}" uses a Windows reserved device name` };
		}
	}

	return { valid: true };
}

/** Return true if `value` is a valid safe relative path. */
export function isSafeRelativePath(value: unknown): value is string {
	return validateSafeRelativePath(value).valid;
}

/** Throw an Error if `value` is not a valid safe relative path. */
export function assertSafeRelativePath(value: string): void {
	const result = validateSafeRelativePath(value);
	if (!result.valid) {
		throw new Error(`Invalid relative path ${JSON.stringify(value)}: ${result.reason}`);
	}
}

/**
 * Return sorted unique duplicate paths found in `paths`. Empty when all paths
 * are distinct.
 */
export function findDuplicatePaths(paths: readonly string[]): string[] {
	const seen = new Set<string>();
	const duplicates = new Set<string>();
	for (const p of paths) {
		if (seen.has(p)) {
			duplicates.add(p);
		} else {
			seen.add(p);
		}
	}
	return [...duplicates].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Canonical default vault-relative path for a bound run's Execution Record:
 * `_crosswalker/executions/<execution-id>.json`.
 */
export function executionReceiptRelativePath(executionId: ExecutionId): string {
	if (!isValidExecutionId(executionId)) {
		throw new Error(`Invalid execution_id ${JSON.stringify(executionId)}: expected exec-<id> format`);
	}
	return `${DEFAULT_EXECUTIONS_DIR}/${executionId}.json`;
}

export interface ManifestReservedPathOptions {
	/** Relative path of the manifest itself. Defaults to `package-manifest.json`. */
	manifestPath?: string;
	/** Relative path of the detached signature file. Defaults to `package-manifest.json.sig`. */
	signaturePath?: string;
}

/**
 * Return true if `candidatePath` collides with the manifest itself or a
 * detached signature file, which must always be excluded from `artifacts[]`.
 */
export function isReservedManifestPath(
	candidatePath: string,
	options: ManifestReservedPathOptions = {},
): boolean {
	const candidateLower = candidatePath.toLowerCase();
	const manifestPath = options.manifestPath ?? PACKAGE_MANIFEST_FILENAME;
	const defaultSigPath = PACKAGE_MANIFEST_SIGNATURE_FILENAME;
	if (candidateLower === manifestPath.toLowerCase()) return true;
	if (candidateLower === PACKAGE_MANIFEST_FILENAME.toLowerCase()) return true;
	if (candidateLower === defaultSigPath.toLowerCase()) return true;
	if (options.signaturePath && candidateLower === options.signaturePath.toLowerCase()) return true;
	if (candidateLower === `${manifestPath}.sig`.toLowerCase()) return true;
	return false;
}
