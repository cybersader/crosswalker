import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { setStackFields, stackNoteText } from '../../src/import/stack/stack-note-text';
import { parseSssomTsv } from '../../src/import/sssom-parser';
import {
	checkPublicFolder,
	checkPublicSource,
	planStackBuild,
	queryParams,
	renderLicenseFiles,
	renderStartHereLines,
	StackFileError,
	type PlannedDerivedStep,
	type PlannedLicenseStep,
	type StackBuildPlan,
} from '../../src/import/stack/stack-file-contract';
import { renderRecipeTemplate } from '../../src/views/recipe-templates';
import { demoGraphGroups, demoGraphJson } from './demo-graph';
import { mappingPairDiff } from './demo-public-sources';
import { loadStackFile } from './stack-file';
import { derivedMappingTsv, mappingReaders } from './stack-mapping-readers';
import { manifest, sourceSummary, type FrameworkImport, type MappingImport } from './stack-report';
import { FsExecutionStore } from './audit-execution-store';
import {
	validateSafeRelativePath,
	type ClockPort,
	type ExecutionIdGeneratorPort,
} from '../../src/audit/contracts';
import {
	ExecutionRecorder,
	type FinalizedExecutionResult,
	type SyncExecutionStorePort,
} from '../../src/audit/execution';

const REPO = path.resolve(__dirname, '../..');
const FIDELITY_GAP = 'Fidelity gap: the current notes-form SSSOM recipe does not project source_relation or comment. Publisher words are passed to the importer, not asserted as hierarchy.';

type Io = { out: (line: string) => void; err: (line: string) => void };
export interface BuildOptions {
	file: string;
	vault: string;
	sourcesDir?: string;
	/** Keep the demo script's existing messages and --out flag name. */
	demo?: boolean;
	/** Explicit separate receipt store for this stack build (never touches an active vault). */
	receiptStore?: SyncExecutionStorePort;
	/** External directory where `<execution-id>.json` should be written (create-once `wx`). */
	receiptDir?: string;
	/** Explicit external file path where the terminal receipt should be written (create-once `wx`). */
	receiptFile?: string;
	/** Optional injectable ID generator for tests. */
	idGenerator?: ExecutionIdGeneratorPort;
	/** Optional injectable clock for tests. */
	clock?: ClockPort;
	/** Optional callback invoked once the terminal Execution Record is persisted. */
	onExecutionFinalized?: (result: FinalizedExecutionResult) => void;
}

/** Resolve symlink ancestors even when the final output folder does not exist. */
function canonicalPath(value: string): string {
	const resolved = path.resolve(value);
	if (fs.existsSync(resolved)) return fs.realpathSync(resolved);
	return path.join(canonicalPath(path.dirname(resolved)), path.basename(resolved));
}

