import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { expect } from 'expect';
import { tempDir } from './helpers';
import {
	Scenario, destination, mappings, recipePath, reviewed, inputs, original, changed, annotate,
	csv, bridge, trail, exportsAt, variants, inventory, checkReceipts,
} from '../release-scenario';

// 16 processes x 5 s leaves 10 s of the 90 s setup budget for local checks.
function cw(args: string[], status = 0) {
	const result = spawnSync('bun', ['--preload', './cli/preload.ts', 'cli/main.ts', ...args], { encoding: 'utf8', timeout: 5_000, killSignal: 'SIGKILL' });
	if (result.error) throw result.error;
	if (result.status !== status) throw Error(`cw ${args.join(' ')} exited ${result.status}: ${result.stderr} ${result.stdout}`);
	return result.stdout;
}

export function runCliScenario() {
	const root = tempDir('release');
	try {
		const vault = join(root, 'vault');
		// The saved library has no cw save verb. Supply the same portable JSON
		// to --recipe, then rely solely on the set's kept revision for replay.
		for (const [path, data] of Object.entries(inputs)) {
			mkdirSync(dirname(join(vault, path)), { recursive: true });
			writeFileSync(join(vault, path), data);
		}
		const source = join(root, csv);
		writeFileSync(source, original);
		const run = new Scenario(vault);
		const target = ['--vault', vault];
		cw(['import', ...target, '--source', source, '--recipe', join(vault, recipePath), '--destination', destination]);
		const first = run.capture(destination);
		const replay = ['replay', ...target, '--source', source, '--set', run.set, '--digest', first.recipe!.recipe_document_digest];
		cw(replay);
		run.capture(destination);
		writeFileSync(join(vault, reviewed), annotate(run.stages[1][reviewed]));
		writeFileSync(source, changed);
		run.captureBeforeRefresh();
		cw(replay);
		run.capture(destination);
		cw(['import', ...target, '--source', join(vault, bridge)]);
		run.capture(mappings);
		const exported = ['sssom', 'oscal'].map((format, i) => {
			const out = join(vault, exportsAt[i]);
			cw(['export', ...target, '--folder', mappings, '--format', format, '--out', out, ...(i ? ['--bindings', 'bindings.json'] : [])]);
			run.capture();
			return readFileSync(out, 'utf8');
		});
		for (const id of run.ids) {
			expect(JSON.parse(cw(['runs', 'show', id, ...target, '--json']))).toEqual(JSON.parse(readFileSync(join(vault, trail, `${id}.json`), 'utf8')));
		}
		const archive = join(root, 'release.zip');
		cw(['package', 'create', ...target, '--id', 'vault-package', '--version', '1.0.0', '--title', 'Vault package', '--out', archive,
			'--include', destination, '--include', mappings, ...run.ids.slice(0, 4).flatMap(id => ['--execution', id])]);
		const zip = readFileSync(archive);
		for (const [i, bytes] of variants(zip).entries()) {
			writeFileSync(archive, bytes);
			const report = JSON.parse(cw(['package', 'verify', archive, '--json'], i ? 1 : 0));
			expect(report).toMatchObject({ recorded: false, recording_message: expect.stringMatching(/nothing was recorded/i),
				affected_files: i ? [reviewed] : [], inventory_intact: !i, inventory_status: i ? 'corrupted' : 'intact',
				signature_valid: false, signature_status: 'unsigned', signer_trusted: false, signer_trust_status: 'not_applicable' });
			if (i) expect(report.errors.join(' ')).toContain(reviewed);
		}
		checkReceipts(run, 'cli');
		return { stages: run.stages, receipts: run.receipts, exported, artifacts: inventory(run, zip) };
	} finally {
		if (existsSync('/proc/self/mountinfo')) {
			const mounts = readFileSync('/proc/self/mountinfo', 'utf8').split('\n').map(line => line.split(' ')[4]?.replace(/\\040/g, ' '));
			if (mounts.some(m => m === root || m?.startsWith(`${root}/`))) throw Error('Refusing to remove a mounted test vault');
		}
		rmSync(root, { recursive: true, force: true });
	}
}
