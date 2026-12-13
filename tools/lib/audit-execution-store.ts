/**
 * Node filesystem create-once `FsExecutionStore` (and durable `FsAuditEventSink`)
 * for CLI and Node workflows.
 *
 * Uses atomic exclusive file creation (`flag: 'wx'`) so concurrent or repeated
 * writes for the same `execution_id` (or target receipt file) cleanly throw
 * `ExecutionAlreadyExistsError` without ever truncating or overwriting an
 * existing receipt.
 */

import * as fs from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import * as path from 'node:path';
import { verifyCliOutput } from './cli-output';
import {
	DEFAULT_EXECUTIONS_DIR,
	ExecutionAlreadyExistsError,
	executionReceiptRelativePath,
	isValidExecutionId,
	parseExecutionRecord,
	serializeExecutionRecord,
	type ExecutionId,
	type ExecutionListFilter,
	type ExecutionReceiptLocation,
	type ExecutionRecord,
	type ExecutionRecordSummary,
	type ReceiptDestination,
} from '../../src/audit/contracts';
import {
	filterAndSortExecutionSummaries,
	toExecutionRecordSummary,
	type AuditEventSink,
	type SyncExecutionStorePort,
} from '../../src/audit/execution';

type FsStoreMode =
	| { kind: 'vault'; vaultRoot: string; baseDir: string }
	| { kind: 'directory'; dirPath: string; labelPrefix?: string }
	| { kind: 'file'; filePath: string; label?: string };

function isEexist(error: unknown): boolean {
	return (
		typeof error === 'object' &&
		error !== null &&
		'code' in error &&
		(error as { code?: unknown }).code === 'EEXIST'
	);
}

function isEnoent(error: unknown): boolean {
	return (
		typeof error === 'object' &&
		error !== null &&
		'code' in error &&
		(error as { code?: unknown }).code === 'ENOENT'
	);
}

/**
 * Node filesystem create-once execution receipt store using atomic `wx` writes.
 *
 * Supports:
 * - `FsExecutionStore.forVault(vaultRoot)`: default `<vaultRoot>/_crosswalker/executions/<execution-id>.json`
 * - `FsExecutionStore.forDirectory(dirPath)`: external directory `<dirPath>/<execution-id>.json`
 * - `FsExecutionStore.forFile(filePath)`: single caller-selected separate receipt file
 */
export class FsExecutionStore implements SyncExecutionStorePort {
	private readonly mode: FsStoreMode;

	private constructor(mode: FsStoreMode) {
		this.mode = mode;
	}

	static forVault(vaultRoot: string, baseDir: string = DEFAULT_EXECUTIONS_DIR): FsExecutionStore {
		return new FsExecutionStore({
			kind: 'vault',
			vaultRoot: path.resolve(vaultRoot),
			baseDir,
		});
	}

	static forDirectory(dirPath: string, options: { labelPrefix?: string } = {}): FsExecutionStore {
		return new FsExecutionStore({
			kind: 'directory',
			dirPath: path.resolve(dirPath),
			...(options.labelPrefix ? { labelPrefix: options.labelPrefix } : {}),
		});
	}

	static forFile(filePath: string, options: { label?: string } = {}): FsExecutionStore {
		return new FsExecutionStore({
			kind: 'file',
			filePath: path.resolve(filePath),
			...(options.label ? { label: options.label } : {}),
		});
	}

	private resolveTarget(executionId: ExecutionId): {
		absPath: string;
		reportedPath: string;
		destination: ReceiptDestination;
	} {
		if (!isValidExecutionId(executionId)) {
			throw new Error(`Invalid execution_id ${JSON.stringify(executionId)}: expected exec-<id> format`);
		}
		if (this.mode.kind === 'vault') {
			const rel =
				this.mode.baseDir === DEFAULT_EXECUTIONS_DIR
					? executionReceiptRelativePath(executionId)
					: `${this.mode.baseDir}/${executionId}.json`;
			return {
				absPath: path.join(this.mode.vaultRoot, ...rel.split('/')),
				reportedPath: rel,
				destination: 'vault-executions',
			};
		}
		if (this.mode.kind === 'directory') {
			const fileName = `${executionId}.json`;
			const reportedPath = this.mode.labelPrefix
				? `${this.mode.labelPrefix.replace(/\/+$/, '')}/${fileName}`
				: fileName;
			return {
				absPath: path.join(this.mode.dirPath, fileName),
				reportedPath,
				destination: 'separate-file',
			};
		}
		return {
			absPath: this.mode.filePath,
			reportedPath: this.mode.label ?? path.basename(this.mode.filePath),
			destination: 'separate-file',
		};
	}

	/** Absolute path where `executionId` is stored on disk. */
	absolutePathFor(executionId: ExecutionId): string {
		return this.resolveTarget(executionId).absPath;
	}