function contains(root: string, candidate: string): boolean {
	const rel = path.relative(root, candidate);
	return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`);
}

function prepareOut(out: string, marker: string | undefined, demo: boolean): void {
	const stat = fs.statSync(out, { throwIfNoEntry: false });
	if (!stat) {
		fs.mkdirSync(out, { recursive: true });
		return;
	}
	const option = demo ? '--out' : '--vault';
	if (!stat.isDirectory()) throw new StackFileError(`${out} is not a folder. Pick an empty or new folder for ${option}.`);
	if (fs.readdirSync(out).length === 0) return;
	// Only the demo script clears a previous build. A stack build never deletes:
	// --vault could name someone's real vault that happens to hold the marker note.
	if (!demo) throw new StackFileError(`${out} is not empty. A stack build never changes or clears an existing folder. Pick an empty or new folder for ${option}.`);
	if (!marker || !fs.lstatSync(path.join(out, marker), { throwIfNoEntry: false })?.isFile()) {
		throw new StackFileError(`${out} is not empty and is not a previous demo build. Pick an empty or new folder for ${option}.`);
	}
	fs.rmSync(out, { recursive: true, force: true });
	fs.mkdirSync(out, { recursive: true });
}

/** Resolve and verify planned inputs on disk before creating or clearing the output folder. */
function preflight(plan: StackBuildPlan, sourcesDir: string, out: string, demo: boolean) {
	const inputs = new Map<string, string>();
	for (const entry of plan.inputs.all) {
		const root = entry.root === 'sources' ? sourcesDir : REPO;
		const file = path.resolve(root, entry.path);
		if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
			if (!entry.required) continue;
			const hint = entry.root === 'sources' || demo
				? `Use --sources-dir to select the checkout holding the ${plan.stack.public ? 'public ' : ''}Frameworks/ files.`
				: 'Check the path from the repository root.';
			throw new StackFileError(`Missing fixture ${entry.path}. ${hint}`);
		}
		const real = fs.realpathSync(file);
		if (contains(out, real)) throw new StackFileError(`The output contains the source ${entry.path}. Choose a separate empty output folder.`);
		// Public smoke sources intentionally symlink committed fixtures from another checkout.
		// Check the real target's name too, without requiring it to live in sourcesDir.
		if (plan.stack.public && real !== file) {
			const realRoot = [sourcesDir, REPO].find((candidate) => contains(candidate, real));
			const realName = realRoot ? path.relative(realRoot, real) : real;
			if (realRoot) checkPublicSource(realName);
			else if (realName !== entry.path) {
				try { checkPublicSource(realName); } catch {
					throw new StackFileError(`The source ${entry.path} links to a path that looks like licensed content. Choose a public source or use a private stack.`);
				}
			}
		}
		inputs.set(entry.path, file);
	}
	return inputs;
}

function cw(out: string, args: string[]) {
	const result = spawnSync('bun', ['--preload', './cli/preload.ts', 'cli/main.ts', ...args, '--vault', out], {
		cwd: REPO,
		encoding: 'utf8',
	});
	if (result.error) throw new StackFileError(`Could not run bun: ${result.error.message}. Check bun is installed and on PATH, then run the build again.`);
	return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function emit(text: string, log: (line: string) => void) {
	if (text) log(text.replace(/\n$/, ''));
}

function recordDirectoryOutputs(outRoot: string, recorder: ExecutionRecorder): void {
	const walk = (dir: string): void => {
		if (!fs.existsSync(dir)) return;
		const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				walk(full);
			} else if (entry.isFile()) {
				const rel = path.relative(outRoot, full).split(path.sep).join('/');
				if (!validateSafeRelativePath(rel).valid) continue;
				const bytes = fs.readFileSync(full);
				recorder.recordWrittenOutput({
					path: rel,
					action: 'created',
					bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
					kind: rel.endsWith('.md') ? 'concept-note' : 'asset',
				});
			}
		}
	};
	walk(outRoot);
}

/** Run an ordered build. Import steps still go through the public command line. */
export function buildStack(options: BuildOptions, io: Io): number {
	const { file, vault, sourcesDir = REPO, demo = false } = options;
	const syncStore: SyncExecutionStorePort | undefined =
		options.receiptStore ??
		(options.receiptFile
			? FsExecutionStore.forFile(options.receiptFile)
			: options.receiptDir
				? FsExecutionStore.forDirectory(options.receiptDir)
				: undefined);
	const recorder = syncStore
		? new ExecutionRecorder({
			operation: 'stack-build',
			store: syncStore,
			writePolicy: {
				overwrite_mode: demo ? 'replace' : 'error',
				target_kind: 'external-directory',
				receipt_destination: 'separate-file',
				source_copy: 'none',
			},
			producer: {
				kind: 'cli',
				name: 'crosswalker-cli',
			},
			...(options.idGenerator ? { idGenerator: options.idGenerator } : {}),
			...(options.clock ? { clock: options.clock } : {}),
		})
		: undefined;

	if (recorder) {
		try {
			const absStackFile = path.resolve(file);
			if (fs.existsSync(absStackFile) && fs.statSync(absStackFile).isFile()) {
				const stackBuf = fs.readFileSync(absStackFile);
				recorder.addInputBytes({
					role: 'stack',
					label: path.basename(absStackFile),
					bytes: new Uint8Array(stackBuf.buffer, stackBuf.byteOffset, stackBuf.byteLength),
					mediaType: 'application/json',
					selectors: { format: 'stack-json' },
				});
			}
		} catch {
			// Stack file readability errors surface during loadStackFile below.
		}
	}

	const finalizeSyncReceipt = (
		status: 'succeeded' | 'failed' | 'partial',
		notReachedReason?: string,
	): void => {
		if (!recorder || !syncStore || recorder.isFinalized) return;
		const finalized = recorder.finalizeSync(
			status,
			syncStore,
			notReachedReason ? { notReachedReason } : undefined,
		);
		options.onExecutionFinalized?.(finalized);
	};

	const noun = demo ? 'demo' : 'stack';
	const out = canonicalPath(vault);
	const sources = canonicalPath(sourcesDir);
	const roots = [canonicalPath(REPO), sources];

	let preparedOutDir = false;
	try {
		if (roots.some((root) => contains(root, out))) {
			throw new StackFileError(`The ${noun} output must be outside the repository and the sources checkout. Choose a separate empty folder.`);
		}
		if (roots.some((root) => contains(out, root)) || contains(out, canonicalPath(file))) {
			throw new StackFileError(`The ${noun} output must not contain the inputs. Choose a separate empty folder.`);
		}
		const stack = loadStackFile(file);
		const plan = planStackBuild(stack);
		const inputs = preflight(plan, sources, out, demo);
		if (recorder) {
			for (const entry of plan.inputs.all) {
				const resolved = inputs.get(entry.path);
				if (!resolved) continue;
				const buf = fs.readFileSync(resolved);
				recorder.addInputBytes({
					role: entry.path.toLowerCase().includes('license') ? 'license' : 'source',
					label: path.basename(resolved),
					bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
				});
			}
		}
		const sourcePath = (key: string) => {
			const resolved = inputs.get(key);
			if (!resolved) throw new StackFileError(`Missing fixture ${key}. Supply the file in the correct checkout, then run the build again.`);
			return resolved;
		};
		prepareOut(out, plan.guardMarker, demo);
		preparedOutDir = true;
		recorder?.markOutputsReached();
		io.out(`Building the ${noun} vault in ${out}`);

		const write = (relative: string, text: string) => {
			const target = path.join(out, relative);
			fs.mkdirSync(path.dirname(target), { recursive: true });
			fs.writeFileSync(target, text);
		};
		const sets = new Map<string, string | undefined>();
		const frameworks: FrameworkImport[] = [];
		const mappings: MappingImport[] = [];
		const graphKeys = () => frameworks.map((framework) => framework.graphKey);
		const importStep = (id: string, label: string, source: string, flagsInput: [string, string | number | undefined][]) => {
			const flags = flagsInput.flatMap(([flag, value]) => value === undefined ? [] : [`--${flag}=${value}`]);
			const result = cw(out, ['import', '--source', source, ...flags, '--deterministic']);
			if (result.code !== 0) {
				emit(result.stdout + result.stderr, io.err);
				const hint = demo ? 'The lines above say why.' : 'Fix the cause shown above, then run the build again.';
				throw new StackFileError(`${demo ? 'Demo' : 'Stack'} build stopped at "${label}" (exit ${result.code}). ${hint}`);
			}
			const setId = /Set id: (iset-[a-z0-9]+)\./.exec(result.stdout)?.[1];
			io.out(`  ${label}: ${result.stdout.trim().split('\n').pop()}`);
			sets.set(id, setId);
			return setId;
		};
		const writeLicense = (planned: PlannedLicenseStep) => {
			const { step } = planned;
			if (planned.whenSetId && !sets.has(planned.whenSetId)) return;
			const local = inputs.get(step.file);
			const text = step.style === 'terms' && !local
				? undefined
				: fs.readFileSync(local ?? sourcePath(step.file), 'utf8');
			const rendered = renderLicenseFiles(step, text);
			if (rendered.text !== undefined) write(planned.textPath, rendered.text);
			write(planned.markdownPath, rendered.markdown);
			if (rendered.linkOnly) io.out(`License link only: ${planned.markdownPath}`);
		};

		let temporary: string | undefined;
		let usedD3fendControls = false;
		let pendingFidelity = false;
		const flushFidelity = () => {
			if (pendingFidelity) io.out(FIDELITY_GAP);
			pendingFidelity = false;
		};
		const runDerived = (plannedSteps: PlannedDerivedStep[]) => {
			temporary ??= fs.mkdtempSync(path.join(os.tmpdir(), 'cw-public-mappings-'));
			const staged: MappingImport[] = [];
			// Prepare each consecutive batch before importing it. This keeps the pair
			// diff and skip messages ahead of the batch, as in the original demo.
			for (const planned of plannedSteps) {
				const { step } = planned;
				const rows = mappingReaders[step.reader](step, (input) => fs.readFileSync(sourcePath(step.inputs[input])));
				if (planned.compareAgainstSetId) {
					const previousId = planned.compareAgainstSetId;
					const previous = [...mappings, ...staged].find((mapping) => mapping.id === previousId);
					if (!previous) throw new StackFileError(`Step "${step.id}" cannot compare with "${previousId}" because it did not run. Use an earlier mapping that was imported.`);
					const existing = previous.derived?.rows ?? parseSssomTsv(fs.readFileSync(previous.source, 'utf8')).rows;
					const diff = mappingPairDiff(existing, rows.rows);
					io.out(`CSF concept crosswalk pair diff: ${JSON.stringify(diff)}`);
					if (!diff.added && !diff.strengthRows) {
						io.out('CSF concept crosswalk skipped: no additional endpoint pairs or strength values.');
						continue;
					}
				}
				const source = path.join(temporary, `${step.id}.sssom.tsv`);
				fs.writeFileSync(source, derivedMappingTsv(step, rows));
				staged.push({ id: step.id, label: step.label, source, destination: step.destination, derived: rows });
				usedD3fendControls ||= step.reader === 'd3fend-controls';
			}
			for (const mapping of staged) {
				mapping.setId = importStep(mapping.id, mapping.label, mapping.source, [['destination', mapping.destination]]);
				mappings.push(mapping);
			}
		};

		try {
			for (const unit of plan.units) {
				// The original demo prints the report's final advisory just after licenses.
				if (unit.kind !== 'license') flushFidelity();
				switch (unit.kind) {
					case 'import': {
						const { step } = unit;
						const source = sourcePath(step.source);
						const recipe = unit.recipeKind === 'path' && step.recipe ? sourcePath(step.recipe) : step.recipe;
						const setId = importStep(step.id, unit.displayLabel, source,
							[['recipe', recipe], ['sheet', step.sheet], ['header-row', step.headerRow], ['destination', step.destination]]);
						const record = { id: step.id, label: step.label, source, destination: unit.destination, setId };
						if (step.role === 'framework') frameworks.push({ ...record, graphKey: unit.graphKey ?? step.id, describe: step.describe });
						if (step.role === 'mapping') mappings.push(record);
						break;
					}
					case 'derived-mappings-batch':
						runDerived(unit.steps);
						break;
					case 'note':
						write(unit.step.path, stackNoteText(unit.step));
						break;
					case 'set-fields':
						for (const target of unit.targetPaths) {
							const file = path.join(out, target);
							write(target, setStackFields(target, fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined, unit.step.fields));
						}
						break;
					case 'license':
						writeLicense(unit);
						break;
					case 'query': {
						const params = queryParams(unit.step.params, (id) => {
							const setId = sets.get(id);
							if (!setId) throw new StackFileError(`Query "${unit.step.id}" needs a set id from "${id}", but that step did not produce one. Choose a step that imports a set.`);
							return setId;
						});
						write(unit.step.path, `${renderRecipeTemplate(unit.step.template, params)}\n`);
						break;
					}
					case 'start-here': {
						const summary = sourceSummary(out, frameworks, mappings);
						const bullets = {
							'{{frameworks}}': summary.frameworks.map(({ framework: f, counts }) => `- **${f.label}** in \`${f.destination || '(vault root)'}\`: ${f.describe ? `${f.describe}. ` : ''}${counts.notesCreated} notes; ${counts.parentResolved} resolved parent links.`),
							'{{mappings}}': summary.mappings.map(({ mapping: m, counts }) => `- **${m.label} links** in \`${m.destination || '(vault root)'}\`. ${counts.notesCreated} link notes; ${counts.subjectLinksResolved} resolved subject links and ${counts.objectLinksResolved} resolved object links.`),
							'{{graph-colors}}': demoGraphGroups(graphKeys()).map((group) => `- **${group.name}**: ${group.label}`),
						};
						write(unit.step.path, renderStartHereLines(unit.step.lines, bullets));
						break;
					}
					case 'graph':
						write(unit.step.path, demoGraphJson(graphKeys()));
						break;
					case 'report': {
						const summary = sourceSummary(out, frameworks, mappings);
						for (const { framework, counts } of summary.frameworks) io.out(`Source report ${framework.id}: ${JSON.stringify(counts)}`);
						for (const { mapping, counts } of summary.mappings) io.out(`Source report ${mapping.id}: ${JSON.stringify(counts)}`);
						pendingFidelity = usedD3fendControls;
						break;
					}
				}
			}
			flushFidelity();
		} finally {
			if (temporary) fs.rmSync(temporary, { recursive: true, force: true });
		}

		const { perFolder, bytes, notes } = manifest(out, stack.public ? checkPublicFolder : undefined);
		if (recorder) {
			recordDirectoryOutputs(out, recorder);
		}
		const check = cw(out, ['validate']);
		emit(check.stdout, io.out);
		const checkedMatch = /Checked (\d+) Crosswalker notes/.exec(check.stdout + check.stderr);
		const failedMatch = /(\d+) with problems/.exec(check.stdout + check.stderr);
		const checkedCount = checkedMatch ? Number(checkedMatch[1]) : 0;
		const failedCount = failedMatch ? Number(failedMatch[1]) : (check.code === 0 ? 0 : 1);
		const passedCount = Math.max(0, checkedCount - failedCount);
		if (recorder) {
			recorder.setValidation({
				status: check.code === 0 ? 'passed' : 'failed',
				checked_count: Math.max(checkedCount, failedCount),
				passed_count: passedCount,
				failed_count: failedCount,
				schema_ids: ['https://crosswalker.dev/spec/tier1.schema.json'],
			});
		}
		if (check.code !== 0) {
			emit(check.stderr, io.err);
			const errMsg = demo ? 'The demo vault did not validate. The lines above name each failing note.' :
				'The stack vault did not validate. Fix the notes listed above and run the build again.';
			io.err(errMsg);
			recorder?.addError({ code: 'stack_build.validation_failed', message: errMsg, stage: 'validate' });
			finalizeSyncReceipt(recorder?.hasRetainedWrites ? 'partial' : 'failed');
			return 2;
		}
		io.out('\nManifest (notes per folder):');
		for (const [folder, count] of perFolder) io.out(`  ${String(count).padStart(5)}  ${folder}`);
		io.out(`  ${String(notes).padStart(5)}  notes in total, ${bytes} bytes on disk`);
		io.out(`Set ids: ${Array.from(sets, ([key, id]) => `${key}=${id ?? 'none'}`).join(', ')}`);
		finalizeSyncReceipt('succeeded');
		return 0;
	} catch (error) {
		if (recorder && preparedOutDir) {
			recordDirectoryOutputs(out, recorder);
		}
		const message = error instanceof Error ? error.message : String(error);
		recorder?.addError({ code: 'stack_build.failed', message, stage: preparedOutDir ? 'build' : 'preflight' });
		finalizeSyncReceipt(
			recorder?.hasRetainedWrites ? 'partial' : 'failed',
			recorder?.hasRetainedWrites ? undefined : 'Stack build failed before writing outputs.',
		);
		throw error;
	}
}
