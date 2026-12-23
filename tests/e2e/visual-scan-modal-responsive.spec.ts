/// <reference types="mocha" />

/**
 * Responsive layout regression for the vault source scan results.
 *
 * Observed in desktop acceptance: at 640px the results table was wider than
 * the modal, so the Action column and part of the State column sat outside
 * the dialog in both themes. This spec asserts, at normal width and at
 * 640px in light and dark, that:
 *   - nothing in the dialog is wider than the dialog (no horizontal overflow,
 *     including overflow a scroll or hidden wrapper would mask),
 *   - every fixture row keeps all six cells, with no overlapping cells,
 *   - every row action and footer button sits fully inside the dialog and is
 *     the topmost element at its centre (usable, not clipped or covered),
 *   - file paths, match text and state chips stay fully readable.
 *
 * The harness rejects window resizing, so the narrow case applies a temporary
 * 640px inline width to the modal root, matching
 * visual-reification-surfaces.spec.ts.
 *
 * Screenshots: test-screenshots/scan-responsive-<theme>-<width>.png
 * Geometry: test-screenshots/scan-responsive-geometry.json
 */

import 'webdriverio';
import 'wdio-obsidian-service';
import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { RECIPE_REGISTRY } from '../../src/import/recipe-registry';
import { clearAllDrafts, closeCrosswalkerLeaves, closeImportWizard } from './helpers/wizard-modal';
import { waitForVaultIndexed } from './helpers/vault-readiness';

const OUT = path.resolve('test-screenshots');
const GEOMETRY_PATH = path.join(OUT, 'scan-responsive-geometry.json');
const FIXTURE_ROOT = 'Crosswalker Test Data/scan-responsive';
const CSF_PATH = `${FIXTURE_ROOT}/csf-shaped.csv`;
const CRI_PATH = `${FIXTURE_ROOT}/cri-shaped.xlsx`;
const SCAN = '.crosswalker-scan-modal';

type Theme = 'light' | 'dark';
type Width = 'normal' | '640px';

const nistEntry = RECIPE_REGISTRY.find((entry) => entry.id === 'nist-csf-2-flat');
const criEntry = RECIPE_REGISTRY.find((entry) => entry.id === 'cri-profile-v2-2-flat');
if (!nistEntry || !criEntry) throw new Error('Required scan fixture recipes are missing from RECIPE_REGISTRY.');

function csvCell(value: string): string {
	return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

// Fixture shapes mirror visual-reification-surfaces.spec.ts so both specs see
// the same two matched rows (NIST CSF CSV and CRI workbook).
const NIST_MAPPING_COLUMN = 'NIST CSF v2 Mapping';

function buildCsfCsv(): string {
	const columns = [...nistEntry.signatureColumns, 'Synthetic filler'];
	const idColumn = nistEntry.requiredColumns[0] ?? columns[0];
	const rows = Array.from({ length: 6 }, (_, index) => columns.map((column) => {
		if (column === idColumn) return `GV.OC-${String(index + 1).padStart(2, '0')}`;
		if (column === 'Synthetic filler') return `Filler ${index + 1}`;
		return `Synthetic ${column} ${index + 1}`;
	}));
	return [columns, ...rows].map((row) => row.map(csvCell).join(',')).join('\n') + '\n';
}

function criCell(column: string, index: number): string {
	const number = String(index + 1).padStart(2, '0');
	if (column === NIST_MAPPING_COLUMN) return index === 5 ? 'None' : `GV.OC-01 (Synthetic Note)\nGV.OC-${number}`;
	if (column === 'Profile Id') return `GV.OC-${number}.01`;
	if (column === 'Level') return 'DS';
	if (column === 'CRI Profile Function / Category / Subcategory') {
		return `Synthetic function / Synthetic category / Synthetic subcategory ${index + 1}`;
	}
	if (/^Tier-\d$/.test(column)) return index % 2 === 0 ? 'Yes' : 'No';
	return `Synthetic ${column} ${index + 1}`;
}

function buildCriWorkbookB64(): string {
	const columns = criEntry.signatureColumns.includes(NIST_MAPPING_COLUMN)
		? [...criEntry.signatureColumns]
		: [...criEntry.signatureColumns, NIST_MAPPING_COLUMN];
	const rows = Array.from({ length: 6 }, (_, index) => columns.map((column) => criCell(column, index)));
	const workbook = XLSX.utils.book_new();
	XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['Synthetic workbook introduction']]), 'Intro');
	XLSX.utils.book_append_sheet(
		workbook,
		XLSX.utils.aoa_to_sheet([['Synthetic banner row'], columns, ...rows]),
		'Structure',
	);
	return XLSX.write(workbook, { type: 'base64', bookType: 'xlsx' }) as string;
}