	async createOnce(record: ExecutionRecord): Promise<ExecutionReceiptLocation> {
		const canonical = serializeExecutionRecord(record);
		const target = this.resolveTarget(record.execution_id);
		await fsPromises.mkdir(path.dirname(target.absPath), { recursive: true });
		try {
			await fsPromises.writeFile(target.absPath, canonical, { encoding: 'utf8', flag: 'wx' });
			verifyCliOutput(target.absPath, canonical);
		} catch (error) {
			if (isEexist(error)) {
				throw new ExecutionAlreadyExistsError(record.execution_id);
			}
			throw error;
		}
		return {
			execution_id: record.execution_id,
			destination: target.destination,
			path: target.reportedPath,
		};
	}

	createOnceSync(record: ExecutionRecord): ExecutionReceiptLocation {
		const canonical = serializeExecutionRecord(record);
		const target = this.resolveTarget(record.execution_id);
		fs.mkdirSync(path.dirname(target.absPath), { recursive: true });
		try {
			fs.writeFileSync(target.absPath, canonical, { encoding: 'utf8', flag: 'wx' });
			verifyCliOutput(target.absPath, canonical);
		} catch (error) {
			if (isEexist(error)) {
				throw new ExecutionAlreadyExistsError(record.execution_id);
			}
			throw error;
		}
		return {
			execution_id: record.execution_id,
			destination: target.destination,
			path: target.reportedPath,
		};
	}

	async get(executionId: ExecutionId): Promise<ExecutionRecord | null> {
		if (!isValidExecutionId(executionId)) return null;
		const target = this.resolveTarget(executionId);
		let raw: string;
		try {
			raw = await fsPromises.readFile(target.absPath, 'utf8');
		} catch (error) {
			if (isEnoent(error)) return null;
			throw error;
		}
		const parsed = parseExecutionRecord(raw);
		if (!parsed.ok) {
			throw new Error(`Invalid ExecutionRecord at "${target.absPath}": ${parsed.errors.join('; ')}`);
		}
		if (this.mode.kind === 'file' && parsed.value.execution_id !== executionId) {
			return null;
		}
		return parsed.value;
	}

	async has(executionId: ExecutionId): Promise<boolean> {
		if (!isValidExecutionId(executionId)) return false;
		if (this.mode.kind === 'file') {
			return (await this.get(executionId)) !== null;
		}
		const target = this.resolveTarget(executionId);
		try {
			const stat = await fsPromises.stat(target.absPath);
			return stat.isFile();
		} catch (error) {
			if (isEnoent(error)) return false;
			throw error;
		}
	}

	async list(filter?: ExecutionListFilter): Promise<readonly ExecutionRecordSummary[]> {
		if (this.mode.kind === 'file') {
			let raw: string;
			try {
				raw = await fsPromises.readFile(this.mode.filePath, 'utf8');
			} catch (error) {
				if (isEnoent(error)) return [];
				throw error;
			}
			const parsed = parseExecutionRecord(raw);
			if (!parsed.ok) return [];
			const reportedPath = this.mode.label ?? path.basename(this.mode.filePath);
			return filterAndSortExecutionSummaries(
				[toExecutionRecordSummary(parsed.value, reportedPath)],
				filter,
			);
		}

		const dir =
			this.mode.kind === 'vault'
				? path.join(this.mode.vaultRoot, ...this.mode.baseDir.split('/'))
				: this.mode.dirPath;
		let entries: string[];
		try {
			entries = await fsPromises.readdir(dir);
		} catch (error) {
			if (isEnoent(error)) return [];
			throw error;
		}

		const summaries: ExecutionRecordSummary[] = [];
		for (const name of entries) {
			if (!name.endsWith('.json')) continue;
			const id = name.slice(0, -'.json'.length);
			if (!isValidExecutionId(id)) continue;
			const fullPath = path.join(dir, name);
			let raw: string;
			try {
				raw = await fsPromises.readFile(fullPath, 'utf8');
			} catch {
				continue;
			}
			const parsed = parseExecutionRecord(raw);
			if (!parsed.ok) continue;
			const reportedPath =
				this.mode.kind === 'vault'
					? `${this.mode.baseDir}/${name}`
					: this.mode.labelPrefix
						? `${this.mode.labelPrefix.replace(/\/+$/, '')}/${name}`
						: name;
			summaries.push(toExecutionRecordSummary(parsed.value, reportedPath));
		}
		return filterAndSortExecutionSummaries(summaries, filter);
	}
}

/**
 * Durable append-only Node filesystem sink for single-line NDJSON audit events.
 */
export class FsAuditEventSink implements AuditEventSink {
	readonly filePath: string;

	constructor(filePath: string) {
		this.filePath = path.resolve(filePath);
	}

	async appendLine(lineWithNewline: string): Promise<void> {
		await fsPromises.mkdir(path.dirname(this.filePath), { recursive: true });
		await fsPromises.appendFile(this.filePath, lineWithNewline, 'utf8');
	}

	appendLineSync(lineWithNewline: string): void {
		fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
		fs.appendFileSync(this.filePath, lineWithNewline, 'utf8');
	}
}
