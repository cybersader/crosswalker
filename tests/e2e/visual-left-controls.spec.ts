/**
 * Real-Obsidian visual and functional verification for controls that left the
 * source on refresh:
 * - Imports a synthetic 24-control list, adds user notes to an old control,
 *   then refreshes the same import set through the real Import Wizard where
 *   controls are renumbered, retitled, ambiguous, or removed (22 left total).
 * - Verifies the results screen shows the grouped old control, possible match,
 *   reason, plain guidance, open-note buttons, and "Show remaining" pagination.
 * - Captures light and dark screenshots to `test-screenshots/`.
 * - Verifies clicking both open buttons opens both real notes, and that the
 *   old note gained only the line that says its control left the source.
 */

import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { captureThemes } from './helpers/capture-themes';
import { closeImportWizard, requireImportWizard } from './helpers/wizard-modal';
import { removeFixtures } from './helpers/acceptance-vault';

const OUT = path.resolve('test-screenshots');
const ROOT = 'LeftControlsVisual';

function makeCsv(rows: Array<{ id: string; title: string; description: string }>): string {
	return [
		'id,title,description',
		...rows.map((r) => `${r.id},"${r.title}","${r.description}"`),
	].join('\n') + '\n';
}

const V1_ROWS = [
	{ id: 'A-1', title: 'Access Control Policy', description: 'Maintain the access control policy.' },
	{ id: 'A-2', title: 'Account Management', description: 'Manage user accounts.' },
	{ id: 'A-3', title: 'Access Enforcement', description: 'Enforce logical access rules.' },
	{ id: 'A-4', title: 'Audit Logging', description: 'Record security audit events.' },
	{ id: 'A-5', title: 'Retired Check', description: 'Legacy requirement no longer needed.' },
	...Array.from({ length: 17 }, (_, i) => ({
		id: `B-${i + 1}`,
		title: `Legacy Item ${i + 1}`,
		description: `Legacy control ${i + 1}.`,
	})),
	{ id: 'C-1', title: 'Backup Retention', description: 'Keep encrypted backups.' },
	{ id: 'C-2', title: 'Change Control', description: 'Approve production changes.' },
];

const V2_ROWS = [
	{ id: 'A-01', title: 'Access Control Policy', description: 'Maintain the access control policy.' },
	{ id: 'D-2', title: 'Account Management', description: 'Manage user accounts.' },
	{ id: 'A-03', title: 'System Access Enforcement', description: 'Enforce logical access rules.' },
	{ id: 'A-04', title: 'Audit Logging', description: 'Record security audit events.' },
	{ id: 'A.4', title: 'Audit Logging', description: 'Record security audit events.' },
	{ id: 'C-1', title: 'Backup Retention', description: 'Keep encrypted backups.' },
	{ id: 'C-2', title: 'Change Control', description: 'Approve production changes.' },
];