interface Box { left: number; top: number; right: number; bottom: number; width: number; height: number }
interface Observation {
	theme: Theme;
	width: Width;
	modal: Box;
	table: Box | null;
	columnWidths: number[];
	overflowing: Array<{ selector: string; scrollWidth: number; clientWidth: number }>;
	outside: Array<{ selector: string; right: number; left: number }>;
	fixtureRows: Array<{ path: string; cellCount: number; overlap: boolean; pathFullyShown: boolean }>;
	buttons: Array<{ label: string; box: Box; inside: boolean; topmost: boolean }>;
	stateChips: Array<{ text: string; fits: boolean; oneLine: boolean }>;
}

const geometry: { createdUtc: string; observations: Observation[]; screenshots: string[] } = {
	createdUtc: new Date().toISOString(),
	observations: [],
	screenshots: [],
};

function flushGeometry(): void {
	writeFileSync(GEOMETRY_PATH, JSON.stringify(geometry, null, 2) + '\n', 'utf8');
}

async function setTheme(theme: Theme): Promise<void> {
	await browser.executeObsidian((_obs, requested) => {
		document.body.classList.toggle('theme-dark', requested === 'dark');
		document.body.classList.toggle('theme-light', requested === 'light');
	}, theme);
	await browser.pause(150);
}

async function setWidth(width: Width): Promise<void> {
	await browser.executeObsidian((_obs, args) => {
		const root = document.querySelector<HTMLElement>(args.selector);
		if (!root) return;
		if (args.width === '640px') root.style.width = '640px';
		else root.style.removeProperty('width');
	}, { selector: SCAN, width });
	await browser.pause(150);
}

async function observe(theme: Theme, width: Width): Promise<Observation> {
	return browser.executeObsidian((_obs, args) => {
		const box = (element: Element): Box => {
			const r = element.getBoundingClientRect();
			return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
		};
		const describe = (element: Element): string => {
			const cls = Array.from(element.classList).slice(0, 2).join('.');
			return `${element.tagName.toLowerCase()}${cls ? `.${cls}` : ''}`;
		};
		const modal = document.querySelector<HTMLElement>(args.selector);
		if (!modal) throw new Error('scan modal is not open');
		const modalBox = box(modal);
		const table = modal.querySelector<HTMLTableElement>('.crosswalker-scan-table');

		// Any element (the modal itself included) whose content is wider than its box.
		// Catches overflow even when a wrapper scrolls or hides it.
		const overflowing: Observation['overflowing'] = [];
		for (const element of [modal, ...Array.from(modal.querySelectorAll<HTMLElement>('*'))]) {
			if (element.clientWidth === 0) continue;
			if (element.scrollWidth > element.clientWidth + 1) {
				overflowing.push({ selector: describe(element), scrollWidth: element.scrollWidth, clientWidth: element.clientWidth });
			}
		}
		// Any rendered element that extends past the dialog's edges.
		const outside: Observation['outside'] = [];
		for (const element of Array.from(modal.querySelectorAll<HTMLElement>('*'))) {
			const r = element.getBoundingClientRect();
			if (r.width === 0 && r.height === 0) continue;
			if (r.right > modalBox.right + 1 || r.left < modalBox.left - 1) {
				outside.push({ selector: describe(element), right: r.right, left: r.left });
			}
		}

		const intersects = (a: Box, b: Box) => a.left < b.right - 0.5 && a.right > b.left + 0.5
			&& a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
		const fixtureRows = Array.from(table?.querySelectorAll('tbody tr') ?? [])
			.map((row) => {
				const cells = Array.from(row.querySelectorAll('td')).map(box);
				let overlap = false;
				for (let i = 0; i < cells.length; i += 1) {
					for (let j = i + 1; j < cells.length; j += 1) if (intersects(cells[i], cells[j])) overlap = true;
				}
				const file = row.querySelector<HTMLElement>('.crosswalker-scan-file');
				const code = file?.querySelector('code');
				const bounds = file?.getBoundingClientRect();
				// Inline code has no clientWidth. Check each wrapped line against its cell.
				const lines = Array.from(code?.getClientRects() ?? []);
				return {
					path: code?.textContent?.trim() ?? '',
					cellCount: cells.length,
					overlap,
					pathFullyShown: Boolean(bounds && lines.length && lines.every((line) =>
						line.width > 0 && line.left >= bounds.left - 1 && line.right <= bounds.right + 1
						&& line.top >= bounds.top - 1 && line.bottom <= bounds.bottom + 1)),
				};
			})
			.filter((row) => args.fixturePaths.includes(row.path));

		const buttons = Array.from(modal.querySelectorAll<HTMLButtonElement>(
			'.crosswalker-scan-table tbody button, .crosswalker-scan-footer button',
		)).map((button) => {
			// This two-row fixture fits vertically. Scrolling could hide a clipped action.
			const b = box(button);
			const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
			return {
				label: button.textContent?.trim() ?? '',
				box: b,
				inside: b.left >= modalBox.left - 1 && b.right <= modalBox.right + 1,
				topmost: Boolean(hit && (hit === button || button.contains(hit))),
			};
		});
		const stateChips = Array.from(modal.querySelectorAll<HTMLElement>('.crosswalker-scan-state')).map((chip) => ({
			text: chip.textContent?.trim() ?? '',
			fits: chip.scrollWidth <= chip.clientWidth + 1,
			oneLine: chip.getBoundingClientRect().height < parseFloat(getComputedStyle(chip).fontSize) * 2.2,
		}));
		return {
			theme: args.theme,
			width: args.width,
			modal: modalBox,
			table: table ? box(table) : null,
			columnWidths: Array.from(table?.querySelectorAll('thead th') ?? []).map((th) => Math.round(th.getBoundingClientRect().width)),
			overflowing,
			outside,
			fixtureRows,
			buttons,
			stateChips,
		};
	}, { selector: SCAN, theme, width, fixturePaths: [CSF_PATH, CRI_PATH] }) as Promise<Observation>;
}

