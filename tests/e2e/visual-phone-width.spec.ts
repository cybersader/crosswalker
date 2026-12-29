/**
 * visual-phone-width.spec.ts — Phone-width (390x844, Obsidian mobile emulation)
 * and desktop (1280x800) visual + layout verification for issue #301.
 *
 * Opens Crosswalker's main screens with invented synthetic data in both light
 * and dark themes at desktop (1280x800) and emulated phone (390x844) widths:
 *   1. Import wizard: file choice (Step 1), column table (Step 2), review (Step 3)
 *   2. Run history modal
 *   3. Package inspector modal (intact synthetic ZIP verified)
 *   4. Mapping review view (grid + details drawer)
 *   5. Saved query browser modal
 *   6. Workspace view (with installed synthetic framework)
 *   7. Settings tab (overview hub + Output section)
 *   8. Evidence link modal ("Link evidence to a control")
 *
 * Output directory defaults to `test-screenshots/phone-width` and can be
 * overridden with `CW_PHONE_OUT` (for example `.workspace/phone-before` or
 * `.workspace/phone-after`).
 *
 * Run via shared queue:
 *   bun run e2e:xvfb -- --spec tests/e2e/visual-phone-width.spec.ts
 */

import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { obsidianPage } from 'wdio-obsidian-service';
import type { ExecutionId } from '../../src/audit/contracts';
import {
	buildPackageManifest,
	createMemoryByteReader,
	createPackageZip,
} from '../../src/audit/package';
import {
	MAPPING_TABLE_FORMAT,
	assignMappingRowIds,
	serializeMappingTable,
	type MappingTableHeader,
} from '../../src/mappings/mapping-table';
import { clearAllDrafts, closeCrosswalkerLeaves, closeImportWizard } from './helpers/wizard-modal';
import { requireFrontmatterIndexed } from './helpers/vault-readiness';

const OUT = path.resolve(process.env.CW_PHONE_OUT ?? 'test-screenshots/phone-width');
const FIXTURE_ROOT = 'PhoneWidthTest';
const MAPPING_TABLE_PATH = `${FIXTURE_ROOT}/Mappings/synth-review.mapping-table.tsv`;
const EVIDENCE_NOTE_PATH = `${FIXTURE_ROOT}/Evidence/Synthetic Access Policy.md`;
const QUERIES_ROOT = '_crosswalker/queries';
const QUERY_SLUGS = ['synth-controls-by-family', 'synth-mapping-coverage-matrix'];
const EXECUTIONS_DIR = '_crosswalker/executions';
const MAPPINGS_DIR = '_crosswalker/mappings/synth-csf-to-synth-iso';

type Mode = 'desktop' | 'phone';
type Theme = 'light' | 'dark';

interface RectBox {
	left: number;
	top: number;
	right: number;
	bottom: number;
	width: number;
	height: number;
}

interface TouchTargetSummary {
	label: string;
	tag: string;
	cls: string;
	width: number;
	height: number;
}

interface ScreenObservation {
	mode: Mode;
	theme: Theme;
	screen: string;
	screenshot: string;
	viewport: {
		innerWidth: number;
		innerHeight: number;
		isMobile: boolean;
		isPhone: boolean;
		hoverNone: boolean;
		pointerCoarse: boolean;
	};
	rootSelector: string;
	rootFound: boolean;
	rootBox: RectBox | null;
	overflowing: Array<{ selector: string; scrollWidth: number; clientWidth: number }>;
	outsideViewport: Array<{ selector: string; left: number; right: number }>;
	smallTargets: TouchTargetSummary[];
	details: Record<string, unknown>;
}

const SYNTH_WIZARD_CSV = [
	'Control ID,Family,Title,Description,Owner,Review Cycle',
	'SYN-AC-1,Access Control,Account Policy,Define account management rules across systems.,Platform Team,Annual',
	'SYN-AC-2,Access Control,Account Provisioning,Approve and track user access requests.,Identity Ops,Quarterly',
	'SYN-AU-1,Audit,Audit Policy,Maintain audit logging standards and retention.,Security Ops,Annual',
	'SYN-AU-2,Audit,Event Logging,Capture authentication and privilege changes.,Platform Team,Monthly',
	'SYN-CM-1,Configuration,Baseline Standard,Maintain hardened configuration baselines.,Infrastructure,Annual',
].join('\n');

const SYNTH_SSSOM_TSV = `# subject_source: "synth-csf"
# object_source: "synth-iso"
# mapping_set_id: "https://crosswalker.dev/fixtures/phone-width-audit"
# mapping_provider: "Crosswalker Phone Width Fixture"
subject_id\tsubject_label\tpredicate_id\tobject_id\tobject_label\tmapping_justification\tconfidence
synth-csf:GV.OC-01\tOrganizational Context\tskos:closeMatch\tsynth-iso:A.5.1\tInformation security policies\tsemapv:ManualMappingCuration\t0.88
synth-csf:ID.AM-01\tAsset Management\tskos:exactMatch\tsynth-iso:A.5.9\tInventory of assets\tsemapv:ManualMappingCuration\t0.96
synth-csf:PR.AC-01\tIdentity Management\tskos:exactMatch\tsynth-iso:A.5.16\tIdentity management\tsemapv:ManualMappingCuration\t0.94
synth-csf:DE.CM-01\tContinuous Monitoring\tskos:relatedMatch\tsynth-iso:A.8.16\tMonitoring activities\tsemapv:LexicalMatching\t0.75
`;

