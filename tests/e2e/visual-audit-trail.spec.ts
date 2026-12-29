/**
 * visual-audit-trail.spec.ts — real-Obsidian E2E verification and visual proof
 * for the v0.1.8 audit trail, Run History modal, Package Inspector/Creator
 * modal, tamper detection, and opt-in Audit and attestation settings.
 *
 * Contract order:
 *   1. Real bound SSSOM crosswalk import writes create-once Execution Record
 *      under `_crosswalker/executions/exec-*.json` and stamps execution_id on
 *      generated notes.
 *   2. `crosswalker:browse-run-history` lists and selects the real receipt with
 *      operation, status, outputs, and validation counts -> `01-run-history.png`.
 *   3. Crosswalker Settings -> Advanced -> Audit and attestation shows signing
 *      and Git summaries off by default with honest unsigned wording
 *      -> `02-audit-settings.png`.
 *   4. `crosswalker:inspect-verify-package` verifies an intact package ZIP
 *      containing the live note + live receipt (`Inventory intact: true`,
 *      `Signature valid: false (unsigned)`, `Signer trusted: false`)
 *      -> `03-package-verify-intact.png`, then rejects a 1-byte tampered ZIP
 *      (`Inventory intact: false (corrupted)`) -> `04-package-verify-tampered.png`.
 *   5. `crosswalker:create-package-snapshot` lists the live execution receipt
 *      and shows the default disabled-signing notice -> `05-package-create.png`.
 *   6. Zero uncaught page errors or console errors across the full flow.
 *
 * Run:
 *   bun run e2e:xvfb -- --spec tests/e2e/visual-audit-trail.spec.ts
 *
 * Screenshots land in `$CW_E2E_SCREENSHOT_DIR` or `test-screenshots/audit-trail/`.
 */

import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { unzipSync, zipSync, type Zippable } from 'fflate';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { obsidianPage } from 'wdio-obsidian-service';
import type { ExecutionId, ExecutionRecord } from '../../src/audit/contracts';
import {
	buildPackageManifest,
	createMemoryByteReader,
	createPackageZip,
} from '../../src/audit/package';
import { readFrontmatterFromDisk } from './helpers/vault-readiness';

const OUT = path.resolve(process.env.CW_E2E_SCREENSHOT_DIR ?? 'test-screenshots/audit-trail');

const MAPPINGS_FOLDER = '_crosswalker/mappings/csf-to-iso27001';
const EXECUTIONS_FOLDER = '_crosswalker/executions';

const TEST_SSSOM_TSV = `# subject_source: "csf"
# object_source: "iso27001"
# mapping_set_id: "https://crosswalker.dev/fixtures/e2e-audit-trail"
# mapping_provider: "Crosswalker Audit E2E"
subject_id\tsubject_label\tpredicate_id\tobject_id\tobject_label\tmapping_justification\tconfidence
csf:GV.OC-01\tOrganizational Context\tskos:closeMatch\tiso27001:A.5.1\tInformation security policies\tsemapv:ManualMappingCuration\t0.85
csf:ID.AM-01\tAsset Management\tskos:exactMatch\tiso27001:A.5.9\tInventory of assets\tsemapv:ManualMappingCuration\t0.95
csf:PR.AC-01\tIdentity Management\tskos:exactMatch\tiso27001:A.5.16\tIdentity management\tsemapv:ManualMappingCuration\t0.95
csf:PR.AC-03\tRemote Access\tskos:relatedMatch\tiso27001:A.5.18\tAccess rights\tsemapv:LexicalMatching\t0.72
csf:DE.CM-01\tNetwork monitoring\tskos:closeMatch\tiso27001:A.5.7\tThreat intelligence\tsemapv:ManualMappingCuration\t0.78
`;

async function closeAllModalsAndSettings(): Promise<void> {
	await browser.executeObsidian(async ({ app }) => {
		const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
		document.querySelectorAll('.modal-close-button, .modal-header-button').forEach((btn) => {
			(btn as HTMLElement).click();
		});
		// @ts-expect-error -- internal setting API
		app.setting?.close?.();
		await sleep(150);
	});
}