async function runWizardRefresh(csvText: string, fileName: string, chooseOffer: boolean, destination?: string): Promise<void> {
	await requireImportWizard();
	await browser.executeObsidian((_obs, args) => {
		const input = document.querySelector<HTMLInputElement>('.crosswalker-wizard-modal input[type=file]');
		if (!input) throw new Error('Wizard file input missing');
		const transfer = new DataTransfer();
		transfer.items.add(new File([args.csv], args.fileName, { type: 'text/csv' }));
		input.files = transfer.files;
		input.dispatchEvent(new Event('change'));
	}, { csv: csvText, fileName });

	// Step 1 -> Step 2 (Continue)
	await browser.waitUntil(async () => browser.executeObsidian(() =>
		!!Array.from(document.querySelectorAll<HTMLButtonElement>('.crosswalker-wizard-modal button'))
			.find((btn) => btn.classList.contains('crosswalker-step-continue') && !btn.disabled)),
	{ timeout: 15_000, timeoutMsg: 'Step 1 Continue button did not enable' });
	await browser.executeObsidian(() => {
		Array.from(document.querySelectorAll<HTMLButtonElement>('.crosswalker-wizard-modal button'))
			.find((btn) => btn.classList.contains('crosswalker-step-continue') && !btn.disabled)?.click();
	});

	// Step 2: if classic column table is shown, name notes by `id` and keep `title` as a property.
	await browser.waitUntil(async () => browser.executeObsidian(() =>
		!!Array.from(document.querySelectorAll<HTMLButtonElement>('.crosswalker-wizard-modal button'))
			.find((btn) => /Review|Preview|Continue/i.test(btn.textContent ?? '') && !btn.disabled)),
	{ timeout: 15_000, timeoutMsg: 'Step 2 advance button did not appear' });
	await browser.executeObsidian(() => {
		const rows = Array.from(document.querySelectorAll<HTMLTableRowElement>('.crosswalker-wizard-modal tr'));
		for (const row of rows) {
			const colName = row.querySelector('.crosswalker-col-name span')?.textContent?.trim()
				?? row.querySelector('.crosswalker-col-name')?.textContent?.trim();
			const select = row.querySelector<HTMLSelectElement>('select');
			if (!colName || !select) continue;
			if (colName === 'id') {
				select.value = 'title';
				select.dispatchEvent(new Event('change', { bubbles: true }));
			} else if (colName === 'title') {
				select.value = 'frontmatter';
				select.dispatchEvent(new Event('change', { bubbles: true }));
			}
		}
	});
	await browser.pause(200);

	// Step 2 -> Step 3
	await browser.executeObsidian(() => {
		Array.from(document.querySelectorAll<HTMLButtonElement>('.crosswalker-wizard-modal button'))
			.find((btn) => /Review|Preview|Continue/i.test(btn.textContent ?? '') && !btn.disabled)?.click();
	});

	// Step 3 -> Step 4 (classic 4-step wizard has "Continue to generation"; 3-step workbench goes straight to Generate).
	await browser.waitUntil(async () => browser.executeObsidian(() =>
		!!Array.from(document.querySelectorAll<HTMLButtonElement>('.crosswalker-wizard-modal button'))
			.find((btn) => (btn.textContent?.trim() === 'Generate' || btn.textContent?.includes('Continue to generation')) && !btn.disabled)),
	{ timeout: 20_000, timeoutMsg: 'Step 3/4 Generate or Continue to generation button did not appear' });
	const hasContinueToGen = await browser.executeObsidian(() => {
		const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('.crosswalker-wizard-modal button'))
			.find((b) => b.textContent?.includes('Continue to generation') && !b.disabled);
		if (btn) { btn.click(); return true; }
		return false;
	});
	if (hasContinueToGen) {
		await browser.waitUntil(async () => browser.executeObsidian(() =>
			!!Array.from(document.querySelectorAll<HTMLButtonElement>('.crosswalker-wizard-modal button'))
				.find((btn) => btn.textContent?.trim() === 'Generate' && !btn.disabled)),
		{ timeout: 20_000, timeoutMsg: 'Step 4 Generate button did not appear' });
	}

	if (destination) {
		await browser.executeObsidian((_obs, dest) => {
			const input = document.querySelector<HTMLInputElement>('.crosswalker-wizard-modal .crosswalker-output-path input, .crosswalker-wizard-modal input[type="text"]');
			if (input) {
				input.value = dest;
				input.dispatchEvent(new Event('input', { bubbles: true }));
				input.dispatchEvent(new Event('change', { bubbles: true }));
			}
		}, destination);
		await browser.pause(300);
	}

	if (chooseOffer) {
		// Wait for the refresh offer button ("Refresh it instead?") or the existing set dropdown option.
		await browser.waitUntil(async () => browser.executeObsidian(() =>
			!!Array.from(document.querySelectorAll<HTMLButtonElement>('.crosswalker-wizard-modal button'))
				.find((btn) => /Refresh it instead/i.test(btn.textContent ?? ''))
			|| Array.from(document.querySelectorAll<HTMLSelectElement>('.crosswalker-wizard-modal select'))
				.some((sel) => Array.from(sel.options).some((opt) => /^iset-/.test(opt.value)))),
		{ timeout: 15_000, timeoutMsg: 'Refresh offer button or set picker did not appear' });
		await browser.executeObsidian(() => {
			const offerBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('.crosswalker-wizard-modal button'))
				.find((btn) => /Refresh it instead/i.test(btn.textContent ?? ''));
			if (offerBtn) {
				offerBtn.click();
				return;
			}
			for (const sel of Array.from(document.querySelectorAll<HTMLSelectElement>('.crosswalker-wizard-modal select'))) {
				const opt = Array.from(sel.options).find((o) => /^iset-/.test(o.value));
				if (opt) {
					sel.value = opt.value;
					sel.dispatchEvent(new Event('change', { bubbles: true }));
					break;
				}
			}
		});
		await browser.pause(300);
		// Ensure Replace existing is selected so refresh updates in place.
		await browser.executeObsidian(() => {
			const radios = Array.from(document.querySelectorAll<HTMLInputElement>('.crosswalker-wizard-modal input[type="radio"]'));
			const replace = radios.find((r) => r.value === 'replace');
			if (replace && !replace.checked) {
				replace.click();
				replace.dispatchEvent(new Event('change', { bubbles: true }));
			}
			const selects = Array.from(document.querySelectorAll<HTMLSelectElement>('.crosswalker-wizard-modal select'));
			for (const sel of selects) {
				if (Array.from(sel.options).some((o) => o.value === 'replace')) {
					sel.value = 'replace';
					sel.dispatchEvent(new Event('change', { bubbles: true }));
				}
			}
		});
		await browser.pause(200);
	}

	// Click Generate.
	await browser.executeObsidian(() => {
		Array.from(document.querySelectorAll<HTMLButtonElement>('.crosswalker-wizard-modal button'))
			.find((btn) => btn.textContent?.trim() === 'Generate' && !btn.disabled)?.click();
	});
}

