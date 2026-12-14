/**
 * Determinism: the same `cw import --deterministic` commands on the same
 * committed fixtures write byte-identical trees, set ids included.
 */
import * as path from 'node:path';
import { runCli, DETERMINISTIC_FIRST_SET_ID, DETERMINISTIC_PRODUCED_AT } from '../../cli/crosswalker';
import { REPO, captureIo, installByteFile, readTree, tempDir } from './helpers';

installByteFile();

const STEPS: string[][] = [
	['--source', path.join(REPO, 'tools/fixtures/synthetic/nist-mini.csv'), '--ontology', 'nist-mini', '--destination', 'Frameworks/NIST-mini'],
	['--source', path.join(REPO, 'tools/fixtures/realistic/nist-csf-2.0-govern-identify.csv'), '--ontology', 'nist-csf-2', '--destination', 'Frameworks/NIST-CSF-2.0'],
	['--source', path.join(REPO, 'tools/fixtures/realistic/moonwharf-to-glowbuoy.sssom.tsv'), '--destination', '_crosswalker/mappings/moonwharf-to-glowbuoy'],
	['--source', path.join(REPO, 'tools/fixtures/demo/evidence-links.csv'), '--recipe', 'evidence-junction-notes'],
];

async function build(label: string): Promise<{ tree: Map<string, Buffer>; out: string[] }> {
	const vault = tempDir(label);
	const all: string[] = [];
	for (const step of STEPS) {
		const { io, out, err } = captureIo();
		const code = await runCli(['import', '--vault', vault, ...step, '--deterministic'], io);
		const errors = err.filter((line) => !line.startsWith('warning: '));
		expect({ step: step[1], code, errors }).toEqual({ step: step[1], code: 0, errors: [] });
		all.push(...out, ...err);
	}
	return { tree: readTree(vault), out: all };
}

function isExecutionTrailPath(p: string): boolean {
	return p.startsWith('_crosswalker/executions/') || p === '_crosswalker/audit-events.ndjson';
}

function stripExecutionIdLine(buf: Buffer): string {
	return buf.toString('utf8').replace(/^\s*execution_id:\s*["']?exec-[^"'\r\n]+["']?\r?\n/gm, '');
}

describe('cw import --deterministic', () => {
	it('writes byte-identical content trees modulo execution_id while recording distinct receipts per run', async () => {
		const first = await build('det-a');
		const second = await build('det-b');

		const firstContentKeys = [...first.tree.keys()].filter((p) => !isExecutionTrailPath(p)).sort();
		const secondContentKeys = [...second.tree.keys()].filter((p) => !isExecutionTrailPath(p)).sort();
		expect(secondContentKeys).toEqual(firstContentKeys);
		for (const p of firstContentKeys) {
			const a = first.tree.get(p)!;
			const b = second.tree.get(p)!;
			if (p.endsWith('.md') || p.endsWith('.tsv')) {
				expect({ p, same: stripExecutionIdLine(b) === stripExecutionIdLine(a) }).toEqual({ p, same: true });
			} else {
				expect({ p, same: b.equals(a) }).toEqual({ p, same: true });
			}
		}
		expect(second.out).toEqual(first.out);

		// Gate 3: deterministic mode still records one independently minted Execution Record per run.
		const firstReceipts = [...first.tree.keys()].filter((p) => p.startsWith('_crosswalker/executions/exec-') && p.endsWith('.json'));
		const secondReceipts = [...second.tree.keys()].filter((p) => p.startsWith('_crosswalker/executions/exec-') && p.endsWith('.json'));
		expect(firstReceipts.length).toBeGreaterThanOrEqual(STEPS.length);
		expect(secondReceipts.length).toBe(firstReceipts.length);
		for (const receiptPath of firstReceipts) {
			expect(secondReceipts).not.toContain(receiptPath);
		}
		expect(first.tree.has('_crosswalker/executions/audit-events.ndjson')).toBe(true);
		expect(second.tree.has('_crosswalker/executions/audit-events.ndjson')).toBe(true);

		// The pinned values the spec names.
		expect(first.out[0]).toContain(`Set id: ${DETERMINISTIC_FIRST_SET_ID}.`);
		const sample = [...first.tree].find(([p]) => p.startsWith('Frameworks/NIST-mini/'))![1].toString('utf8');
		expect(sample).toContain(`produced_at: "${DETERMINISTIC_PRODUCED_AT}"`);
		// Successive sets in one vault get distinct ids.
		const ids = first.out.map((line) => /Set id: (iset-[a-z0-9]+)\./.exec(line)?.[1]).filter(Boolean);
		expect(new Set(ids).size).toBe(STEPS.length);
	}, 120000);

	it('restores the real clock after a run', async () => {
		const vault = tempDir('det-clock');
		await runCli(['import', '--vault', vault, ...STEPS[0], '--deterministic'], captureIo().io);
		expect(new Date().toISOString()).not.toBe(DETERMINISTIC_PRODUCED_AT);
	}, 60000);
});