describe('Visual — v0.1.8 audit trail, run history, and package verification', function () {
	this.timeout(180_000);

	let sandboxVaultPath = '';
	let recordedExecutionId: ExecutionId | null = null;
	let receiptRelPath = '';
	let liveNoteRelPath = '';
	let intactZipBytes: Uint8Array | null = null;

	before(async () => {
		mkdirSync(OUT, { recursive: true });
		sandboxVaultPath = await obsidianPage.getVaultPath();

		// Install page/console error collector and clean prior audit test state.
		await browser.executeObsidian(async ({ app }, dirs) => {
			const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
			const win = window as unknown as {
				__cwAuditErrors?: string[];
				__cwAuditCleanup?: () => void;
			};
			win.__cwAuditCleanup?.();

			const errors: string[] = [];
			win.__cwAuditErrors = errors;

			const origConsoleError = console.error.bind(console);
			const formatArg = (arg: unknown): string => {
				if (arg instanceof Error) return arg.stack || arg.message;
				if (typeof arg === 'string') return arg;
				try {
					return JSON.stringify(arg);
				} catch {
					return String(arg);
				}
			};
			console.error = (...args: unknown[]) => {
				errors.push(`console.error: ${args.map(formatArg).join(' ')}`);
				origConsoleError(...args);
			};

			const onError = (evt: ErrorEvent) => {
				errors.push(`window.error: ${evt.message || String(evt.error)}`);
			};
			const onRejection = (evt: PromiseRejectionEvent) => {
				errors.push(`unhandledrejection: ${formatArg(evt.reason)}`);
			};
			window.addEventListener('error', onError);
			window.addEventListener('unhandledrejection', onRejection);

			win.__cwAuditCleanup = () => {
				console.error = origConsoleError;
				window.removeEventListener('error', onError);
				window.removeEventListener('unhandledrejection', onRejection);
			};

			// Ensure light theme and dismiss startup notices for clean screenshots.
			document.body.classList.remove('theme-dark');
			document.body.classList.add('theme-light');
			document.querySelectorAll('.notice-container .notice').forEach((n) => {
				(n as HTMLElement).click();
			});

			// Clean any prior mapping notes or execution receipts in this sandbox.
			for (const dir of dirs) {
				const folder = app.vault.getAbstractFileByPath(dir);
				if (folder) {
					// @ts-expect-error -- internal trash API, safe in sandbox vault
					await app.vault.trash(folder, false);
				} else if (await app.vault.adapter.exists(dir)) {
					await app.vault.adapter.rmdir(dir, true);
				}
			}
			await sleep(200);
		}, [MAPPINGS_FOLDER, EXECUTIONS_FOLDER]);
	});

	after(async () => {
		await closeAllModalsAndSettings();
		await browser.executeObsidian(() => {
			const win = window as unknown as { __cwAuditCleanup?: () => void };
			win.__cwAuditCleanup?.();
		});
	});

	it('triggers a real bound import and writes a create-once Execution Record under _crosswalker/executions/', async () => {
		const importSummary = await browser.executeObsidian(async ({ app }, tsv) => {
			// @ts-expect-error -- internal plugin registry used only by E2E
			const plugin = app.plugins.plugins.crosswalker;
			const recording = plugin.createVaultExecutionRecording();
			const res = await plugin.runSssomImportForE2E(tsv, {
				importSet: 'new',
				overwriteMode: 'skip',
				executionRecording: {
					...recording,
					sourceLabel: 'nist-csf-iso27001-e2e.sssom.tsv',
					sourceBytes: new TextEncoder().encode(tsv),
					sourceFormat: 'sssom-tsv',
				},
			});
			const execListing = await app.vault.adapter.exists('_crosswalker/executions')
				? await app.vault.adapter.list('_crosswalker/executions')
				: { files: [], folders: [] };
			return {
				skipped: res.skipped ?? null,
				executionId: res.executionRecord?.execution_id ?? null,
				executionStatus: res.executionRecord?.status ?? null,
				executionOperation: res.executionRecord?.operation ?? null,
				executionLocation: res.executionLocation ?? null,
				createdNotes: res.generation?.created ?? [],
				execFiles: execListing.files,
			};
		}, TEST_SSSOM_TSV);

		expect(importSummary.skipped).toBeNull();
		expect(importSummary.executionId).toMatch(/^exec-/);
		expect(importSummary.executionStatus).toBe('succeeded');
		expect(importSummary.executionOperation).toBe('crosswalk-import');
		expect(importSummary.createdNotes.length).toBeGreaterThanOrEqual(5);

		recordedExecutionId = importSummary.executionId as ExecutionId;
		receiptRelPath = `${EXECUTIONS_FOLDER}/${recordedExecutionId}.json`;
		liveNoteRelPath = importSummary.createdNotes[0] as string;

		expect(importSummary.execFiles).toContain(receiptRelPath);

		// Verify the receipt on disk is a schema-shaped, create-once Execution Record.
		const receiptDiskPath = path.join(sandboxVaultPath, receiptRelPath);
		expect(existsSync(receiptDiskPath)).toBe(true);
		const record = JSON.parse(readFileSync(receiptDiskPath, 'utf8')) as ExecutionRecord;
		expect(record.execution_id).toBe(recordedExecutionId);
		expect(record.operation).toBe('crosswalk-import');
		expect(record.status).toBe('succeeded');
		expect(record.outputs.state).toBe('recorded');
		if (record.outputs.state === 'recorded') {
			expect(record.outputs.items.length).toBeGreaterThanOrEqual(5);
		}

		// Verify execution-linked provenance stamped onto the live vault note.
		const noteFm = await readFrontmatterFromDisk(liveNoteRelPath) as Record<string, any> | null;
		expect(noteFm?._crosswalker?.execution_id).toBe(recordedExecutionId);
	});

	it('opens Browse run history, selects the real receipt, and captures 01-run-history.png', async () => {
		expect(recordedExecutionId).toBeTruthy();
		await closeAllModalsAndSettings();

		await browser.executeObsidianCommand('crosswalker:browse-run-history');

		const view = await browser.executeObsidian(async () => {
			const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
			const deadline = Date.now() + 8_000;
			while (Date.now() < deadline) {
				const selected = document.querySelector('.crosswalker-audit-modal .crosswalker-audit-row.is-selected');
				const detail = document.querySelector('.crosswalker-audit-modal .crosswalker-audit-detail');
				if (selected && detail && (detail.textContent ?? '').includes('Execution summary')) {
					break;
				}
				await sleep(100);
			}
			await sleep(250);

			const modal = document.querySelector('.crosswalker-audit-modal');
			const title = modal?.querySelector('.modal-title')?.textContent?.trim() ?? '';
			const subtitle = modal?.querySelector('.crosswalker-audit-subtitle')?.textContent?.trim() ?? '';
			const rows = Array.from(modal?.querySelectorAll('.crosswalker-audit-row') ?? []);
			const selectedRow = modal?.querySelector('.crosswalker-audit-row.is-selected') as HTMLElement | null;
			const filterSelects = Array.from(modal?.querySelectorAll('.crosswalker-audit-filters select') ?? []) as HTMLElement[];
			const filterTopDelta = filterSelects.length >= 2
				? Math.abs(filterSelects[0].getBoundingClientRect().top - filterSelects[1].getBoundingClientRect().top)
				: 0;
			const detailText = modal?.querySelector('.crosswalker-audit-detail')?.textContent ?? '';
			return {
				found: !!modal,
				title,
				subtitle,
				rowCount: rows.length,
				selectedId: selectedRow?.querySelector('.crosswalker-audit-id')?.textContent?.trim() ?? '',
				selectedOp: selectedRow?.querySelector('.crosswalker-audit-op')?.textContent?.trim() ?? '',
				selectedStatus: selectedRow?.querySelector('.crosswalker-audit-badge')?.textContent?.trim() ?? '',
				selectedRowHeight: selectedRow?.clientHeight ?? 0,
				selectedRowScrollHeight: selectedRow?.scrollHeight ?? 0,
				filterTopDelta,
				detailText,
			};
		});

		await browser.saveScreenshot(path.join(OUT, '01-run-history.png'));

		expect(view.found).toBe(true);
		expect(view.title).toBe('Run history');
		expect(view.subtitle).toContain('Unsigned receipts provide run history and version history');
		expect(view.rowCount).toBeGreaterThanOrEqual(1);
		expect(view.selectedId).toBe(recordedExecutionId);
		expect(view.selectedOp).toBe('crosswalk-import');
		expect(view.selectedStatus).toBe('succeeded');
		expect(view.selectedRowHeight).toBeGreaterThanOrEqual(55);
		expect(view.selectedRowScrollHeight).toBeLessThanOrEqual(view.selectedRowHeight + 2);
		expect(view.filterTopDelta).toBeLessThanOrEqual(4);
		expect(view.detailText).toContain(recordedExecutionId!);
		expect(view.detailText).toContain('crosswalk-import');
		expect(view.detailText).toContain('succeeded');
		expect(view.detailText).toMatch(/Recorded \d+ outputs:/);
		expect(view.detailText).toMatch(/Validation: .*checked \d+, passed \d+, failed \d+/);

		await closeAllModalsAndSettings();
	});

	it('opens Audit and attestation settings, verifies opt-in defaults, and captures 02-audit-settings.png', async () => {
		await closeAllModalsAndSettings();

		const settingsState = await browser.executeObsidian(async ({ app }) => {
			const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
			// @ts-expect-error -- internal setting API
			app.setting.open();
			await sleep(250);
			// @ts-expect-error -- internal setting API
			app.setting.openTabById('crosswalker');

			const deadline = Date.now() + 8_000;
			while (Date.now() < deadline) {
				if (document.querySelector('.crosswalker-settings-cardgrid')) break;
				await sleep(100);
			}

			const cards = Array.from(document.querySelectorAll('.crosswalker-settings-card'));
			const advancedCard = cards.find(
				(c) => c.querySelector('.crosswalker-settings-card-title')?.textContent?.trim() === 'Advanced',
			) as HTMLButtonElement | undefined;
			if (!advancedCard) return { ok: false as const, reason: 'Advanced card not found' };
			advancedCard.click();
			await sleep(300);

			const details = document.querySelector('.crosswalker-settings-advanced') as HTMLDetailsElement | null;
			const wasOpenByDefault = Boolean(details?.open);
			if (details && !details.open) {
				details.open = true;
				await sleep(150);
			}

			const items = Array.from(document.querySelectorAll('.crosswalker-settings .setting-item'));
			const findItem = (name: string) =>
				items.find((el) => el.querySelector('.setting-item-name')?.textContent?.trim() === name);

			const auditHeading = findItem('Audit and attestation');
			auditHeading?.scrollIntoView({ block: 'start' });
			await sleep(250);

			const hintEl = Array.from(document.querySelectorAll('.crosswalker-settings-advanced-hint'))
				.find((el) => (el.textContent ?? '').includes('_crosswalker/executions/'));

			const gitItem = findItem('Enable Git commit summaries');
			const signItem = findItem('Enable package signing');
			const keySourceItem = findItem('Signing key source');

			const gitToggleEnabled = Boolean(gitItem?.querySelector('.checkbox-container.is-enabled'));
			const signToggleEnabled = Boolean(signItem?.querySelector('.checkbox-container.is-enabled'));
			const keySourceSelect = keySourceItem?.querySelector('select') as HTMLSelectElement | null;

			return {
				ok: true as const,
				wasOpenByDefault,
				hasAuditHeading: Boolean(auditHeading),
				hintText: hintEl?.textContent?.trim() ?? '',
				gitToggleEnabled,
				signToggleEnabled,
				keySourceValue: keySourceSelect?.value ?? '',
				keySourceLabel: keySourceSelect?.selectedOptions?.[0]?.textContent?.trim() ?? '',
			};
		});

		await browser.saveScreenshot(path.join(OUT, '02-audit-settings.png'));

		expect(settingsState.ok).toBe(true);
		if (settingsState.ok) {
			expect(settingsState.wasOpenByDefault).toBe(true);
			expect(settingsState.hasAuditHeading).toBe(true);
			expect(settingsState.hintText).toContain('Unsigned receipts provide run history and version history only');
			expect(settingsState.hintText).toContain('strictly opt-in');
			expect(settingsState.gitToggleEnabled).toBe(false);
			expect(settingsState.signToggleEnabled).toBe(false);
			expect(settingsState.keySourceValue).toBe('disabled');
			expect(settingsState.keySourceLabel).toContain('unsigned run history only');
		}

		await closeAllModalsAndSettings();
	});

	it('verifies an intact package ZIP and rejects a 1-byte tampered ZIP in Package Inspector', async () => {
		expect(recordedExecutionId).toBeTruthy();
		expect(liveNoteRelPath).toBeTruthy();
		expect(receiptRelPath).toBeTruthy();

		// Build a real package ZIP using Crosswalker's browser-safe package builder
		// containing the live vault note and the live execution receipt.
		const liveNoteBytes = new Uint8Array(readFileSync(path.join(sandboxVaultPath, liveNoteRelPath)));
		const liveReceiptBytes = new Uint8Array(readFileSync(path.join(sandboxVaultPath, receiptRelPath)));

		const filesMap = new Map<string, Uint8Array>([
			[liveNoteRelPath, liveNoteBytes],
			[receiptRelPath, liveReceiptBytes],
		]);
		const reader = createMemoryByteReader(filesMap);
		const manifest = await buildPackageManifest({
			package_id: 'crosswalker-e2e-audit',
			package_version: '1.0.0',
			package_kind: 'audit-snapshot',
			title: 'Crosswalker E2E Audit Snapshot',
			artifacts: [
				{
					path: liveNoteRelPath,
					role: 'crosswalk-edge',
					media_type: 'text/markdown',
					execution_id: recordedExecutionId!,
				},
				{
					path: receiptRelPath,
					role: 'execution-record',
					media_type: 'application/json',
					identity: recordedExecutionId!,
				},
			],
			reader,
			executions: [recordedExecutionId!],
		});

		intactZipBytes = createPackageZip({
			manifest,
			files: filesMap,
		});

		// Open Inspect and verify package modal and feed the intact ZIP.
		await closeAllModalsAndSettings();
		await browser.executeObsidianCommand('crosswalker:inspect-verify-package');

		const intactView = await browser.executeObsidian(async (_ctx, payload) => {
			const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
			const deadline = Date.now() + 8_000;
			let fileInput: HTMLInputElement | null = null;
			while (Date.now() < deadline) {
				fileInput = document.querySelector('.crosswalker-audit-modal .crosswalker-audit-dropzone input[type="file"]');
				if (fileInput) break;
				await sleep(100);
			}
			if (!fileInput) return { ok: false as const, reason: 'file input not found' };

			const bytes = new Uint8Array(payload.bytes);
			const dt = new DataTransfer();
			dt.items.add(new File([bytes], payload.fileName, { type: 'application/zip' }));
			fileInput.files = dt.files;
			fileInput.dispatchEvent(new Event('change', { bubbles: true }));

			const verdictDeadline = Date.now() + 8_000;
			while (Date.now() < verdictDeadline) {
				if (document.querySelector('.crosswalker-audit-modal .crosswalker-audit-axes')) break;
				await sleep(100);
			}
			await sleep(250);

			const modal = document.querySelector('.crosswalker-audit-modal');
			const axesHeading = Array.from(modal?.querySelectorAll('.setting-item-heading .setting-item-name') ?? [])
				.find((el) => el.textContent?.trim() === 'Verification verdicts');
			axesHeading?.scrollIntoView({ block: 'start' });
			await sleep(200);

			const axes = Array.from(modal?.querySelectorAll('.crosswalker-audit-axis') ?? []).map((el) => ({
				label: el.querySelector('.crosswalker-audit-axis-label')?.textContent?.trim() ?? '',
				value: el.querySelector('.crosswalker-audit-axis-val')?.textContent?.trim() ?? '',
				isOk: Boolean(el.querySelector('.crosswalker-audit-axis-val.is-ok')),
				isError: Boolean(el.querySelector('.crosswalker-audit-axis-val.is-error')),
			}));
			const postureEl = modal?.querySelector('.crosswalker-audit-posture');
			const freBtn = Array.from(modal?.querySelectorAll('button') ?? [])
				.find((b) => b.textContent?.trim() === 'Export FRE 902(13) Markdown') as HTMLButtonElement | undefined;
			const exportInfo = modal?.querySelector('.crosswalker-audit-export-setting .setting-item-info') as HTMLElement | null;

			return {
				ok: true as const,
				axes,
				postureText: postureEl?.textContent?.trim() ?? '',
				postureClass: postureEl?.className ?? '',
				errorCount: modal?.querySelectorAll('.crosswalker-audit-errors li').length ?? 0,
				modalText: modal?.textContent ?? '',
				freDisabled: freBtn?.disabled ?? null,
				exportInfoWidth: exportInfo?.getBoundingClientRect().width ?? 0,
			};
		}, { fileName: 'crosswalker-e2e-audit-1.0.0.zip', bytes: Array.from(intactZipBytes) });

		await browser.saveScreenshot(path.join(OUT, '03-package-verify-intact.png'));

		expect(intactView.ok).toBe(true);
		if (intactView.ok) {
			expect(intactView.axes).toEqual([
				{ label: 'Inventory intact', value: 'Yes (intact)', isOk: true, isError: false },
				{ label: 'Signature valid', value: 'No (unsigned)', isOk: false, isError: false },
				{ label: 'Signer trusted', value: 'Not applicable. This package is not signed, so there is no signer to trust.', isOk: false, isError: false },
			]);
			expect(intactView.postureClass).toContain('is-warn');
			expect(intactView.postureText).toContain('Unsigned package: SHA-256 inventory integrity and version history verified');
			expect(intactView.errorCount).toBe(0);
			expect(intactView.modalText).toContain('crosswalker-e2e-audit');
			expect(intactView.modalText).toContain(recordedExecutionId!);
			expect(intactView.freDisabled).toBe(false);
			expect(intactView.exportInfoWidth).toBeGreaterThanOrEqual(300);
		}

		// Flip 1 byte inside the live vault note payload while keeping
		// package-manifest.json unchanged, then load the tampered ZIP into the modal.
		const unpacked = unzipSync(intactZipBytes);
		const noteEntry = unpacked[liveNoteRelPath];
		expect(noteEntry).toBeDefined();
		const tamperedNote = new Uint8Array(noteEntry);
		tamperedNote[tamperedNote.byteLength - 1] ^= 0x01;

		const tamperedZippable = Object.create(null) as Zippable;
		const fixedMtime = new Date(2000, 0, 1, 0, 0, 0);
		for (const key of Object.keys(unpacked).sort()) {
			const data = key === liveNoteRelPath ? tamperedNote : unpacked[key];
			tamperedZippable[key] = [data, { level: 6, mtime: fixedMtime }];
		}
		const tamperedZipBytes = zipSync(tamperedZippable, { level: 6, mtime: fixedMtime });

		const tamperedView = await browser.executeObsidian(async (_ctx, payload) => {
			const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
			const fileInput = document.querySelector<HTMLInputElement>(
				'.crosswalker-audit-modal .crosswalker-audit-dropzone input[type="file"]',
			);
			if (!fileInput) return { ok: false as const, reason: 'file input not found' };

			const bytes = new Uint8Array(payload.bytes);
			const dt = new DataTransfer();
			dt.items.add(new File([bytes], payload.fileName, { type: 'application/zip' }));
			fileInput.files = dt.files;
			fileInput.dispatchEvent(new Event('change', { bubbles: true }));

			const verdictDeadline = Date.now() + 8_000;
			while (Date.now() < verdictDeadline) {
				const posture = document.querySelector('.crosswalker-audit-modal .crosswalker-audit-posture.is-error');
				if (posture) break;
				await sleep(100);
			}
			await sleep(250);

			const modal = document.querySelector('.crosswalker-audit-modal');
			const axesHeading = Array.from(modal?.querySelectorAll('.setting-item-heading .setting-item-name') ?? [])
				.find((el) => el.textContent?.trim() === 'Verification verdicts');
			axesHeading?.scrollIntoView({ block: 'start' });
			await sleep(200);

			const axes = Array.from(modal?.querySelectorAll('.crosswalker-audit-axis') ?? []).map((el) => ({
				label: el.querySelector('.crosswalker-audit-axis-label')?.textContent?.trim() ?? '',
				value: el.querySelector('.crosswalker-audit-axis-val')?.textContent?.trim() ?? '',
				isOk: Boolean(el.querySelector('.crosswalker-audit-axis-val.is-ok')),
				isError: Boolean(el.querySelector('.crosswalker-audit-axis-val.is-error')),
			}));
			const postureEl = modal?.querySelector('.crosswalker-audit-posture');
			const errors = Array.from(modal?.querySelectorAll('.crosswalker-audit-errors li') ?? [])
				.map((li) => li.textContent?.trim() ?? '');
			const freBtn = Array.from(modal?.querySelectorAll('button') ?? [])
				.find((b) => b.textContent?.trim() === 'Export FRE 902(13) Markdown') as HTMLButtonElement | undefined;

			return {
				ok: true as const,
				axes,
				postureText: postureEl?.textContent?.trim() ?? '',
				postureClass: postureEl?.className ?? '',
				errors,
				freDisabled: freBtn?.disabled ?? null,
			};
		}, { fileName: 'crosswalker-e2e-audit-tampered-1.0.0.zip', bytes: Array.from(tamperedZipBytes) });

		await browser.saveScreenshot(path.join(OUT, '04-package-verify-tampered.png'));

		expect(tamperedView.ok).toBe(true);
		if (tamperedView.ok) {
			expect(tamperedView.axes[0]).toEqual({
				label: 'Inventory intact',
				value: 'No (corrupted)',
				isOk: false,
				isError: true,
			});
			expect(tamperedView.postureClass).toContain('is-error');
			expect(tamperedView.postureText).toContain('Package integrity failed.');
			expect(tamperedView.errors.length).toBeGreaterThanOrEqual(1);
			expect(tamperedView.errors.join(' ')).toContain(liveNoteRelPath);
			expect(tamperedView.freDisabled).toBe(true);
		}

		await closeAllModalsAndSettings();
	});

	it('opens Create package or audit snapshot, verifies disabled-signing default, and captures 05-package-create.png', async () => {
		expect(recordedExecutionId).toBeTruthy();
		await closeAllModalsAndSettings();

		await browser.executeObsidianCommand('crosswalker:create-package-snapshot');

		const createView = await browser.executeObsidian(async () => {
			const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
			const deadline = Date.now() + 8_000;
			while (Date.now() < deadline) {
				const picker = document.querySelector('.crosswalker-audit-modal .crosswalker-audit-exec-picker');
				if (picker) break;
				await sleep(100);
			}
			await sleep(250);

			const modal = document.querySelector('.crosswalker-audit-modal');
			const activeTab = modal?.querySelector('.crosswalker-audit-tab.is-active')?.textContent?.trim() ?? '';
			const execRows = Array.from(modal?.querySelectorAll('.crosswalker-audit-checkbox-row') ?? [])
				.map((el) => el.textContent?.trim() ?? '');
			const subtitles = Array.from(modal?.querySelectorAll('.crosswalker-audit-subtitle') ?? [])
				.map((el) => el.textContent?.trim() ?? '');
			const disabledNotice = subtitles.find((t) => t.includes('Detached signing is disabled')) ?? '';

			const firstCheckbox = modal?.querySelector<HTMLInputElement>('.crosswalker-audit-checkbox-row input[type="checkbox"]');
			if (firstCheckbox) {
				firstCheckbox.click();
				await sleep(100);
			}
			const execHeadingText = Array.from(modal?.querySelectorAll('.setting-item-heading .setting-item-name') ?? [])
				.find((el) => (el.textContent ?? '').startsWith('Execution receipts'))?.textContent?.trim() ?? '';

			// Scroll down so the execution picker, disabled-signing notice, and CTA button are clearly visible.
			const signingHeading = Array.from(modal?.querySelectorAll('.setting-item-heading .setting-item-name') ?? [])
				.find((el) => el.textContent?.trim() === 'Vault content to include');
			signingHeading?.scrollIntoView({ block: 'start' });
			await sleep(200);

			const hasPasswordSeedInput = Boolean(modal?.querySelector('input[type="password"]'));
			const hasSignToggle = Array.from(modal?.querySelectorAll('.setting-item-name') ?? [])
				.some((el) => el.textContent?.trim() === 'Sign manifest with an ephemeral key');

			return {
				found: Boolean(modal),
				activeTab,
				execRows,
				execHeadingText,
				disabledNotice,
				hasPasswordSeedInput,
				hasSignToggle,
			};
		});

		await browser.saveScreenshot(path.join(OUT, '05-package-create.png'));

		expect(createView.found).toBe(true);
		expect(createView.activeTab).toBe('Create package');
		expect(createView.execRows.some((r) => r.includes(recordedExecutionId!))).toBe(true);
		expect(createView.execHeadingText).toBe('Execution receipts (1 selected)');
		expect(createView.disabledNotice).toContain('Detached signing is disabled in Settings > Advanced > Audit and attestation.');
		expect(createView.hasPasswordSeedInput).toBe(false);
		expect(createView.hasSignToggle).toBe(false);

		await closeAllModalsAndSettings();
	});

	it('recorded zero uncaught page errors or console errors across the audit flow', async () => {
		const errors = await browser.executeObsidian(() => {
			const win = window as unknown as { __cwAuditErrors?: string[] };
			return [...(win.__cwAuditErrors ?? [])];
		});
		expect(errors).toEqual([]);
	});
});
