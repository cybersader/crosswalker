import { zipSync } from 'fflate';
import {
	canonicalJsonBytes,
	utf8EncodeBytes,
	type ExecutionReceiptLocation,
	type ExecutionRecord,
} from '../../audit/contracts';
import {
	ExecutionRecorder,
	type ExecutionRecordingOptions,
	type FinalizedExecutionResult,
} from '../../audit/execution';
import { demoGraphGroups, demoGraphJson } from '../../graph/demo-graph';
import { renderRecipeTemplate } from '../../views/recipe-templates';
import {
	assertRelativeStackPath, checkPublicFolder, checkPublicSource, renderLicenseFiles, renderStartHereLines,
	StackFileError, type PlannedStackStep, type StackBuildPlan, type StackInputItem, type StackInputRoot,
} from './stack-file-contract';
import { serializeStackFieldsYaml, setStackFields, stackNoteText, type FieldsYaml } from './stack-note-text';
import manifest from '../../../manifest.json';

export interface BrowserStackBuildRecordingOptions extends ExecutionRecordingOptions {
	/** Optional exact raw stack JSON bytes; defaults to canonical JSON bytes of `plan.stack`. */
	stackBytes?: Uint8Array;
	/** Optional label for the stack file input. Defaults to `${plan.stack.id}.stack.json`. */
	stackLabel?: string;
	/** Optional callback notified once the terminal Execution Record is persisted (success, failure, or cancellation). */
	onFinalized?: (result: FinalizedExecutionResult) => void;
}

export interface BrowserStackBuildResult {
	blob: Blob;
	executionRecord?: ExecutionRecord;
	executionLocation?: ExecutionReceiptLocation;
}

/** Read capability only. A device file is never staged in the active vault. */
export interface StackInputFile {
	readonly path: string;
	available: () => boolean;
	text: () => Promise<string>;
}

export interface InputChoices {
	/** Absent until chosen; the empty string means the user explicitly chose the vault root. */
	folders: Partial<Record<StackInputRoot, string>>;
	/** Explicit row choices replace folder resolution. Multiple files on one row are an error. */
	files: Map<string, StackInputFile[]>;
}

export interface InputRow {
	input: StackInputItem;
	file?: StackInputFile;
	problem?: string;
}

export function resolveStackInputs(plan: StackBuildPlan, choices: InputChoices, lookup: (path: string) => StackInputFile | undefined): InputRow[] {
	return plan.inputs.all.map((input) => {
		const explicit = choices.files.get(input.path);
		if (explicit && explicit.length !== 1) return { input, problem: 'Choose just one file for this input.' };
		let file = explicit?.[0];
		const folder = choices.folders[input.root];
		if (!file && folder !== undefined) {
			const path = folder ? `${folder}/${input.path}` : input.path;
			const candidate = lookup(path);
			if (candidate?.path === path) file = candidate;
		}
		if (!file) return { input, problem: input.required ? 'Choose a file or its root folder.' : undefined };
		if (!file.available()) return { input, problem: 'This file has moved or is unavailable. Choose it again.' };
		if (plan.stack.public) {
			try { checkPublicSource(file.path); } catch { return { input, problem: 'This selection looks like licensed content. Choose a public source or use a private stack.' }; }
		}
		return { input, file };
	});
}

export function needsCli(step: PlannedStackStep): boolean {
	return step.kind === 'import' || step.kind === 'derived-mappings' || step.kind === 'report';
}

