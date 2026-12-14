/** @jest-environment node */
/**
 * CLI tests for `cw runs`, `cw package`, and `cw stack build --receipt-out`.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { unzipSync, zipSync } from 'fflate';
import { parseAuditEventNdjson, DEFAULT_AUDIT_EVENTS_PATH } from '../../src/audit/execution';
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
	it('records one verification for intact, changed and missing files only in an explicit vault', async () => {
		const root = tempDir('verify-events');
		const vault = path.join(root, 'vault');
		fs.mkdirSync(vault);
		const filename = 'Release.md';
		fs.writeFileSync(path.join(vault, filename), 'Original');
		const zip = path.join(root, 'archive.zip');
		expect(await runCli(['package', 'create', '--vault', vault, '--id', 'example', '--title', 'Example', '--version', '1', '--out', zip, '--include', filename], captureIo().io)).toBe(0);
		const log = path.join(vault, DEFAULT_AUDIT_EVENTS_PATH);
		const plain = captureIo();
		expect(await runCli(['package', 'verify', zip], plain.io)).toBe(0);
		expect(plain.out.join('\n')).toMatch(/nothing was recorded/i);
		expect(fs.existsSync(log)).toBe(false);
		const files = unzipSync(fs.readFileSync(zip));
		for (const i of [0, 1, 2]) {
			if (i === 1) files[filename] = Buffer.from('Different length');
			if (i === 2) delete files[filename];
			fs.writeFileSync(zip, zipSync(files));
			const result = captureIo();
			expect(await runCli(['package', 'verify', zip, '--vault', vault, '--json'], result.io)).toBe(i ? 1 : 0);
			const events = parseAuditEventNdjson(fs.readFileSync(log, 'utf8'));
			expect(events).toHaveLength(i + 1);
			const facts = { package_id: 'example', package_version: '1', inventory_intact: !i,
				signature_valid: false, signer_trusted: false, affected_files: i ? [filename] : [],
				manifest_digest: expect.stringMatching(/^sha256-[a-f0-9]{64}$/) };
			expect(events[i]).toMatchObject({ event: 'package_verified', details: facts });
			expect(events[i].execution_id).toBe(events[0].execution_id);
			expect(JSON.parse(result.out.join('\n'))).toMatchObject({ ...facts, recorded: true });
		}
		fs.writeFileSync(zip, zipSync({ [filename]: Buffer.from('No manifest') }));
		expect(await runCli(['package', 'verify', zip, '--vault', vault], captureIo().io)).toBe(1);
		const events = parseAuditEventNdjson(fs.readFileSync(log, 'utf8'));
		expect(events).toHaveLength(4);
		expect(events[3].details).toMatchObject({ package_id: null, inventory_intact: false,
			zip_digest: expect.stringMatching(/^sha256-[a-f0-9]{64}$/), affected_files: ['package-manifest.json'] });
		expect(fs.readdirSync(path.dirname(log))).toEqual(['audit-events.ndjson']);
	});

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

	it('refuses in-vault --sign-key paths and symlink --include escapes during cw package create', async () => {
		const work = tempDir('pkg-security');
		const vault = path.join(work, 'vault');
		const outside = path.join(work, 'outside');
		fs.mkdirSync(path.join(vault, 'Notes'), { recursive: true });
		fs.mkdirSync(outside, { recursive: true });
		fs.writeFileSync(path.join(vault, 'Notes', 'AC-1.md'), '# AC-1\n', 'utf8');
		const secretFile = path.join(outside, 'secret.txt');
		fs.writeFileSync(secretFile, 'top-secret-outside-vault\n', 'utf8');

		// 1. In-vault signing key must be rejected before collecting payloads (Gate 3 D8).
		const inVaultKey = path.join(vault, 'signing-key.bin');
		fs.writeFileSync(inVaultKey, Buffer.alloc(32, 0x42));
		const outKeyZip = path.join(work, 'must-not-exist-key.zip');
		const keyIo = captureIo();
		const keyCode = await runCli(
			[
				'package', 'create',
				'--vault', vault,
				'--out', outKeyZip,
				'--id', 'bad-key-pkg',
				'--version', '1.0.0',
				'--title', 'Bad Key Pkg',
				'--sign-key', inVaultKey,
			],
			keyIo.io,
		);
		expect(keyCode).not.toBe(0);
		expect(keyIo.err.join('\n')).toMatch(/outside the vault directory/i);
		expect(fs.existsSync(outKeyZip)).toBe(false);
		fs.rmSync(inVaultKey);

		// 2. Explicit --include symlinked file escaping the vault must be rejected.
		const fileLink = path.join(vault, 'Notes', 'leak.md');
		fs.symlinkSync(secretFile, fileLink);
		const outLinkZip = path.join(work, 'must-not-exist-symlink.zip');
		const linkIo = captureIo();
		const linkCode = await runCli(
			[
				'package', 'create',
				'--vault', vault,
				'--out', outLinkZip,
				'--id', 'bad-link-pkg',
				'--version', '1.0.0',
				'--title', 'Bad Link Pkg',
				'--include', 'Notes/leak.md',
			],
			linkIo.io,
		);
		expect(linkCode).not.toBe(0);
		expect(linkIo.err.join('\n')).toMatch(/symbolic link/i);
		expect(fs.existsSync(outLinkZip)).toBe(false);

		// 3. Explicit --include directory containing a symlink must also be rejected.
		const dirLinkIo = captureIo();
		const dirLinkCode = await runCli(
			[
				'package', 'create',
				'--vault', vault,
				'--out', outLinkZip,
				'--id', 'bad-dir-link-pkg',
				'--version', '1.0.0',
				'--title', 'Bad Dir Link Pkg',
				'--include', 'Notes',
			],
			dirLinkIo.io,
		);
		expect(dirLinkCode).not.toBe(0);
		expect(dirLinkIo.err.join('\n')).toMatch(/symbolic link/i);
		expect(fs.existsSync(outLinkZip)).toBe(false);

		// 4. Symlinked ancestor directory in --include must be rejected.
		const dirSymlink = path.join(vault, 'EscapedDir');
		fs.symlinkSync(outside, dirSymlink);
		const ancIo = captureIo();
		const ancCode = await runCli(
			[
				'package', 'create',
				'--vault', vault,
				'--out', outLinkZip,
				'--id', 'bad-anc-pkg',
				'--version', '1.0.0',
				'--title', 'Bad Anc Pkg',
				'--include', 'EscapedDir/secret.txt',
			],
			ancIo.io,
		);
		expect(ancCode).not.toBe(0);
		expect(ancIo.err.join('\n')).toMatch(/symbolic link/i);
		expect(fs.existsSync(outLinkZip)).toBe(false);
	});
});
