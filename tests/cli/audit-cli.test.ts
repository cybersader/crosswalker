/** @jest-environment node */
/**
 * CLI tests for `cw runs`, `cw package`, and `cw stack build --receipt-out`.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { runCli } from '../../cli/crosswalker';
import {
	createEd25519SigningKeyHandleFromSeed,
	ED25519_SEED_BYTE_LENGTH,
} from '../../src/audit/attestation';
import { parseExecutionRecord, parsePackageManifest } from '../../src/audit/contracts';
import { FsExecutionStore } from '../../tools/lib/audit-execution-store';
import { captureIo, installByteFile, REPO, tempDir } from './helpers';

installByteFile();

const SOURCE = path.join(REPO, 'tools/fixtures/synthetic/nist-mini.csv');

function bytesToHex(bytes: Uint8Array): string {
	return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

describe('cw runs and cw package CLI subcommands', () => {
	it('runs list/show/export/commit-message and package create/inspect/verify/export-manifest/sign/fre-902-13', async () => {
		const work = tempDir('cw-audit-cli');
		const vault = path.join(work, 'vault');
		fs.mkdirSync(vault, { recursive: true });

		// 1. Bound import creates an Execution Record
		const imp = captureIo();
		expect(
			await runCli(
				['import', '--vault', vault, '--source', SOURCE, '--ontology', 'nist-mini', '--destination', 'Frameworks/NIST-mini'],
				imp.io,
			),
		).toBe(0);

		// 2. cw runs list --json
		const listIo = captureIo();
		expect(await runCli(['runs', 'list', '--vault', vault, '--operation', 'import', '--status', 'succeeded', '--limit', '5', '--json'], listIo.io)).toBe(0);
		const listed = JSON.parse(listIo.out.join('\n')) as Array<{ execution_id: string }>;
		expect(listed).toHaveLength(1);
		const execId = listed[0].execution_id;

		// 3. cw runs show
		const showIo = captureIo();
		expect(await runCli(['runs', 'show', execId, '--vault', vault, '--json'], showIo.io)).toBe(0);
		const shown = JSON.parse(showIo.out.join('\n')) as { execution_id: string; operation: string };
		expect(shown.execution_id).toBe(execId);
		expect(shown.operation).toBe('import');

		// 4. cw runs export
		const exportedExecPath = path.join(work, 'exported-exec.json');
		const expIo = captureIo();
		expect(await runCli(['runs', 'export', execId, '--vault', vault, '--out', exportedExecPath], expIo.io)).toBe(0);
		const parsedExec = parseExecutionRecord(fs.readFileSync(exportedExecPath, 'utf8'));
		expect(parsedExec.ok).toBe(true);

		// 5. cw runs commit-message
		const cmIo = captureIo();
		expect(await runCli(['runs', 'commit-message', execId, '--vault', vault], cmIo.io)).toBe(0);
		expect(cmIo.out.join('\n')).toContain(`Execution-ID: ${execId}`);
		expect(cmIo.out.join('\n')).toContain('unsigned run history');

		// 6. Prepare an external Ed25519 seed file (hex) and public key file (raw)
		const seed = new Uint8Array(ED25519_SEED_BYTE_LENGTH);
		for (let i = 0; i < seed.length; i++) seed[i] = (i * 7 + 13) & 0xff;
		const seedHex = bytesToHex(seed);
		const keyPair = await createEd25519SigningKeyHandleFromSeed(seed, { keyId: 'cli-test-key' });
		const pubKeyPath = path.join(work, 'pub.raw');
		fs.writeFileSync(pubKeyPath, keyPair.publicKey.public_key_bytes);
		const fingerprint = keyPair.publicKey.public_key_fingerprint;
		keyPair.dispose();

		const seedFilePath = path.join(work, 'secret.hex');
		fs.writeFileSync(seedFilePath, `${seedHex}\n`, 'utf8');

		// 7. cw package create (unsigned first)
		const unsignedZip = path.join(work, 'release-unsigned.zip');
		const createUnsigned = captureIo();
		expect(
			await runCli(
				[
					'package', 'create',
					'--vault', vault,
					'--out', unsignedZip,
					'--id', 'nist-mini-pkg',
					'--version', '1.0.0',
					'--title', 'NIST Mini Package',
					'--kind', 'audit-snapshot',
					'--include', 'Frameworks/NIST-mini',
					'--execution', execId,
				],
				createUnsigned.io,
			),
		).toBe(0);
		expect(createUnsigned.out.join('\n')).toContain('unsigned');

		// 8. cw package inspect --json
		const inspectIo = captureIo();
		expect(await runCli(['package', 'inspect', unsignedZip, '--json'], inspectIo.io)).toBe(0);
		const inspected = JSON.parse(inspectIo.out.join('\n')) as { signed: boolean; manifest: { package_id: string; executions: string[] } };
		expect(inspected.signed).toBe(false);
		expect(inspected.manifest.package_id).toBe('nist-mini-pkg');
		expect(inspected.manifest.executions).toContain(execId);

		// 9. cw package export-manifest
		const manifestOut = path.join(work, 'manifest.json');
		const expManIo = captureIo();
		expect(await runCli(['package', 'export-manifest', unsignedZip, '--out', manifestOut], expManIo.io)).toBe(0);
		expect(parsePackageManifest(fs.readFileSync(manifestOut, 'utf8')).ok).toBe(true);

		// 10. cw package sign (and verify secret seed never leaks into stdout, stderr, or zip)
		const signedZip = path.join(work, 'release-signed.zip');
		const signIo = captureIo();
		expect(
			await runCli(
				['package', 'sign', unsignedZip, '--out', signedZip, '--sign-key', seedFilePath, '--key-id', 'cli-test-key'],
				signIo.io,
			),
		).toBe(0);
		expect(signIo.out.join('\n')).not.toContain(seedHex);
		expect(signIo.err.join('\n')).not.toContain(seedHex);
		expect(fs.readFileSync(signedZip).toString('latin1')).not.toContain(seedHex);

		// 11. cw package verify on signed ZIP with public key + trusted fingerprint
		const verifyIo = captureIo();
		expect(
			await runCli(
				['package', 'verify', signedZip, '--public-key', pubKeyPath, '--trust-fingerprint', fingerprint, '--json'],
				verifyIo.io,
			),
		).toBe(0);
		const verified = JSON.parse(verifyIo.out.join('\n')) as {
			inventory_intact: boolean;
			signature_valid: boolean;
			signer_trusted: boolean;
		};
		expect(verified.inventory_intact).toBe(true);
		expect(verified.signature_valid).toBe(true);
		expect(verified.signer_trusted).toBe(true);

		// 12. cw package fre-902-13 (md, txt, json)
		for (const fmt of ['md', 'txt', 'json'] as const) {
			const outDraft = path.join(work, `fre90213.${fmt}`);
			const freIo = captureIo();
			expect(
				await runCli(
					[
						'package', 'fre-902-13', signedZip,
						'--out', outDraft,
						'--format', fmt,
						'--public-key', pubKeyPath,
						'--trust-fingerprint', fingerprint,
					],
					freIo.io,
				),
			).toBe(0);
			const text = fs.readFileSync(outDraft, 'utf8');
			expect(text).toContain('nist-mini-pkg');
			expect(text).toContain(execId);
		}
	}, 60000);

	it('cw stack build --receipt-out writes terminal receipt to a separate file or dir without touching any active vault', async () => {
		const work = tempDir('cw-stack-receipt');
		const stackFile = path.join(work, 'mini.stack.json');
		const outVault = path.join(work, 'built-vault');
		const receiptFile = path.join(work, 'receipts', 'build-receipt.json');

		fs.writeFileSync(
			stackFile,
			JSON.stringify({
				stack: 'v0',
				id: 'mini-receipt-stack',
				label: 'Mini Receipt Stack',
				description: 'Minimal stack fixture verifying separate receipt destination.',
				public: true,
				requires: [],
				steps: [
					{
						id: 'welcome-note',
						kind: 'note',
						path: 'Welcome.md',
						frontmatter: { title: 'Welcome' },
						body: 'Isolated stack note.',
					},
				],
			}),
			'utf8',
		);

		const io = captureIo();
		const code = await runCli(
			['stack', 'build', '--file', stackFile, '--vault', outVault, '--receipt-out', receiptFile],
			io.io,
		);
		expect(code).toBe(0);
		expect(fs.existsSync(receiptFile)).toBe(true);
		expect(fs.existsSync(path.join(outVault, '_crosswalker', 'executions'))).toBe(false);

		const parsed = parseExecutionRecord(fs.readFileSync(receiptFile, 'utf8'));
		expect(parsed.ok).toBe(true);
		if (parsed.ok) {
			expect(parsed.value.operation).toBe('stack-build');
			expect(parsed.value.status).toBe('succeeded');
			expect(parsed.value.write_policy.receipt_destination).toBe('separate-file');
		}

		// Directory mode for --receipt-out
		const outVault2 = path.join(work, 'built-vault-2');
		const receiptDir = path.join(work, 'receipts-dir');
		const io2 = captureIo();
		const code2 = await runCli(
			['stack', 'build', '--file', stackFile, '--vault', outVault2, '--receipt-out', receiptDir],
			io2.io,
		);
		expect(code2).toBe(0);
		const dirStore = FsExecutionStore.forDirectory(receiptDir);
		const summaries = await dirStore.list();
		expect(summaries).toHaveLength(1);
		expect(summaries[0].operation).toBe('stack-build');
		expect(summaries[0].status).toBe('succeeded');
	});
});