/** No output-directory parameter, no vault writer: every run starts with an empty archive. */
export async function buildStackDownload(
	plan: StackBuildPlan,
	choices: InputChoices,
	lookup: (path: string) => StackInputFile | undefined,
	signal: AbortSignal,
	fieldsYaml: FieldsYaml = serializeStackFieldsYaml,
	executionRecording?: BrowserStackBuildRecordingOptions,
): Promise<Blob> {
	const recorder = executionRecording
		? new ExecutionRecorder({
			operation: 'stack-build',
			store: executionRecording.store,
			writePolicy: {
				overwrite_mode: 'error',
				target_kind: 'isolated-zip',
				receipt_destination: executionRecording.receiptDestination ?? 'separate-file',
				source_copy: 'none',
			},
			...(executionRecording.executionId ? { executionId: executionRecording.executionId } : {}),
			...(executionRecording.parentExecutionId ? { parentExecutionId: executionRecording.parentExecutionId } : {}),
			...(executionRecording.idGenerator ? { idGenerator: executionRecording.idGenerator } : {}),
			...(executionRecording.clock ? { clock: executionRecording.clock } : {}),
			producer: executionRecording.producer ?? {
				kind: 'plugin-engine',
				name: 'crosswalker-plugin',
				version: manifest.version,
			},
			...(executionRecording.traceId ? { traceId: executionRecording.traceId } : {}),
			...(executionRecording.auditEvents ? { auditEvents: executionRecording.auditEvents } : {}),
		})
		: undefined;

	if (recorder) {
		recorder.addInputBytes({
			role: 'stack',
			label: executionRecording?.stackLabel ?? `${plan.stack.id}.stack.json`,
			bytes: executionRecording?.stackBytes ?? canonicalJsonBytes(plan.stack),
			mediaType: 'application/json',
			selectors: { format: 'stack-json' },
		});
	}

	const finalizeRecorder = async (
		status: 'succeeded' | 'failed' | 'cancelled' | 'partial',
		notReachedReason?: string,
	): Promise<void> => {
		if (!recorder || recorder.isFinalized) return;
		const finalized = await recorder.finalize(status, notReachedReason ? { notReachedReason } : undefined);
		executionRecording?.onFinalized?.(finalized);
	};

	const cancelledError = (): StackFileError => new StackFileError('Build cancelled. Nothing was downloaded.');
	const checkCancelled = () => {
		if (signal.aborted) throw cancelledError();
	};

	try {
		checkCancelled();
		const blocked = plan.steps.filter(needsCli);
		if (blocked.length) {
			throw new StackFileError(`Use the command line for: ${blocked.map((s) => `${s.id} (${s.kind})`).join(', ')}. No partial build was created.`);
		}
		const inputs = new Map<string, StackInputFile>();
		for (const row of resolveStackInputs(plan, choices, lookup)) {
			if (row.problem) throw new StackFileError(`${row.input.path}: ${row.problem}`);
			if (row.file) inputs.set(row.input.path, row.file);
		}

		const output = new Map<string, string>();
		const entries = new Map<string, { path: string; directory: boolean }>();
		const write = (path: string, text: string, graph = false) => {
			assertRelativeStackPath(path);
			const parts = path.split('/');
			// Default config in a new downloadable vault, never the active vault's configDir.
			const config = graph && path === '.obsidian/graph.json';
			for (let i = 0; i < parts.length; i++) {
				const part = parts[i];
				if ((part.startsWith('.') && !(config && i === 0)) || /[<>"|?*]|^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) {
					throw new StackFileError(`Cannot include "${path}" in a portable vault. Choose a visible, portable output path.`);
				}
				const prefix = parts.slice(0, i + 1).join('/');
				const key = prefix.normalize('NFC').toLowerCase();
				const directory = i < parts.length - 1;
				const prior = entries.get(key);
				if (prior && (!prior.directory || !directory || prefix !== prior.path)) throw new StackFileError(`Output paths conflict at "${prefix}". Give each output a distinct path.`);
				if (plan.stack.public && directory) checkPublicFolder(prefix);
				entries.set(key, { path: prefix, directory });
			}
			output.set(path, text);
		};
		// No set producer is supported in this slice. The whole plan is rejected above
		// if present, so a valid executable plan has no set references or conditions.
		for (const unit of plan.steps) {
			checkCancelled();
			switch (unit.kind) {
				case 'note': write(unit.step.path, stackNoteText(unit.step, fieldsYaml)); break;
				case 'set-fields':
					for (const path of unit.targetPaths) output.set(path, setStackFields(path, output.get(path), unit.step.fields, fieldsYaml));
					break;
				case 'license': {
					const file = inputs.get(unit.step.file);
					const rawText = await file?.text();
					if (recorder && file && rawText !== undefined) {
						recorder.addInputBytes({
							role: 'license',
							label: file.path.split('/').pop() ?? file.path,
							bytes: utf8EncodeBytes(rawText),
							mediaType: 'text/plain',
						});
					}
					const rendered = renderLicenseFiles(unit.step, rawText);
					if (rendered.text !== undefined) write(unit.textPath, rendered.text);
					write(unit.markdownPath, rendered.markdown);
					break;
				}
				case 'query': write(unit.step.path, `${renderRecipeTemplate(unit.step.template, unit.step.params)}\n`); break;
				case 'start-here': write(unit.step.path, renderStartHereLines(unit.step.lines, {
					'{{frameworks}}': [], '{{mappings}}': [], '{{graph-colors}}': demoGraphGroups([]).map((g) => `- **${g.name}**: ${g.label}`),
				})); break;
				case 'graph': write(unit.step.path, demoGraphJson([]), true); break;
				default: throw new StackFileError(`Step "${unit.id}" cannot run in a download. Use the command line instead.`);
			}
		}
		checkCancelled();
		const zipEntries: Record<string, Uint8Array> = {};
		const archiveRoot = `Vault-${plan.stack.id}`;
		recorder?.markOutputsReached();
		for (const [relativePath, text] of output) {
			const entryPath = `${archiveRoot}/${relativePath}`;
			const bytes = utf8EncodeBytes(text);
			zipEntries[entryPath] = bytes;
			recorder?.recordWrittenOutput({
				path: entryPath,
				action: 'created',
				bytes,
				kind: relativePath.endsWith('.md') ? 'documentation' : 'asset',
			});
		}
		const blob = new Blob([zipSync(zipEntries, { level: 0, mtime: new Date(2000, 0, 1) })], { type: 'application/zip' });
		await finalizeRecorder('succeeded');
		return blob;
	} catch (error) {
		if (signal.aborted) {
			await finalizeRecorder('cancelled', 'Build cancelled before archive was emitted.');
		} else {
			const message = error instanceof Error ? error.message : String(error);
			recorder?.addError({ code: 'stack_build.failed', message, stage: 'stack-build' });
			await finalizeRecorder('failed', 'Isolated stack build failed before archive was emitted.');
		}
		throw error;
	}
}