function buildSyntheticMappingTable(): string {
	const header: MappingTableHeader = {
		crosswalker_format: MAPPING_TABLE_FORMAT,
		mapping_set_id: 'https://crosswalker.dev/fixtures/phone-width-review',
		mapping_provider: 'Synthetic Mapping Review Fixture',
		mapping_date: '2026-12-01',
		subject_source: 'synth-csf',
		object_source: 'synth-iso',
		import_set: 'iset-phn301',
		source_framework: 'synth-csf',
		target_framework: 'synth-iso',
		crosswalker_provenance: {
			import_set: {
				id: 'iset-phn301',
				scheme: 'endpoint-v1',
				mapping_form: 'table',
				destination: `${FIXTURE_ROOT}/Mappings`,
			},
		},
	};
	const rows = assignMappingRowIds([
		{
			subject_id: 'synth-csf:GV.OC-01',
			subject_label: 'Organizational Context',
			predicate_id: 'strm:intersecting',
			sssom_predicate: 'skos:closeMatch',
			object_id: 'synth-iso:A.5.1',
			object_label: 'Policies for information security',
			mapping_justification: 'semapv:ManualMappingCuration',
			confidence: '0.88',
			review_status: 'in_review',
			reviewer: 'A. Rivera',
			notes: { review_notes: 'Verify scope alignment across regional teams.' },
		},
		{
			subject_id: 'synth-csf:ID.AM-01',
			subject_label: 'Asset Inventory',
			predicate_id: 'strm:equal',
			sssom_predicate: 'skos:exactMatch',
			object_id: 'synth-iso:A.5.9',
			object_label: 'Inventory of information and assets',
			mapping_justification: 'semapv:ManualMappingCuration',
			confidence: '0.96',
			review_status: 'approved',
			reviewer: 'B. Patel',
			notes: { review_notes: 'Direct match confirmed.' },
		},
		{
			subject_id: 'synth-csf:PR.AC-01',
			subject_label: 'Identity Management',
			predicate_id: 'strm:equal',
			sssom_predicate: 'skos:exactMatch',
			object_id: 'synth-iso:A.5.16',
			object_label: 'Identity management',
			mapping_justification: 'semapv:ManualMappingCuration',
			confidence: '0.94',
			review_status: 'proposed',
			reviewer: '',
		},
		{
			subject_id: 'synth-csf:DE.CM-01',
			subject_label: 'Network Monitoring',
			predicate_id: 'strm:intersecting',
			sssom_predicate: 'skos:relatedMatch',
			object_id: 'synth-iso:A.8.16',
			object_label: 'Monitoring activities',
			mapping_justification: 'semapv:LexicalMatching',
			confidence: '0.75',
			review_status: '',
			reviewer: '',
		},
	], header.mapping_set_id);
	return serializeMappingTable(header, rows);
}

function buildSavedQueryIndexMarkdown(args: {
	queryId: string;
	slug: string;
	recipe: string;
	shape: string;
	paramsYaml: string;
}): string {
	return [
		'---',
		'crosswalker_query:',
		`  query_id: "${args.queryId}"`,
		`  slug: "${args.slug}"`,
		`  recipe: "${args.recipe}"`,
		`  shape: "${args.shape}"`,
		'  params:',
		args.paramsYaml,
		`  view_file: "_crosswalker/queries/${args.slug}/view.base"`,
		'  generated_at: "2026-12-01T12:00:00.000Z"',
		'  schema_version: 2',
		'---',
		'',
		`# ${args.slug}`,
		'',
		`![[_crosswalker/queries/${args.slug}/view.base]]`,
		'',
	].join('\n');
}

const metrics: {
	createdUtc: string;
	emulationNotes: Record<string, unknown>;
	observations: ScreenObservation[];
} = {
	createdUtc: new Date().toISOString(),
	emulationNotes: {},
	observations: [],
};

function flushMetrics(): void {
	mkdirSync(OUT, { recursive: true });
	writeFileSync(path.join(OUT, 'metrics.json'), JSON.stringify(metrics, null, 2) + '\n', 'utf8');
}

async function dismissNotices(): Promise<void> {
	await browser.executeObsidian(() => {
		document.querySelectorAll('.notice-container .notice').forEach((n) => (n as HTMLElement).remove());
	});
}

async function closeAllOverlays(): Promise<void> {
	await closeImportWizard();
	await browser.executeObsidian(async ({ app }) => {
		const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
		document.querySelectorAll('.modal-close-button, .modal-header-button').forEach((btn) => {
			(btn as HTMLElement).click();
		});
		// @ts-expect-error -- internal setting API
		app.setting?.close?.();
		await sleep(150);
	});
	await closeCrosswalkerLeaves();
	await browser.executeObsidian(({ app }) => {
		for (const leaf of app.workspace.getLeavesOfType('crosswalker-mapping-review')) {
			leaf.detach();
		}
	});
	await dismissNotices();
}

async function setTheme(theme: Theme): Promise<void> {
	await browser.executeObsidian((_obs, requested) => {
		document.body.classList.toggle('theme-dark', requested === 'dark');
		document.body.classList.toggle('theme-light', requested === 'light');
	}, theme);
	await browser.pause(150);
}

async function configureDesktopViewport(): Promise<Record<string, unknown>> {
	const info = await browser.execute(async () => {
		const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
		const electron = (window as unknown as {
			electron?: {
				remote?: {
					getCurrentWindow?: () => {
						setMinimumSize?: (w: number, h: number) => void;
						setContentSize?: (w: number, h: number) => void;
						setSize?: (w: number, h: number) => void;
						unmaximize?: () => void;
						webContents?: {
							disableDeviceEmulation?: () => void;
						};
					};
				};
			};
		}).electron;
		const win = electron?.remote?.getCurrentWindow?.();
		try { win?.webContents?.disableDeviceEmulation?.(); } catch { /* ignore */ }
		try { win?.unmaximize?.(); } catch { /* ignore */ }
		try { win?.setMinimumSize?.(320, 480); } catch { /* ignore */ }
		try { win?.setContentSize?.(1280, 800); } catch { try { win?.setSize?.(1280, 800); } catch { /* ignore */ } }
		await sleep(300);
		return {
			innerWidth: window.innerWidth,
			innerHeight: window.innerHeight,
			isMobile: document.body.classList.contains('is-mobile'),
			isPhone: document.body.classList.contains('is-phone'),
			hoverNone: window.matchMedia('(hover: none)').matches,
			pointerCoarse: window.matchMedia('(pointer: coarse)').matches,
		};
	});
	await browser.executeObsidian(({ app }) => {
		app.workspace.leftSplit?.collapse();
		app.workspace.rightSplit?.collapse();
	});
	await browser.pause(200);
	return info;
}

