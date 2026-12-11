/**
 * AJV 2020-12 schema + semantic invariant validators and JSON codecs for
 * Execution Records and Package Manifests.
 *
 * Self-contained and browser-safe: compiles lazily on first call and reuses the
 * repository's `ajv/dist/2020` and `ajv-formats` packages without pulling in
 * Node builtins or unrelated Tier 1/recipe modules.
 */

import Ajv2020 from 'ajv/dist/2020';
import type { ErrorObject, ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';

import executionRecordSchema from '../../../spec/execution-record.schema.json';
import packageManifestSchema from '../../../spec/package-manifest.schema.json';
import { canonicalJsonString } from './canonical-json';
import {
	findDuplicatePaths,
	isReservedManifestPath,
	validateSafeRelativePath,
	type ManifestReservedPathOptions,
} from './paths';
import {
	PACKAGE_MANIFEST_FILENAME,
	type ExecutionRecord,
	type PackageManifest,
} from './types';

export interface AuditValidationResult {
	valid: boolean;
	errors: string[];
	rawErrors?: ErrorObject[];
}

export type AuditParseResult<T> =
	| { ok: true; value: T }
	| { ok: false; errors: string[] };

export type ValidatePackageManifestOptions = ManifestReservedPathOptions;

let ajvInstance: Ajv2020 | null = null;
let validateExecutionRecordSchema: ValidateFunction<ExecutionRecord> | null = null;
let validatePackageManifestSchema: ValidateFunction<PackageManifest> | null = null;

function ensureCompiled(): void {
	if (ajvInstance) return;
	ajvInstance = new Ajv2020({
		allErrors: true,
		strict: false,
		useDefaults: false,
	});
	addFormats(ajvInstance);

	validateExecutionRecordSchema = ajvInstance.compile<ExecutionRecord>(executionRecordSchema);
	validatePackageManifestSchema = ajvInstance.compile<PackageManifest>(packageManifestSchema);
}

function formatAjvError(err: ErrorObject): string {
	const path = err.instancePath || '(root)';
	const message = err.message ?? 'invalid value';
	if (err.keyword === 'additionalProperties' && err.params && 'additionalProperty' in err.params) {
		const prop = String((err.params as { additionalProperty: unknown }).additionalProperty);
		return `${path}: unexpected property "${prop}"`;
	}
	if (err.params && 'allowedValues' in err.params) {
		const allowed = (err.params as { allowedValues: unknown[] }).allowedValues;
		return `${path}: ${message} (allowed: ${JSON.stringify(allowed)})`;
	}
	return `${path}: ${message}`;
}

function checkRelativePathField(pathValue: unknown, location: string, errors: string[]): void {
	if (typeof pathValue !== 'string') return;
	const check = validateSafeRelativePath(pathValue);
	if (!check.valid) {
		errors.push(`${location}: ${check.reason}`);
	}
}

/**
 * Validate an Execution Record against `spec/execution-record.schema.json`
 * plus semantic invariants (safe relative paths, no duplicate output paths,
 * non-decreasing timestamps, and consistent validation counts).
 */
export function validateExecutionRecord(input: unknown): AuditValidationResult {
	ensureCompiled();
	const validator = validateExecutionRecordSchema!;
	const schemaValid = Boolean(validator(input));
	const rawErrors = validator.errors ? [...validator.errors] : undefined;
	const errors = (rawErrors ?? []).map(formatAjvError);

	if (input && typeof input === 'object' && !Array.isArray(input)) {
		const rec = input as Record<string, unknown>;

		if (rec.destination !== undefined) {
			checkRelativePathField(rec.destination, '/destination', errors);
		}

		if (Array.isArray(rec.inputs)) {
			const inputs: readonly unknown[] = rec.inputs;
			for (let i = 0; i < inputs.length; i++) {
				const item = inputs[i];
				if (item && typeof item === 'object' && !Array.isArray(item)) {
					const pathVal = (item as Record<string, unknown>).path;
					if (pathVal !== undefined) {
						checkRelativePathField(pathVal, `/inputs/${i}/path`, errors);
					}
				}
			}
		}

		if (rec.outputs && typeof rec.outputs === 'object' && !Array.isArray(rec.outputs)) {
			const outputs = rec.outputs as Record<string, unknown>;
			if (outputs.state === 'recorded' && Array.isArray(outputs.items)) {
				const items: readonly unknown[] = outputs.items;
				const outputPaths: string[] = [];
				for (let i = 0; i < items.length; i++) {
					const item = items[i];
					if (item && typeof item === 'object' && !Array.isArray(item)) {
						const pathVal = (item as Record<string, unknown>).path;
						checkRelativePathField(pathVal, `/outputs/items/${i}/path`, errors);
						if (typeof pathVal === 'string') {
							outputPaths.push(pathVal);
						}
					}
				}
				for (const dup of findDuplicatePaths(outputPaths)) {
					errors.push(`/outputs/items: duplicate output path "${dup}"`);
				}
			}
		}

		for (const field of ['warnings', 'errors'] as const) {
			const rawList = rec[field];
			if (Array.isArray(rawList)) {
				const list: readonly unknown[] = rawList;
				for (let i = 0; i < list.length; i++) {
					const diag = list[i];
					if (diag && typeof diag === 'object' && !Array.isArray(diag)) {
						const pathVal = (diag as Record<string, unknown>).path;
						if (pathVal !== undefined) {
							checkRelativePathField(pathVal, `/${field}/${i}/path`, errors);
						}
					}
				}
			}
		}

		if (typeof rec.started_at === 'string' && typeof rec.finished_at === 'string') {
			const startedMs = Date.parse(rec.started_at);
			const finishedMs = Date.parse(rec.finished_at);
			if (!Number.isNaN(startedMs) && !Number.isNaN(finishedMs) && finishedMs < startedMs) {
				errors.push('/finished_at: finished_at must not precede started_at');
			}
		}

		if (rec.validation && typeof rec.validation === 'object' && !Array.isArray(rec.validation)) {
			const val = rec.validation as Record<string, unknown>;
			if (
				typeof val.checked_count === 'number' &&
				typeof val.passed_count === 'number' &&
				typeof val.failed_count === 'number' &&
				val.passed_count + val.failed_count > val.checked_count
			) {
				errors.push('/validation: passed_count + failed_count must not exceed checked_count');
			}
		}
	}

	const deduped = [...new Set(errors)];
	return {
		valid: schemaValid && deduped.length === 0,
		errors: deduped,
		rawErrors,
	};
}

export function isExecutionRecord(input: unknown): input is ExecutionRecord {
	return validateExecutionRecord(input).valid;
}

export function parseExecutionRecord(jsonText: string): AuditParseResult<ExecutionRecord> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(jsonText);
	} catch (err) {
		return {
			ok: false,
			errors: [`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`],
		};
	}
	const result = validateExecutionRecord(parsed);
	if (!result.valid) {
		return { ok: false, errors: result.errors };
	}
	return { ok: true, value: parsed as ExecutionRecord };
}

