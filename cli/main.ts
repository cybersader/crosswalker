/** Process entry for `bun run cw`. Loaded with `--preload ./cli/preload.ts`. */
import { runCli } from './crosswalker';

async function main(): Promise<void> {
	// A pending promise alone doesn't keep the process alive. Bun 1.3.14 can
	// drain even with Web Crypto digests in flight after a timer. Give such
	// work a referenced handle on the first drain, not a deadline on a healthy
	// import. An indefinite keepalive (or bare top-level await on Bun) would
	// hang forever if the command lost its last callback.
	process.exitCode = 1;
	let recovery: ReturnType<typeof setTimeout> | undefined;
	const keepAlive = () => { recovery = setTimeout(() => {}, 30_000); };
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