async function enablePhoneEmulation(): Promise<Record<string, unknown>> {
	// Resize Electron window first so Obsidian boots into phone mode (is-phone, <600px)
	// rather than tablet mode when app.emulateMobile(true) reloads the window.
	await browser.execute(async () => {
		const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
		const electron = (window as unknown as {
			electron?: {
				remote?: {
					getCurrentWindow?: () => {
						setMinimumSize?: (w: number, h: number) => void;
						setContentSize?: (w: number, h: number) => void;
						setSize?: (w: number, h: number) => void;
						unmaximize?: () => void;
					};
				};
			};
		}).electron;
		const win = electron?.remote?.getCurrentWindow?.();
		try { win?.unmaximize?.(); } catch { /* ignore */ }
		try { win?.setMinimumSize?.(320, 480); } catch { /* ignore */ }
		try { win?.setContentSize?.(390, 844); } catch { try { win?.setSize?.(390, 844); } catch { /* ignore */ } }
		await sleep(250);
	});

	let emulateMobileSupported = false;
	const alreadyMobile = await browser.execute(() => document.body.classList.contains('is-mobile'));
	if (!alreadyMobile) {
		await browser.execute(() => {
			(window as unknown as { _cwWaitingMobileReload?: boolean })._cwWaitingMobileReload = true;
		});
		emulateMobileSupported = await browser.executeObsidian(({ app }) => {
			const maybe = app as unknown as { emulateMobile?: (enabled: boolean) => void };
			if (typeof maybe.emulateMobile === 'function') {
				maybe.emulateMobile(true);
				return true;
			}
			return false;
		});
		if (emulateMobileSupported) {
			await browser.waitUntil(
				() => browser.execute(() =>
					!(('_cwWaitingMobileReload' in window))
					&& Boolean((window as unknown as { wdioObsidianService?: unknown }).wdioObsidianService)
					&& document.body?.classList.contains('is-mobile'),
				),
				{ timeout: 60_000, interval: 150, timeoutMsg: 'Obsidian did not finish reloading into mobile emulation' },
			);
			await browser.executeObsidian(async ({ app }) => {
				await new Promise<void>((resolve) => app.workspace.onLayoutReady(() => resolve()));
			});
			await browser.pause(800);
		}
	} else {
		emulateMobileSupported = true;
	}

	// Re-apply 390x844 and turn on Electron device emulation for touch/hover:none media queries.
	const afterState = await browser.execute(async () => {
		const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
		const electron = (window as unknown as {
			electron?: {
				remote?: {
					getCurrentWindow?: () => {
						setMinimumSize?: (w: number, h: number) => void;
						setContentSize?: (w: number, h: number) => void;
						setSize?: (w: number, h: number) => void;
						webContents?: {
							enableDeviceEmulation?: (params: Record<string, unknown>) => void;
						};
					};
				};
			};
		}).electron;
		const win = electron?.remote?.getCurrentWindow?.();
		try { win?.setMinimumSize?.(320, 480); } catch { /* ignore */ }
		try { win?.setContentSize?.(390, 844); } catch { try { win?.setSize?.(390, 844); } catch { /* ignore */ } }
		let deviceEmulationEnabled = false;
		let deviceEmulationError = '';
		try {
			win?.webContents?.enableDeviceEmulation?.({
				screenPosition: 'mobile',
				screenSize: { width: 390, height: 844 },
				viewPosition: { x: 0, y: 0 },
				deviceScaleFactor: 1,
				viewSize: { width: 390, height: 844 },
				scale: 1,
			});
			deviceEmulationEnabled = true;
		} catch (error) {
			deviceEmulationError = String(error);
		}
		await sleep(300);
		return {
			innerWidth: window.innerWidth,
			innerHeight: window.innerHeight,
			bodyClasses: Array.from(document.body.classList),
			isMobile: document.body.classList.contains('is-mobile'),
			isPhone: document.body.classList.contains('is-phone'),
			hoverNone: window.matchMedia('(hover: none)').matches,
			pointerCoarse: window.matchMedia('(pointer: coarse)').matches,
			deviceEmulationEnabled,
			deviceEmulationError,
		};
	});

	// Keep plugin wizard settings consistent after reload.
	await browser.executeObsidian(({ app }) => {
		// @ts-expect-error -- internal plugin API
		const plugin = app.plugins.plugins.crosswalker;
		if (plugin?.settings) {
			plugin.settings.enableShapeWorkbench = false;
			plugin.settings.enableConfigSuggestions = false;
			plugin.settings.enableDraftSessions = false;
		}
	});
	await dismissNotices();

	return { emulateMobileSupported, ...afterState };
}

async function disablePhoneEmulation(): Promise<void> {
	try {
		await browser.execute(() => {
			const electron = (window as unknown as {
				electron?: {
					remote?: {
						getCurrentWindow?: () => {
							setContentSize?: (w: number, h: number) => void;
							webContents?: { disableDeviceEmulation?: () => void };
						};
					};
				};
			}).electron;
			const win = electron?.remote?.getCurrentWindow?.();
			try { win?.webContents?.disableDeviceEmulation?.(); } catch { /* ignore */ }
			try { win?.setContentSize?.(1280, 800); } catch { /* ignore */ }
		});
		const isMobile = await browser.execute(() => document.body.classList.contains('is-mobile'));
		if (isMobile) {
			await browser.execute(() => {
				(window as unknown as { _cwWaitingDesktopReload?: boolean })._cwWaitingDesktopReload = true;
			});
			await browser.executeObsidian(({ app }) => {
				const maybe = app as unknown as { emulateMobile?: (enabled: boolean) => void };
				maybe.emulateMobile?.(false);
			});
			await browser.waitUntil(
				() => browser.execute(() =>
					!(('_cwWaitingDesktopReload' in window))
					&& Boolean((window as unknown as { wdioObsidianService?: unknown }).wdioObsidianService),
				),
				{ timeout: 60_000, interval: 150 },
			);
		}
	} catch {
		// Cleanup best effort.
	}
}