describe('Vault source scan responsive layout', function () {
	this.timeout(180_000);

	before(async () => {
		mkdirSync(OUT, { recursive: true });
		await closeImportWizard();
		await closeCrosswalkerLeaves();
		await clearAllDrafts();
		await browser.executeObsidian(async ({ app }, args) => {
			const existing = app.vault.getAbstractFileByPath(args.root);
			if (existing) await app.vault.delete(existing, true);
			await app.vault.createFolder(args.root);
			await app.vault.create(args.csfPath, args.csf);
			const binary = atob(args.workbookB64);
			const bytes = new Uint8Array(binary.length);
			for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
			await app.vault.createBinary(args.criPath, bytes.buffer);
		}, {
			root: FIXTURE_ROOT,
			csfPath: CSF_PATH,
			criPath: CRI_PATH,
			csf: buildCsfCsv(),
			workbookB64: buildCriWorkbookB64(),
		});
		await waitForVaultIndexed();
	});

	after(async () => {
		await browser.executeObsidian((_obs, selector) => {
			const root = document.querySelector<HTMLElement>(selector);
			root?.style.removeProperty('width');
			const close = root?.querySelector<HTMLButtonElement>('.crosswalker-scan-footer button:last-child');
			close?.click();
			document.body.classList.remove('theme-dark');
			document.body.classList.add('theme-light');
		}, SCAN);
		await browser.executeObsidian(async ({ app }, root) => {
			const existing = app.vault.getAbstractFileByPath(root);
			if (existing) await app.vault.delete(existing, true);
		}, FIXTURE_ROOT);
		flushGeometry();
	});

	it('keeps every column, path and action inside the dialog at normal and 640px widths in both themes', async () => {
		const ready = await browser.executeObsidian(async ({ app }, selector) => {
			(app as unknown as { commands: { executeCommandById(id: string): unknown } })
				.commands.executeCommandById('crosswalker:find-vault-sources');
			const started = Date.now();
			while (Date.now() - started < 20_000) {
				if (document.querySelector(`${selector} .crosswalker-scan-table`)) return true;
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
			return false;
		}, SCAN);
		expect(ready).toBe(true);

		const failures: string[] = [];
		for (const theme of ['light', 'dark'] as const) {
			for (const width of ['normal', '640px'] as const) {
				await setTheme(theme);
				await setWidth(width);
				const target = path.join(OUT, `scan-responsive-${theme}-${width}.png`);
				await browser.saveScreenshot(target);
				expect(existsSync(target)).toBe(true);
				geometry.screenshots.push(target);
				const observation = await observe(theme, width);
				geometry.observations.push(observation);
				flushGeometry();
				console.log(`[scan-responsive] ${JSON.stringify({
					theme, width,
					modalWidth: Math.round(observation.modal.width),
					tableWidth: observation.table ? Math.round(observation.table.width) : null,
					columnWidths: observation.columnWidths,
					overflowing: observation.overflowing,
					outside: observation.outside.slice(0, 8),
				})}`);

				const tag = `${theme}/${width}`;
				if (width === '640px' && Math.round(observation.modal.width) !== 640) {
					failures.push(`${tag}: narrow case did not apply (modal ${observation.modal.width}px)`);
				}
				if (observation.overflowing.length > 0) failures.push(`${tag}: horizontal overflow in ${observation.overflowing.map((o) => o.selector).join(', ')}`);
				if (observation.outside.length > 0) failures.push(`${tag}: ${observation.outside.length} elements extend past the dialog`);
				if (observation.fixtureRows.length !== 2) failures.push(`${tag}: expected both fixture rows, saw ${observation.fixtureRows.length}`);
				for (const row of observation.fixtureRows) {
					if (row.cellCount !== 6) failures.push(`${tag}: ${row.path} has ${row.cellCount} cells`);
					if (row.overlap) failures.push(`${tag}: ${row.path} cells overlap`);
					if (!row.pathFullyShown) failures.push(`${tag}: ${row.path} path is clipped`);
				}
				const wizardActions = observation.buttons.filter((button) => button.label === 'Open in wizard');
				if (wizardActions.length !== 2) failures.push(`${tag}: expected two wizard actions, saw ${wizardActions.length}`);
				const expectedButtons = ['Import selected', 'Create drafts for selected', 'Close'];
				for (const label of expectedButtons) {
					if (!observation.buttons.some((button) => button.label === label)) failures.push(`${tag}: missing button ${label}`);
				}
				for (const button of observation.buttons) {
					if (!button.inside) failures.push(`${tag}: button "${button.label}" extends past the dialog`);
					if (!button.topmost) failures.push(`${tag}: button "${button.label}" is covered or off-screen`);
				}
				for (const chip of observation.stateChips) {
					if (!chip.fits) failures.push(`${tag}: state chip "${chip.text}" is clipped`);
					if (chip.text === 'Not imported' && !chip.oneLine) failures.push(`${tag}: short state chip "${chip.text}" wraps`);
				}

				// State text varies by row ("Not imported" up to "Imported 59 minutes
				// ago, source changed"). Probe the longest label in place, then restore.
				const longest = await browser.executeObsidian((_obs, args) => {
					const modal = document.querySelector<HTMLElement>(args.selector);
					const chip = modal?.querySelector<HTMLElement>('.crosswalker-scan-table tbody .crosswalker-scan-state');
					if (!modal || !chip) return null;
					const original = chip.textContent ?? '';
					chip.textContent = args.text;
					const modalRight = modal.getBoundingClientRect().right;
					const overflow = [modal, ...Array.from(modal.querySelectorAll<HTMLElement>('*'))]
						.some((element) => element.clientWidth > 0 && element.scrollWidth > element.clientWidth + 1);
					const pastEdge = Array.from(modal.querySelectorAll<HTMLElement>('.crosswalker-scan-table *'))
						.some((element) => element.getBoundingClientRect().right > modalRight + 1);
					const fits = chip.scrollWidth <= chip.clientWidth + 1;
					chip.textContent = original;
					return { overflow, pastEdge, fits };
				}, { selector: SCAN, text: 'Imported 59 minutes ago, source changed' });
				if (!longest) failures.push(`${tag}: no state chip to probe`);
				else if (longest.overflow || longest.pastEdge || !longest.fits) {
					failures.push(`${tag}: longest state label does not fit (${JSON.stringify(longest)})`);
				}
			}
		}
		expect(failures).toEqual([]);
	});
});
