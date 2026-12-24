/** Process entry for `bun run cw`. Loaded with `--preload ./cli/preload.ts`. */
import { debuglog } from 'node:util';
import { set_cptable } from 'xlsx';
import * as characterTables from 'xlsx/dist/cpexcel.full.mjs';
import { runCli } from './crosswalker';

// Bun loads the build of SheetJS that leaves these out. Without them, text in
// Excel 5.0/95 files that is not in Western European letters reads as gibberish.
set_cptable(characterTables);

async function main(): Promise<void> {
	// The preload keeps each Web Crypto digest alive independently. This
	// one-time grace period only covers other unreferenced work or a lost
	// callback. Never wait forever for a command with no remaining handles.
	process.exitCode = 1;
	let recovery: ReturnType<typeof setTimeout> | undefined;
	const keepAlive = () => {
		debuglog('cw')('Command still pending at event loop drain');
		recovery = setTimeout(() => {}, 30_000);
	};
	const unfinished = () => console.error('Crosswalker did not finish. Check the output before using it, then try again.');
	process.once('beforeExit', keepAlive);
	process.once('exit', unfinished);
	try {
		process.exitCode = await runCli(process.argv.slice(2));
	} catch (error) {
		const cause = error instanceof Error ? error.message : String(error);
		console.error(`Crosswalker stopped: ${cause}. Check the command and try again.`);
	} finally {
		clearTimeout(recovery);
		process.off('beforeExit', keepAlive);
		process.off('exit', unfinished);
	}
}

void main();
