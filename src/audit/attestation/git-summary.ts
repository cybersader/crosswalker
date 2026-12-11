/**
 * Deterministic Git commit message consumer for terminal Execution Records.
 *
 * Per Gate 3 D8 ratification:
 * - Git commit formatting is strictly opt-in and consumes a validated terminal
 *   `ExecutionRecord`.
 * - Non-succeeded records (`failed`, `cancelled`, `partial`) are refused by
 *   default unless the caller explicitly sets `allowNonSucceeded: true`.
 * - Unsigned runs are labeled honestly as run history / version history and
 *   never claim cryptographic authentication.
 *
 * Pure browser-safe module: zero Node builtins, zero shell execution.
 */

import {
	validateExecutionRecord,
	type ExecutionId,
	type ExecutionOperation,
	type ExecutionRecord,
	type ExecutionStatus,
} from '../contracts';

export interface GitCommitSummaryOptions {
	/**
	 * When false (default), refuses `failed`, `cancelled`, and `partial`
	 * Execution Records so incomplete runs are not accidentally committed as
	 * clean history. Set to true to explicitly record partial/failed history.
	 */
	allowNonSucceeded?: boolean;
	/** Optional single-line subject prefix. Defaults to `'crosswalker'`. */
	subjectPrefix?: string;
	/**
	 * Marks whether an external cryptographic signature workflow accompanies
	 * this run. Defaults to `false`, emitting explicit unsigned run-history
	 * wording.
	 */
	attested?: boolean;
}

export interface ExecutionOutputCounts {
	state: 'recorded' | 'not_reached';
	total: number;
	created: number;
	updated: number;
	kept: number;
	deleted: number;
	reason?: string;
}

export interface ExecutionGitCommitSummary {
	subject: string;
	body: string;
	message: string;
	execution_id: ExecutionId;
	operation: ExecutionOperation;
	status: ExecutionStatus;
	attested: boolean;
	output_counts: ExecutionOutputCounts;
}