describe('Controls that left the source — visual and live flow', function () {
	this.timeout(240_000);

	before(async () => {
		mkdirSync(OUT, { recursive: true });
	});

	after(async () => {
		await closeImportWizard();
		await removeFixtures(ROOT);
	});

	it('renders grouped left controls with possible matches, open buttons, and pagination in light and dark themes', async () => {
		// 1. Run initial import of v1 into ROOT.
		await runWizardRefresh(makeCsv(V1_ROWS), 'corp-controls.csv', false, ROOT);
		// Clean first import closes the modal automatically.
		await browser.waitUntil(async () => browser.executeObsidian(() =>
			!document.querySelector('.crosswalker-wizard-modal')),
		{ timeout: 25_000, timeoutMsg: 'First import modal did not close' });

		// Wait briefly for Obsidian metadata cache to index the newly written notes.
		await browser.pause(1500);

		// 2. Add user notes to A-1.md and record exact pre-refresh bytes.
		const a1Info = await browser.executeObsidian(async ({ app }, root) => {
			const files = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(`${root}/`));
			const a1 = files.find((f) => f.basename === 'A-1');
			if (!a1) return null;
			const original = await app.vault.read(a1);
			const edited = `${original}\nUser assessment note: verified by team.\n`;
			await app.vault.modify(a1, edited);
			return { path: a1.path, edited, totalFiles: files.length };
		}, ROOT);
		expect(a1Info).not.toBeNull();
		expect(a1Info!.totalFiles).toBeGreaterThanOrEqual(24);
		await browser.pause(500);

		// 3. Refresh the same set with v2 through the real wizard.
		await runWizardRefresh(makeCsv(V2_ROWS), 'corp-controls.csv', true);

		// Wait for the results screen with the left-controls list.
		await browser.waitUntil(async () => browser.executeObsidian(() =>
			!!document.querySelector('.crosswalker-left-controls-list')),
		{ timeout: 25_000, timeoutMsg: 'Left controls list did not render on results screen' });

		// Verify rendered items and pagination count (20 shown + Show remaining 2 controls).
		const summary = await browser.executeObsidian(() => {
			const modal = document.querySelector('.crosswalker-wizard-modal')!;
			const items = modal.querySelectorAll('.crosswalker-left-controls-list:not(.crosswalker-left-groups) .crosswalker-left-control-item');
			const moreBtn = modal.querySelector<HTMLButtonElement>('.crosswalker-left-controls-more-btn');
			return {
				text: modal.textContent ?? '',
				itemCount: items.length,
				moreLabel: moreBtn?.textContent ?? '',
			};
		});
		expect(summary.itemCount).toBe(20);
		expect(summary.moreLabel).toBe('Show remaining 2 controls');
		expect(summary.text).toContain('Controls no longer in the source');
		expect(summary.text).toContain('Nothing was moved or deleted, and your own text, properties and evidence links stay as they are.');
		expect(summary.text).toContain('Evidence: link evidence to a control');
		expect(summary.text).toContain('A-1 (Access Control Policy)');
		expect(summary.text).toContain('Possible match:');
		expect(summary.text).toContain('A-01 (Access Control Policy)');
		expect(summary.text).toContain('titles differ');
		expect(summary.text).toContain('Crosswalker cannot tell');
		expect(summary.text).toContain('No likely match was found in the updated source.');

		// Scroll the controls list cleanly into view for the screenshots.
		await browser.executeObsidian(() => {
			document.querySelector('.crosswalker-left-controls-list')?.scrollIntoView({ block: 'start' });
		});
		await browser.pause(250);

		// 4. Capture both light and dark themes.
		await captureThemes('left-controls-results');

		// 5. Click "Show remaining 2 controls" and verify all 22 items appear.
		await browser.executeObsidian(() => {
			document.querySelector<HTMLButtonElement>('.crosswalker-left-controls-more-btn')?.click();
		});
		await browser.pause(200);
		const afterExpand = await browser.executeObsidian(() => ({
			itemCount: document.querySelectorAll('.crosswalker-wizard-modal .crosswalker-left-controls-list:not(.crosswalker-left-groups) .crosswalker-left-control-item').length,
			moreExists: !!document.querySelector('.crosswalker-wizard-modal .crosswalker-left-controls-more-btn'),
		}));
		expect(afterExpand.itemCount).toBe(22);
		expect(afterExpand.moreExists).toBe(false);

		// 6. Click "Open old note" and "Open possible match" on the first item, then verify both notes opened.
		await browser.executeObsidian(() => {
			const first = document.querySelector('.crosswalker-left-control-item')!;
			const buttons = Array.from(first.querySelectorAll<HTMLButtonElement>('button.crosswalker-left-control-open'));
			for (const button of buttons) button.click();
		});
		await browser.pause(400);
		const openPaths = await browser.executeObsidian(({ app }) => {
			const paths: string[] = [];
			app.workspace.iterateAllLeaves((leaf) => {
				const file = (leaf.view as { file?: { path?: string } } | null)?.file;
				if (file?.path) paths.push(file.path);
			});
			return paths;
		});
		expect(openPaths).toContain(a1Info!.path);
		// The dialog covers the new tab, so a notice says where the note went.
		const notices = await browser.executeObsidian(() => Array.from(document.querySelectorAll('.notice')).map((el) => el.textContent ?? '').join('\n'));
		expect(notices).toContain('Opened A-1 in a tab behind this window.');
		expect(openPaths.some((p) => p.endsWith('/A-01.md') || p === `${ROOT}/A-01.md`)).toBe(true);

		// 7. Verify A-1.md gained one line and nothing else.
		const afterBytes = await browser.executeObsidian(async ({ app }, p) => {
			const file = app.vault.getAbstractFileByPath(p);
			// @ts-expect-error TFile
			return file ? app.vault.read(file) : null;
		}, a1Info!.path);
		expect(afterBytes).toBe(a1Info!.edited.replace('_crosswalker:\n', '_crosswalker:\n  removed_from_source: true\n'));
	});
});