async function captureAndMeasure(args: {
	mode: Mode;
	theme: Theme;
	screen: string;
	rootSelector: string;
	extraDetails?: () => Promise<Record<string, unknown>>;
}): Promise<ScreenObservation> {
	await setTheme(args.theme);
	await dismissNotices();
	await browser.pause(150);

	const fileName = `${args.mode}-${args.theme}-${args.screen}.png`;
	const target = path.join(OUT, fileName);
	await browser.saveScreenshot(target);
	expect(existsSync(target)).toBe(true);

	const measured = await browser.execute((rootSelector: string) => {
		const box = (el: Element): RectBox => {
			const r = el.getBoundingClientRect();
			return {
				left: Math.round(r.left * 10) / 10,
				top: Math.round(r.top * 10) / 10,
				right: Math.round(r.right * 10) / 10,
				bottom: Math.round(r.bottom * 10) / 10,
				width: Math.round(r.width * 10) / 10,
				height: Math.round(r.height * 10) / 10,
			};
		};
		const describe = (el: Element): string => {
			const cls = Array.from(el.classList).slice(0, 2).join('.');
			return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ''}`;
		};
		const root = document.querySelector<HTMLElement>(rootSelector);
		const viewport = {
			innerWidth: window.innerWidth,
			innerHeight: window.innerHeight,
			isMobile: document.body.classList.contains('is-mobile'),
			isPhone: document.body.classList.contains('is-phone'),
			hoverNone: window.matchMedia('(hover: none)').matches,
			pointerCoarse: window.matchMedia('(pointer: coarse)').matches,
		};
		if (!root) {
			return {
				viewport,
				rootFound: false,
				rootBox: null,
				overflowing: [],
				outsideViewport: [],
				smallTargets: [],
			};
		}
		const rootBox = box(root);
		const overflowing: Array<{ selector: string; scrollWidth: number; clientWidth: number }> = [];
		const outsideViewport: Array<{ selector: string; left: number; right: number }> = [];
		for (const el of [root, ...Array.from(root.querySelectorAll<HTMLElement>('*'))]) {
			const style = getComputedStyle(el);
			if (style.display === 'none' || style.visibility === 'hidden') continue;
			if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2) {
				overflowing.push({ selector: describe(el), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth });
			}
			const r = el.getBoundingClientRect();
			if ((r.width > 0 || r.height > 0) && (r.right > window.innerWidth + 2 || r.left < -2)) {
				outsideViewport.push({ selector: describe(el), left: Math.round(r.left), right: Math.round(r.right) });
			}
		}
		const interactive = Array.from(root.querySelectorAll<HTMLElement>(
			'button, a[href], input:not([type="hidden"]), select, summary, [role="button"]',
		));
		const smallTargets: TouchTargetSummary[] = [];
		for (const el of interactive) {
			const style = getComputedStyle(el);
			if (style.display === 'none' || style.visibility === 'hidden') continue;
			const closedDetails = el.closest('details:not([open])');
			if (closedDetails && !el.closest('summary')) continue;
			const r = el.getBoundingClientRect();
			if (r.width === 0 || r.height === 0) continue;
			if (r.width < 44 || r.height < 44) {
				smallTargets.push({
					label: (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || '').trim().slice(0, 48),
					tag: el.tagName.toLowerCase(),
					cls: Array.from(el.classList).slice(0, 2).join('.'),
					width: Math.round(r.width),
					height: Math.round(r.height),
				});
			}
		}
		return {
			viewport,
			rootFound: true,
			rootBox,
			overflowing: overflowing.slice(0, 20),
			outsideViewport: outsideViewport.slice(0, 20),
			smallTargets: smallTargets.slice(0, 40),
		};
	}, args.rootSelector);

	const details = args.extraDetails ? await args.extraDetails() : {};
	const observation: ScreenObservation = {
		mode: args.mode,
		theme: args.theme,
		screen: args.screen,
		screenshot: fileName,
		rootSelector: args.rootSelector,
		...measured,
		details,
	};
	metrics.observations.push(observation);
	flushMetrics();
	return observation;
}

describe('Visual — phone-width (390x844 emulated mobile) and desktop (1280x800) audit (#301)', function () {
	this.timeout(480_000);

	let sandboxVaultPath = '';
	let recordedExecutionId: ExecutionId | null = null;
	let intactZipBytes: Uint8Array | null = null;

	before(async () => {
		mkdirSync(OUT, { recursive: true });
		sandboxVaultPath = await obsidianPage.getVaultPath();
		await closeAllOverlays();

		// 1. Seed synthetic framework controls, evidence note, saved queries,
		//    mapping table, and real execution receipt + package ZIP.
		const seeded = await browser.executeObsidian(async ({ app }, payload) => {
			// @ts-expect-error -- internal plugin API
			const plugin = app.plugins.plugins.crosswalker;
			plugin.settings.enableShapeWorkbench = false;
			plugin.settings.enableConfigSuggestions = false;
			plugin.settings.enableDraftSessions = false;

			const ensureFolder = async (folderPath: string) => {
				const parts = folderPath.split('/').filter(Boolean);
				let current = '';
				for (const part of parts) {
					current = current ? `${current}/${part}` : part;
					if (!app.vault.getAbstractFileByPath(current)) {
						await app.vault.createFolder(current);
					}
				}
			};

			// Clean previous fixture folders if any.
			for (const p of [payload.root, payload.mappingsDir, payload.executionsDir, ...payload.queryDirs]) {
				const existing = app.vault.getAbstractFileByPath(p);
				if (existing) {
					// @ts-expect-error -- internal trash API
					await app.vault.trash(existing, false);
				} else if (await app.vault.adapter.exists(p)) {
					await app.vault.adapter.rmdir(p, true);
				}
			}

			// Synthetic framework import so Workspace and EvidenceLinkModal have real controls.
			const rows = [
				{ id: 'SYN-AC-1', family: 'Access Control', title: 'Account Policy' },
				{ id: 'SYN-AC-2', family: 'Access Control', title: 'Account Provisioning' },
				{ id: 'SYN-AU-1', family: 'Audit', title: 'Audit Policy' },
				{ id: 'SYN-AU-2', family: 'Audit', title: 'Event Logging' },
			];
			const output = { basePath: `${payload.root}/Controls`, overwriteMode: 'replace', createFolders: true };
			const source = { type: 'csv' };
			const imported = await plugin.runImport(
				{ columns: Object.keys(rows[0]), rows, rowCount: rows.length, source, headerRow: 0 },
				{
					name: 'synth-controls',
					version: '1.0',
					source,
					transforms: {},
					output,
					mapping: {
						hierarchy: [{ column: 'family', level: 1 }],
						frontmatter: Object.keys(rows[0]).map((column) => ({ column, key: column })),
						filename: { template: '{id}', sanitize: true },
						body: [],
						links: [],
					},
				},
				{ ...output, sourceFileName: 'synth-controls.csv', configId: 'synth-controls' },
			);

			// Synthetic evidence note.
			await ensureFolder(`${payload.root}/Evidence`);
			await app.vault.create(payload.evidencePath, '# Synthetic Access Policy\n\nApproved synthetic evidence fixture.\n');

			// Synthetic mapping table for Mapping Review view.
			await ensureFolder(`${payload.root}/Mappings`);
			await app.vault.create(payload.mappingTablePath, payload.mappingTableTsv);

			// Synthetic saved queries for Saved Query Browser.
			for (const q of payload.queries) {
				await ensureFolder(`${payload.queriesRoot}/${q.slug}`);
				await app.vault.create(`${payload.queriesRoot}/${q.slug}/index.md`, q.indexMd);
				await app.vault.create(`${payload.queriesRoot}/${q.slug}/view.base`, 'views:\n  - type: table\n    name: Table\n');
			}

			// Synthetic SSSOM import to produce a real schema-valid Execution Record under _crosswalker/executions/.
			const recording = plugin.createVaultExecutionRecording();
			const sssomRes = await plugin.runSssomImportForE2E(payload.sssomTsv, {
				importSet: 'new',
				overwriteMode: 'skip',
				executionRecording: {
					...recording,
					sourceLabel: 'synth-csf-to-iso.sssom.tsv',
					sourceBytes: new TextEncoder().encode(payload.sssomTsv),
					sourceFormat: 'sssom-tsv',
				},
			});

			return {
				importOk: imported.success,
				executionId: sssomRes.executionRecord?.execution_id ?? null,
				firstMappingNote: sssomRes.generation?.created?.[0] ?? null,
			};
		}, {
			root: FIXTURE_ROOT,
			mappingsDir: MAPPINGS_DIR,
			executionsDir: EXECUTIONS_DIR,
			evidencePath: EVIDENCE_NOTE_PATH,
			mappingTablePath: MAPPING_TABLE_PATH,
			mappingTableTsv: buildSyntheticMappingTable(),
			queriesRoot: QUERIES_ROOT,
			queryDirs: QUERY_SLUGS.map((s) => `${QUERIES_ROOT}/${s}`),
			queries: [
				{
					slug: QUERY_SLUGS[0],
					indexMd: buildSavedQueryIndexMarkdown({
						queryId: 'q-2026-12-01-a1b2c3d4',
						slug: QUERY_SLUGS[0],
						recipe: 'controls-by-family',
						shape: 'list',
						paramsYaml: '    family: "Access Control"',
					}),
				},
				{
					slug: QUERY_SLUGS[1],
					indexMd: buildSavedQueryIndexMarkdown({
						queryId: 'q-2026-12-01-e5f60718',
						slug: QUERY_SLUGS[1],
						recipe: 'mapping-coverage-matrix',
						shape: 'pivot',
						paramsYaml: '    confidence_threshold: 0.7',
					}),
				},
			],
			sssomTsv: SYNTH_SSSOM_TSV,
		});

		expect(seeded.importOk).toBe(true);
		expect(seeded.executionId).toMatch(/^exec-/);
		recordedExecutionId = seeded.executionId as ExecutionId;

		// Wait for metadata cache to index controls and saved queries.
		await requireFrontmatterIndexed({
			pathPrefixes: `${FIXTURE_ROOT}/Controls`,
			expectedCount: 4,
			requireKeys: ['_crosswalker', 'id'],
		});
		await requireFrontmatterIndexed({
			pathPrefixes: QUERIES_ROOT,
			expectedCount: 2,
			requireKeys: ['crosswalker_query'],
		});

		// Build a real intact package ZIP in memory for Package Inspector.
		const receiptRelPath = `${EXECUTIONS_DIR}/${recordedExecutionId}.json`;
		const noteRelPath = seeded.firstMappingNote as string;
		const filesMap = new Map<string, Uint8Array>([
			[noteRelPath, new Uint8Array(readFileSync(path.join(sandboxVaultPath, noteRelPath)))],
			[receiptRelPath, new Uint8Array(readFileSync(path.join(sandboxVaultPath, receiptRelPath)))],
		]);
		const manifest = await buildPackageManifest({
			package_id: 'crosswalker-phone-width-fixture',
			package_version: '1.0.0',
			package_kind: 'audit-snapshot',
			title: 'Synthetic Phone Width Audit Snapshot',
			artifacts: [
				{
					path: noteRelPath,
					role: 'crosswalk-edge',
					media_type: 'text/markdown',
					execution_id: recordedExecutionId,
				},
				{
					path: receiptRelPath,
					role: 'execution-record',
					media_type: 'application/json',
					identity: recordedExecutionId,
				},
			],
			reader: createMemoryByteReader(filesMap),
			executions: [recordedExecutionId],
		});
		intactZipBytes = createPackageZip({ manifest, files: filesMap });
	});

	after(async () => {
		await closeAllOverlays();
		await disablePhoneEmulation();
		await setTheme('light');
		flushMetrics();
	});

	async function runScreenSweep(mode: Mode): Promise<void> {
		const themes: Theme[] = ['light', 'dark'];

		// 1. Import wizard: Step 1 (file choice), Step 2 (column table), Step 3 (review)
		await closeAllOverlays();
		await clearAllDrafts();
		await browser.executeObsidianCommand('crosswalker:import-structured-data');
		await browser.$('.crosswalker-wizard-modal').waitForDisplayed({ timeout: 15_000 });
		for (const theme of themes) {
			await captureAndMeasure({
				mode,
				theme,
				screen: '01-wizard-step1-file',
				rootSelector: '.crosswalker-wizard-modal',
			});
		}

		// Feed synthetic CSV and advance to Step 2 (column table).
		const step2Ready = await browser.executeObsidian(async (_obs, csv) => {
			const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
			const modal = document.querySelector('.crosswalker-wizard-modal');
			const input = modal?.querySelector<HTMLInputElement>('input[type="file"]');
			if (!modal || !input) return false;
			const data = new DataTransfer();
			data.items.add(new File([csv], 'synth-controls-wide.csv', { type: 'text/csv' }));
			input.files = data.files;
			input.dispatchEvent(new Event('change', { bubbles: true }));
			for (let i = 0; i < 60 && !modal.querySelector('.crosswalker-column-table'); i++) {
				const btn = modal.querySelector<HTMLButtonElement>('.crosswalker-step-continue');
				if (btn && !btn.disabled) btn.click();
				await sleep(200);
			}
			return Boolean(modal.querySelector('.crosswalker-column-table'));
		}, SYNTH_WIZARD_CSV);
		expect(step2Ready).toBe(true);
		for (const theme of themes) {
			await captureAndMeasure({
				mode,
				theme,
				screen: '02-wizard-step2-columns',
				rootSelector: '.crosswalker-wizard-modal',
				extraDetails: async () => browser.execute(() => {
					const table = document.querySelector<HTMLElement>('.crosswalker-column-table');
					const content = document.querySelector<HTMLElement>('.crosswalker-wizard-content');
					return {
						tableScrollWidth: table?.scrollWidth ?? 0,
						tableClientWidth: table?.clientWidth ?? 0,
						contentScrollWidth: content?.scrollWidth ?? 0,
						contentClientWidth: content?.clientWidth ?? 0,
						colCount: table?.querySelectorAll('thead th').length ?? 0,
					};
				}),
			});
		}

		// Also scroll the column table into view so the wide table itself is visible.
		await browser.execute(() => {
			document.querySelector('.crosswalker-column-table')?.scrollIntoView({ block: 'start' });
		});
		await browser.pause(150);
		for (const theme of themes) {
			await captureAndMeasure({
				mode,
				theme,
				screen: '02b-wizard-step2-table',
				rootSelector: '.crosswalker-wizard-modal',
				extraDetails: async () => browser.execute(() => {
					const table = document.querySelector<HTMLElement>('.crosswalker-column-table');
					const content = document.querySelector<HTMLElement>('.crosswalker-wizard-content');
					return {
						tableWidth: table ? Math.round(table.getBoundingClientRect().width) : 0,
						contentClientWidth: content?.clientWidth ?? 0,
						contentScrollWidth: content?.scrollWidth ?? 0,
						horizontalOverflow: Boolean(content && content.scrollWidth > content.clientWidth + 2),
					};
				}),
			});
		}

		// Advance to Step 3 (Preview / review).
		const step3Ready = await browser.executeObsidian(async () => {
			const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
			const modal = document.querySelector('.crosswalker-wizard-modal');
			const btn = modal?.querySelector<HTMLButtonElement>('.crosswalker-step-continue');
			btn?.click();
			for (let i = 0; i < 40; i++) {
				if (modal?.querySelector('.crosswalker-preview-stats, .crosswalker-vault-tree')) return true;
				await sleep(200);
			}
			return false;
		});
		expect(step3Ready).toBe(true);
		for (const theme of themes) {
			const obs = await captureAndMeasure({
				mode,
				theme,
				screen: '03-wizard-step3-review',
				rootSelector: '.crosswalker-wizard-modal',
			});
			if (mode === 'phone') {
				expect(obs.overflowing.some((item) => item.selector.includes('crosswalker-nav-row'))).toBe(false);
			}
		}
		await closeAllOverlays();
		await clearAllDrafts();

		// 2. Run history modal
		await browser.executeObsidianCommand('crosswalker:browse-run-history');
		await browser.waitUntil(
			() => browser.execute(() =>
				Boolean(document.querySelector('.crosswalker-audit-modal .crosswalker-audit-row.is-selected'))
				&& (document.querySelector('.crosswalker-audit-modal .crosswalker-audit-detail')?.textContent ?? '').includes('Execution summary'),
			),
			{ timeout: 15_000, interval: 150, timeoutMsg: 'Run history modal did not render selected receipt' },
		);
		for (const theme of themes) {
			const obs = await captureAndMeasure({
				mode,
				theme,
				screen: '04-run-history',
				rootSelector: '.crosswalker-audit-modal',
				extraDetails: async () => browser.execute(() => {
					const split = document.querySelector<HTMLElement>('.crosswalker-audit-split');
					const list = document.querySelector<HTMLElement>('.crosswalker-audit-list');
					const detail = document.querySelector<HTMLElement>('.crosswalker-audit-detail');
					const kvRow = document.querySelector<HTMLElement>('.crosswalker-audit-kv-row');
					return {
						splitGridCols: split ? getComputedStyle(split).gridTemplateColumns : '',
						listWidth: list ? Math.round(list.getBoundingClientRect().width) : 0,
						detailWidth: detail ? Math.round(detail.getBoundingClientRect().width) : 0,
						detailLeft: detail ? Math.round(detail.getBoundingClientRect().left) : 0,
						listLeft: list ? Math.round(list.getBoundingClientRect().left) : 0,
						stacked: list && detail ? detail.getBoundingClientRect().top >= list.getBoundingClientRect().bottom - 2 : false,
						kvGridCols: kvRow ? getComputedStyle(kvRow).gridTemplateColumns : '',
					};
				}),
			});
			if (mode === 'phone') {
				expect(obs.details.stacked).toBe(true);
				expect(Number(obs.details.detailWidth)).toBeGreaterThanOrEqual(280);
				expect(obs.outsideViewport).toEqual([]);
			} else {
				expect(obs.details.stacked).toBe(false);
				expect(Number(obs.details.detailWidth)).toBeGreaterThanOrEqual(500);
			}
		}
		await closeAllOverlays();

		// 3. Package inspector modal (verify intact synthetic ZIP)
		await browser.executeObsidianCommand('crosswalker:inspect-verify-package');
		const inspectorReady = await browser.executeObsidian(async (_obs, payload) => {
			const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
			let fileInput: HTMLInputElement | null = null;
			for (let i = 0; i < 60; i++) {
				fileInput = document.querySelector('.crosswalker-audit-modal .crosswalker-audit-dropzone input[type="file"]');
				if (fileInput) break;
				await sleep(100);
			}
			if (!fileInput) return false;
			const dt = new DataTransfer();
			dt.items.add(new File([new Uint8Array(payload.bytes)], 'synth-audit-1.0.0.zip', { type: 'application/zip' }));
			fileInput.files = dt.files;
			fileInput.dispatchEvent(new Event('change', { bubbles: true }));
			for (let i = 0; i < 60; i++) {
				if (document.querySelector('.crosswalker-audit-modal .crosswalker-audit-axes')) return true;
				await sleep(100);
			}
			return false;
		}, { bytes: Array.from(intactZipBytes!) });
		expect(inspectorReady).toBe(true);
		// Scroll verdicts heading into view for clarity.
		await browser.execute(() => {
			const heading = Array.from(document.querySelectorAll('.crosswalker-audit-modal .setting-item-heading .setting-item-name'))
				.find((el) => el.textContent?.trim() === 'Verification verdicts');
			heading?.scrollIntoView({ block: 'start' });
		});
		await browser.pause(150);
		for (const theme of themes) {
			const obs = await captureAndMeasure({
				mode,
				theme,
				screen: '05-package-inspector',
				rootSelector: '.crosswalker-audit-modal',
				extraDetails: async () => browser.execute(() => {
					const axes = document.querySelector<HTMLElement>('.crosswalker-audit-axes');
					const axisBoxes = Array.from(document.querySelectorAll<HTMLElement>('.crosswalker-audit-axis')).map((el) => ({
						text: el.textContent?.trim() ?? '',
						width: Math.round(el.getBoundingClientRect().width),
						scrollWidth: el.scrollWidth,
						clientWidth: el.clientWidth,
					}));
					const kvRow = document.querySelector<HTMLElement>('.crosswalker-audit-kv-row');
					return {
						axesGridCols: axes ? getComputedStyle(axes).gridTemplateColumns : '',
						axisBoxes,
						kvGridCols: kvRow ? getComputedStyle(kvRow).gridTemplateColumns : '',
					};
				}),
			});
			const axisBoxes = obs.details.axisBoxes as Array<{ scrollWidth: number; clientWidth: number }>;
			expect(axisBoxes).toHaveLength(3);
			for (const box of axisBoxes) {
				expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth + 2);
			}
			if (mode === 'desktop') {
				expect(String(obs.details.axesGridCols).trim().split(/\s+/)).toHaveLength(3);
			}
		}
		await closeAllOverlays();

		// 4. Mapping review view (grid + open details drawer)
		await browser.executeObsidian(async ({ app }, tablePath) => {
			// @ts-expect-error -- internal plugin API
			const plugin = app.plugins.plugins.crosswalker;
			await plugin.openMappingReview(tablePath);
		}, MAPPING_TABLE_PATH);
		await browser.waitUntil(
			() => browser.execute(() =>
				document.querySelectorAll('.crosswalker-mapping-review .crosswalker-mr-row').length >= 4,
			),
			{ timeout: 15_000, interval: 150, timeoutMsg: 'Mapping review rows did not render' },
		);
		for (const theme of themes) {
			await captureAndMeasure({
				mode,
				theme,
				screen: '06-mapping-review',
				rootSelector: '.crosswalker-mapping-review',
				extraDetails: async () => browser.execute(() => {
					const scroller = document.querySelector<HTMLElement>('.crosswalker-mr-scroller');
					const inner = document.querySelector<HTMLElement>('.crosswalker-mr-inner');
					return {
						scrollerClientWidth: scroller?.clientWidth ?? 0,
						scrollerScrollWidth: scroller?.scrollWidth ?? 0,
						innerMinWidth: inner ? getComputedStyle(inner).minWidth : '',
						horizontalScrollNeeded: Boolean(scroller && scroller.scrollWidth > scroller.clientWidth + 2),
					};
				}),
			});
		}
		// Open the details drawer via dblclick on row 0 to inspect drawer geometry at phone width.
		await browser.execute((currentMode: Mode) => {
			const row = document.querySelector<HTMLElement>('.crosswalker-mapping-review .crosswalker-mr-row');
			row?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
			if (currentMode === 'phone') {
				document.querySelector<HTMLElement>('.crosswalker-mr-drawer')?.scrollIntoView({ block: 'nearest' });
			}
		}, mode);
		await browser.pause(200);
		for (const theme of themes) {
			const obs = await captureAndMeasure({
				mode,
				theme,
				screen: '07-mapping-review-drawer',
				rootSelector: '.crosswalker-mapping-review',
				extraDetails: async () => browser.execute(() => {
					const body = document.querySelector<HTMLElement>('.crosswalker-mr-body');
					const frame = document.querySelector<HTMLElement>('.crosswalker-mr-frame');
					const drawer = document.querySelector<HTMLElement>('.crosswalker-mr-drawer');
					return {
						bodyFlexDirection: body ? getComputedStyle(body).flexDirection : '',
						frameWidth: frame ? Math.round(frame.getBoundingClientRect().width) : 0,
						drawerOpen: Boolean(drawer?.classList.contains('is-open')),
						drawerWidth: drawer ? Math.round(drawer.getBoundingClientRect().width) : 0,
						drawerHeight: drawer ? Math.round(drawer.getBoundingClientRect().height) : 0,
					};
				}),
			});
			expect(obs.details.drawerOpen).toBe(true);
			if (mode === 'phone') {
				expect(obs.details.bodyFlexDirection).toBe('column');
				expect(Number(obs.details.drawerWidth)).toBeGreaterThanOrEqual(300);
			} else {
				expect(obs.details.bodyFlexDirection).toBe('row');
				expect(Number(obs.details.drawerWidth)).toBe(340);
			}
		}
		await closeAllOverlays();

		// 5. Saved query browser modal
		await browser.executeObsidianCommand('crosswalker:browse-queries');
		await browser.waitUntil(
			() => browser.execute(() =>
				document.querySelectorAll('.crosswalker-browse-modal .crosswalker-browse-row').length >= 2,
			),
			{ timeout: 15_000, interval: 150, timeoutMsg: 'Saved query browser rows did not render' },
		);
		for (const theme of themes) {
			const obs = await captureAndMeasure({
				mode,
				theme,
				screen: '08-saved-query-browser',
				rootSelector: '.crosswalker-browse-modal',
				extraDetails: async () => browser.execute(() => {
					const actions = document.querySelector<HTMLElement>('.crosswalker-browse-row-actions');
					const btn = document.querySelector<HTMLElement>('.crosswalker-browse-row-icon-btn');
					return {
						actionsOpacity: actions ? getComputedStyle(actions).opacity : '',
						iconBtnWidth: btn ? Math.round(btn.getBoundingClientRect().width) : 0,
						iconBtnHeight: btn ? Math.round(btn.getBoundingClientRect().height) : 0,
					};
				}),
			});
			if (mode === 'phone') {
				expect(obs.details.actionsOpacity).toBe('1');
				expect(Number(obs.details.iconBtnWidth)).toBeGreaterThanOrEqual(44);
				expect(Number(obs.details.iconBtnHeight)).toBeGreaterThanOrEqual(44);
				expect(obs.overflowing).toEqual([]);
			} else {
				expect(obs.details.actionsOpacity).toBe('0');
			}
		}
		await closeAllOverlays();

		// 6. Workspace view
		await browser.executeObsidianCommand('crosswalker:open-crosswalker-workspace');
		await browser.waitUntil(
			() => browser.execute(() => Boolean(document.querySelector('.crosswalker-workspace-view'))),
			{ timeout: 15_000, interval: 150, timeoutMsg: 'Workspace view did not open' },
		);
		await browser.pause(400);
		for (const theme of themes) {
			const obs = await captureAndMeasure({
				mode,
				theme,
				screen: '09-workspace',
				rootSelector: '.crosswalker-workspace-view',
				extraDetails: async () => browser.execute(() => {
					const items = document.querySelectorAll('.crosswalker-workspace-ontology-item').length;
					const copyBtn = document.querySelector<HTMLElement>('.crosswalker-workspace-ontology-copy');
					return {
						installedItems: items,
						copyBtnOpacity: copyBtn ? getComputedStyle(copyBtn).opacity : '',
					};
				}),
			});
			if (mode === 'phone') {
				expect(obs.details.copyBtnOpacity).toBe('1');
			} else {
				expect(obs.details.copyBtnOpacity).toBe('0');
			}
		}
		await closeAllOverlays();

		// 7. Settings tab (overview hub + Output section)
		await browser.executeObsidian(async ({ app }) => {
			const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
			// @ts-expect-error -- internal setting API
			app.setting.open();
			await sleep(300);
			// @ts-expect-error -- internal setting API
			app.setting.openTabById('crosswalker');
			for (let i = 0; i < 60; i++) {
				const grid = document.querySelector<HTMLElement>('.crosswalker-settings-cardgrid');
				if (grid && grid.getBoundingClientRect().width > 0) break;
				// On mobile, clicking the Crosswalker nav item reveals the tab content pane if still on sidebar.
				const navItem = Array.from(document.querySelectorAll<HTMLElement>('.vertical-tab-nav-item'))
					.find((el) => el.textContent?.trim() === 'Crosswalker');
				if (i === 10 && navItem) navItem.click();
				await sleep(100);
			}
		});
		await browser.pause(250);
		for (const theme of themes) {
			await captureAndMeasure({
				mode,
				theme,
				screen: '10-settings-hub',
				rootSelector: '.crosswalker-settings',
			});
		}
		// Navigate into Output section page.
		await browser.execute(() => {
			const cards = Array.from(document.querySelectorAll<HTMLButtonElement>('.crosswalker-settings-card'));
			const outputCard = cards.find((c) => c.querySelector('.crosswalker-settings-card-title')?.textContent?.trim() === 'Output');
			outputCard?.click();
		});
		await browser.pause(350);
		for (const theme of themes) {
			await captureAndMeasure({
				mode,
				theme,
				screen: '11-settings-section',
				rootSelector: '.crosswalker-settings',
			});
		}
		await closeAllOverlays();

		// 8. Evidence window (Link evidence to a control modal)
		await browser.executeObsidianCommand('crosswalker:link-evidence-to-control');
		await browser.waitUntil(
			() => browser.execute(() => Boolean(document.querySelector('.modal-container .modal .setting-item'))),
			{ timeout: 15_000, interval: 150, timeoutMsg: 'Evidence link modal did not open' },
		);
		await browser.pause(350);
		for (const theme of themes) {
			await captureAndMeasure({
				mode,
				theme,
				screen: '12-evidence-window',
				rootSelector: '.modal-container .modal',
			});
		}
		await closeAllOverlays();
	}

	it('captures all main screens at desktop width (1280x800) in light and dark themes', async () => {
		metrics.emulationNotes.desktop = await configureDesktopViewport();
		flushMetrics();
		await runScreenSweep('desktop');
	});

	it('captures all main screens at emulated phone width (390x844, Obsidian mobile emulation) in light and dark themes', async () => {
		metrics.emulationNotes.phone = await enablePhoneEmulation();
		flushMetrics();
		await runScreenSweep('phone');
	});
});