function sanitizeSingleLine(value: string): string {
	return value.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function summarizeOutputs(record: ExecutionRecord): ExecutionOutputCounts {
	if (record.outputs.state === 'not_reached') {
		return {
			state: 'not_reached',
			total: 0,
			created: 0,
			updated: 0,
			kept: 0,
			deleted: 0,
			...(record.outputs.reason !== undefined ? { reason: record.outputs.reason } : {}),
		};
	}

	let created = 0;
	let updated = 0;
	let kept = 0;
	let deleted = 0;
	for (const item of record.outputs.items) {
		switch (item.action) {
			case 'created':
				created += 1;
				break;
			case 'updated':
				updated += 1;
				break;
			case 'kept':
				kept += 1;
				break;
			case 'deleted':
				deleted += 1;
				break;
		}
	}

	return {
		state: 'recorded',
		total: record.outputs.items.length,
		created,
		updated,
		kept,
		deleted,
	};
}

/**
 * Build a deterministic structured Git commit summary (subject, body, and full
 * LF-normalized commit message) from a validated `ExecutionRecord`.
 */
export function buildExecutionGitCommitSummary(
	record: ExecutionRecord,
	options: GitCommitSummaryOptions = {},
): ExecutionGitCommitSummary {
	const validation = validateExecutionRecord(record);
	if (!validation.valid) {
		throw new Error(
			`Cannot format Git commit message for invalid ExecutionRecord: ${validation.errors.join('; ')}`,
		);
	}

	if (record.status !== 'succeeded' && !options.allowNonSucceeded) {
		throw new Error(
			`Refusing to format Git commit message for ExecutionRecord "${record.execution_id}" with status "${record.status}". Pass { allowNonSucceeded: true } to explicitly record non-succeeded run history.`,
		);
	}

	const rawPrefix = options.subjectPrefix ?? 'crosswalker';
	const prefix = sanitizeSingleLine(rawPrefix);
	if (prefix.length === 0) {
		throw new Error('subjectPrefix must be a non-empty string.');
	}

	const attested = options.attested ?? false;
	const outputCounts = summarizeOutputs(record);

	const outputSummaryClause = outputCounts.state === 'not_reached'
		? 'outputs not reached'
		: `${outputCounts.total} ${outputCounts.total === 1 ? 'output' : 'outputs'}`;

	const subject = `${prefix}(${record.operation}): ${record.status} ${record.execution_id} (${outputSummaryClause})`;

	const lines: string[] = [];

	// Honest Gate 3 D8 attestation wording
	if (attested) {
		lines.push(
			'Attestation: external cryptographic signature workflow enabled (verify detached Package Manifest signature independently).',
		);
	} else {
		lines.push(
			'Attestation: unsigned run history (version history only; not cryptographically authenticated).',
		);
	}
	lines.push('');

	// Core run identity and policy
	lines.push(`Execution-ID: ${record.execution_id}`);
	if (record.parent_execution_id) {
		lines.push(`Parent-Execution-ID: ${record.parent_execution_id}`);
	}
	lines.push(`Operation: ${record.operation}`);
	lines.push(`Status: ${record.status}`);
	lines.push(`Started-At: ${record.started_at}`);
	lines.push(`Finished-At: ${record.finished_at}`);
	if (record.destination) {
		lines.push(`Destination: ${record.destination}`);
	}
	if (record.import_set_id) {
		lines.push(`Import-Set-ID: ${record.import_set_id}`);
	}
	if (record.producer) {
		const versionPart = record.producer.version ? ` ${record.producer.version}` : '';
		lines.push(`Producer: ${record.producer.kind} / ${record.producer.name}${versionPart}`);
	}

	const policyParts = [
		`target=${record.write_policy.target_kind}`,
		`overwrite=${record.write_policy.overwrite_mode}`,
	];
	if (record.write_policy.receipt_destination) {
		policyParts.push(`receipt=${record.write_policy.receipt_destination}`);
	}
	if (record.write_policy.source_copy) {
		policyParts.push(`source_copy=${record.write_policy.source_copy}`);
	}
	lines.push(`Write-Policy: ${policyParts.join(', ')}`);

	// Recipe digest (full normalized recipe_document_digest)
	if (record.recipe) {
		lines.push('');
		lines.push(`Recipe-ID: ${record.recipe.id}`);
		lines.push(`Recipe-Document-Digest: ${record.recipe.recipe_document_digest}`);
		if (record.recipe.source) {
			lines.push(`Recipe-Source: ${record.recipe.source}`);
		}
	}

	// Optional MappingSet identity and digests
	if (record.mapping_set) {
		lines.push('');
		lines.push(`Mapping-Set-ID: ${record.mapping_set.mapping_set_id}`);
		if (record.mapping_set.mapping_set_version) {
			lines.push(`Mapping-Set-Version: ${record.mapping_set.mapping_set_version}`);
		}
		if (record.mapping_set.assertion_count !== undefined) {
			lines.push(`Mapping-Set-Assertions: ${record.mapping_set.assertion_count}`);
		}
		if (record.mapping_set.membership_digest) {
			lines.push(`Mapping-Set-Membership-Digest: ${record.mapping_set.membership_digest}`);
		}
		if (record.mapping_set.content_digest) {
			lines.push(`Mapping-Set-Content-Digest: ${record.mapping_set.content_digest}`);
		}
	}

	// Inputs
	lines.push('');
	lines.push(`Inputs (${record.inputs.length}):`);
	if (record.inputs.length === 0) {
		lines.push('- none');
	} else {
		for (const input of record.inputs) {
			const sizePart = input.byte_length !== undefined ? ` (${input.byte_length} bytes)` : '';
			const pathPart = input.path ? ` [${input.path}]` : '';
			lines.push(`- [${input.role}] ${sanitizeSingleLine(input.label)}${pathPart}: ${input.sha256}${sizePart}`);
		}
	}

	// Outputs summary
	lines.push('');
	if (outputCounts.state === 'not_reached') {
		const reasonPart = outputCounts.reason ? ` (${sanitizeSingleLine(outputCounts.reason)})` : '';
		lines.push(`Outputs: not_reached${reasonPart}`);
	} else {
		lines.push(
			`Outputs: total=${outputCounts.total}, created=${outputCounts.created}, updated=${outputCounts.updated}, kept=${outputCounts.kept}, deleted=${outputCounts.deleted}`,
		);
	}

	// Validation summary
	const valParts = [
		`status=${record.validation.status}`,
		`checked=${record.validation.checked_count}`,
		`passed=${record.validation.passed_count}`,
		`failed=${record.validation.failed_count}`,
	];
	if (record.validation.warning_count !== undefined) {
		valParts.push(`warnings=${record.validation.warning_count}`);
	}
	lines.push(`Validation: ${valParts.join(', ')}`);

	// Diagnostics counts
	lines.push(`Diagnostics: warnings=${record.warnings.length}, errors=${record.errors.length}`);

	const body = lines.join('\n');
	const message = `${subject}\n\n${body}\n`;

	return {
		subject,
		body,
		message,
		execution_id: record.execution_id,
		operation: record.operation,
		status: record.status,
		attested,
		output_counts: outputCounts,
	};
}

/**
 * Format a deterministic Git commit message (`<subject>\n\n<body>\n`) for a
 * validated `ExecutionRecord`.
 */
export function formatExecutionGitCommitMessage(
	record: ExecutionRecord,
	options: GitCommitSummaryOptions = {},
): string {
	return buildExecutionGitCommitSummary(record, options).message;
}
