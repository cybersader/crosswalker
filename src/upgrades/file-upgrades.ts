/**
 * file-upgrades.ts: bring files an older Crosswalker wrote to the current form.
 *
 * One ordered list of steps and one function that finds the step for a record.
 * A step is a function from a file's `_crosswalker` record to an `Upgrade`, or
 * undefined when the record is not exactly the older form it knows. It must
 * recognise by recorded content, never by version number, date or path.
 *
 * To add a step for the next format change: write the function beside the format
 * it belongs to, freeze what the old release wrote, add it to `STEPS`, and test
 * it on fixtures the old release made. See the schema evolution page in the docs.
 */
import type { App } from 'obsidian';
import { TFile } from 'obsidian';
import { recordVaultOutput } from '../audit/execution/vault-output';
import type { ExecutionRecorder } from '../audit/execution';
import { readNoteText, writeNoteIfUnchanged } from '../generation/existing-note';
import { olderMappingSet } from '../mappings/older-mapping-set';
import { plural } from '../utils/plural';

export interface Upgrade {
	/** What is upgraded, as a person would call it. */
	what: string;
	/** What to do instead when a file cannot be put right. Completes "Fix them and try again, or ...". */
	instead: string;
	/** What the file's `_crosswalker.recipe` becomes. */
	recipe: { id: string; hash: string; recipe_document_digest: string };
	/**
	 * The file's upgraded text, which is the same text when it is already
	 * upgraded, or what is wrong and how to put it right. The proof lives here:
	 * it judges the text on disk, including whose file it is, because Obsidian's
	 * cache can be behind. It reports a problem when the result would differ from
	 * `text` in anything but Crosswalker's own record.
	 */
	check(path: string, text: string): { text: string } | { problem: string };
	/** Save what the upgraded record points at, and verify it. Runs before any file changes, and again on a retry. */
	prepare(app: App): Promise<void>;
}

/** Every file checked against its text on disk, nothing written yet. */
export interface PlannedUpgrade {
	upgrade: Upgrade;
	changes: Array<{ file: TFile; path: string; text: string; next: string }>;
	/** How many files were checked, upgraded ones included. */
	files: number;
}

const STEPS: ReadonlyArray<(record: unknown) => Upgrade | undefined> = [olderMappingSet];
const NAMED = 10;

export function findUpgrade(record: unknown): Upgrade | undefined {
	for (const step of STEPS) {
		const upgrade = step(record);
		if (upgrade) return upgrade;
	}
	return undefined;
}

/** Check every file. Throws one message that names all files needing attention, at most ten of them in full. */
export async function planUpgrade(app: App, upgrade: Upgrade, paths: readonly string[]): Promise<PlannedUpgrade> {
	const changes: PlannedUpgrade['changes'] = [];
	const problems: string[] = [];
	for (const path of paths) {
		const file = app.vault.getAbstractFileByPath(path);
		try {
			if (!(file instanceof TFile)) throw new Error('missing');
			const text = await readNoteText(app, file);
			const checked = upgrade.check(path, text);
			if ('problem' in checked) problems.push(`${path}: ${checked.problem}.`);
			else if (checked.text !== text) changes.push({ file, path, text, next: checked.text });
		} catch {
			problems.push(`${path}: Crosswalker could not read it. Check that it still exists and that its properties are valid.`);
		}
	}
	if (problems.length) {
		const more = problems.length - NAMED;
		throw new Error([
			`This ${upgrade.what} was made by an older version of Crosswalker and has to be upgraded first, but ${plural(problems.length, 'file')} ${problems.length === 1 ? 'needs' : 'need'} attention before that. `
				+ `The upgrade changed nothing. Fix ${problems.length === 1 ? 'it' : 'them'} and try again, or ${upgrade.instead}.`,
			...problems.slice(0, NAMED),
			...(more > 0 ? [`And ${plural(more, 'more file')}.`] : []),
		].join('\n'));
	}
	return { upgrade, changes, files: paths.length };
}

/**
 * Write a checked plan. A crash between two writes leaves some files upgraded,
 * and both kinds are readable, so running it again finishes the rest. Returns
 * whether anything was written.
 */
export async function writeUpgrade(app: App, { upgrade, changes, files }: PlannedUpgrade, recorder?: ExecutionRecorder): Promise<boolean> {
	await upgrade.prepare(app);
	let done = files - changes.length;
	for (const { file, path, text, next } of changes) {
		let cause = 'it changed while the upgrade was running';
		try {
			if ((await writeNoteIfUnchanged(app, file, { path, text }, next)).ok) {
				await recordVaultOutput(app, recorder, { path, action: 'updated', previousBytes: text }, next);
				done += 1;
				continue;
			}
		} catch (error) {
			cause = `it could not be written (${error instanceof Error ? error.message : String(error)})`;
		}
		throw new Error(`Crosswalker could not finish upgrading this ${upgrade.what}. It stopped at ${path} because ${cause}. ${done} of ${plural(files, 'file')} ${done === 1 ? 'is' : 'are'} upgraded, and nothing you wrote was changed. Try again to finish.`);
	}
	return changes.length > 0;
}