export function serializeExecutionRecord(record: ExecutionRecord): string {
	const result = validateExecutionRecord(record);
	if (!result.valid) {
		throw new Error(`Cannot serialize invalid ExecutionRecord: ${result.errors.join('; ')}`);
	}
	return canonicalJsonString(record);
}

/**
 * Validate a Package Manifest against `spec/package-manifest.schema.json`
 * plus semantic invariants:
 * - Safe relative paths on every artifact and detached signature path
 * - No duplicate artifact paths
 * - Manifest file and detached signature file strictly excluded from `artifacts[]`
 */
export function validatePackageManifest(
	input: unknown,
	options: ValidatePackageManifestOptions = {},
): AuditValidationResult {
	ensureCompiled();
	const validator = validatePackageManifestSchema!;
	const schemaValid = Boolean(validator(input));
	const rawErrors = validator.errors ? [...validator.errors] : undefined;
	const errors = (rawErrors ?? []).map(formatAjvError);

	if (input && typeof input === 'object' && !Array.isArray(input)) {
		const manifest = input as Record<string, unknown>;
		const effectiveManifestPath = options.manifestPath ?? PACKAGE_MANIFEST_FILENAME;

		let declaredSigPath: string | undefined;
		if (manifest.signature && typeof manifest.signature === 'object' && !Array.isArray(manifest.signature)) {
			const sig = manifest.signature as Record<string, unknown>;
			if (sig.signature_path !== undefined) {
				checkRelativePathField(sig.signature_path, '/signature/signature_path', errors);
				if (typeof sig.signature_path === 'string') {
					declaredSigPath = sig.signature_path;
					if (declaredSigPath.toLowerCase() === effectiveManifestPath.toLowerCase()) {
						errors.push(
							`/signature/signature_path: detached signature path must not collide with the manifest path ("${effectiveManifestPath}")`,
						);
					}
				}
			}
		}

		const reservedOptions: ManifestReservedPathOptions = {
			manifestPath: effectiveManifestPath,
			signaturePath: options.signaturePath ?? declaredSigPath,
		};

		if (Array.isArray(manifest.artifacts)) {
			const artifacts: readonly unknown[] = manifest.artifacts;
			const artifactPaths: string[] = [];
			for (let i = 0; i < artifacts.length; i++) {
				const artifact = artifacts[i];
				if (artifact && typeof artifact === 'object' && !Array.isArray(artifact)) {
					const pathVal = (artifact as Record<string, unknown>).path;
					checkRelativePathField(pathVal, `/artifacts/${i}/path`, errors);
					if (typeof pathVal === 'string') {
						artifactPaths.push(pathVal);
						if (isReservedManifestPath(pathVal, reservedOptions)) {
							errors.push(
								`/artifacts/${i}/path: manifest and detached signature files must be excluded from payload inventory ("${pathVal}")`,
							);
						}
					}
				}
			}

			for (const dup of findDuplicatePaths(artifactPaths)) {
				errors.push(`/artifacts: duplicate artifact path "${dup}"`);
			}
		}
	}

	const deduped = [...new Set(errors)];
	return {
		valid: schemaValid && deduped.length === 0,
		errors: deduped,
		rawErrors,
	};
}

export function isPackageManifest(
	input: unknown,
	options: ValidatePackageManifestOptions = {},
): input is PackageManifest {
	return validatePackageManifest(input, options).valid;
}

export function parsePackageManifest(
	jsonText: string,
	options: ValidatePackageManifestOptions = {},
): AuditParseResult<PackageManifest> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(jsonText);
	} catch (err) {
		return {
			ok: false,
			errors: [`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`],
		};
	}
	const result = validatePackageManifest(parsed, options);
	if (!result.valid) {
		return { ok: false, errors: result.errors };
	}
	return { ok: true, value: parsed as PackageManifest };
}

export function serializePackageManifest(
	manifest: PackageManifest,
	options: ValidatePackageManifestOptions = {},
): string {
	const result = validatePackageManifest(manifest, options);
	if (!result.valid) {
		throw new Error(`Cannot serialize invalid PackageManifest: ${result.errors.join('; ')}`);
	}
	return canonicalJsonString(manifest);
}
