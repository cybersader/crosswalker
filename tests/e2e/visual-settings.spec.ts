/**
 * visual-settings.spec.ts — the redesigned settings tab (spec §7l).
 *
 * The tab is a navigable hub, not one long scroll: an overview page (launchpad
 * + section cards) that navigates into per-section pages (back affordance +
 * that section's settings and live previews). Screenshots:
 *   - overview hub (launchpad + cards)           → settings-01-overview.png
 *   - a section page (Output, with folder tree)  → settings-02-section.png
 *   - dark theme, overview hub                    → settings-04-dark.png
 *   - Import behavior, Suggestions and Advanced, each in both themes
 *                                                 → settings-05-<section>-<theme>.png
 *   - wizard step 2 before and after switching the column display settings off
 *                                                 → settings-06-columns-<state>-<theme>.png
 *
 *   bun run e2e:xvfb -- --spec tests/e2e/visual-settings.spec.ts
 *
 * Screenshots land in test-screenshots/.
 */

import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { clearAllDrafts, closeImportWizard, requireImportWizard } from './helpers/wizard-modal';

const OUT = path.resolve('test-screenshots');

describe('Visual — redesigned settings tab', function () {
	this.timeout(120_000);

	before(async () => {
		mkdirSync(OUT, { recursive: true });
		// Let the (heavy) test vault finish its initial index before driving UI.
		await browser.pause(6000);
	});

	after(async () => {
		await browser.executeObsidian(({ app }) => {
			// @ts-expect-error — internal setting API
			app.setting?.close?.();
			document.body.classList.remove('theme-dark');
			document.body.classList.add('theme-light');
		});
	});

	it('opens the hub, navigates into sections, and screenshots each', async () => {
		// -- Stage A: open settings → Crosswalker tab → the overview hub.
		await setTheme('light');
		const hub = await browser.executeObsidian(async ({ app }) => {
			const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
			// A settings surface already on screen would be refocused, not reopened.
			// @ts-expect-error -- internal setting API
			app.setting?.close?.();
			await sleep(150);
			// @ts-expect-error — internal setting API
			app.setting.open();
			await sleep(300);
			// @ts-expect-error — internal setting API
			app.setting.openTabById('crosswalker');
			const t0 = Date.now();
			while (Date.now() - t0 < 8000) {
				if (document.querySelector('.crosswalker-settings-cardgrid')) break;
				await sleep(100);
			}
			const root = document.querySelector('.crosswalker-settings');
			const cards = Array.from(root?.querySelectorAll('.crosswalker-settings-card') ?? []);
			return {
				ok: !!root,
				hasLaunchpad: !!root?.querySelector('.crosswalker-settings-launchpad'),
				launchButtons: root?.querySelectorAll('.crosswalker-launch-btn').length ?? 0,
				cardCount: cards.length,
				cardTitles: cards.map((c) => c.querySelector('.crosswalker-settings-card-title')?.textContent),
				cardSummaries: cards.map((c) => c.querySelector('.crosswalker-settings-card-summary')?.textContent),
				spilling: cards.filter((c) => { const card = c.getBoundingClientRect(), text = c.querySelector('.crosswalker-settings-card-body')!.getBoundingClientRect(); return text.top < card.top || text.bottom > card.bottom; }).length,
				// The hub must NOT show raw setting rows — those live on the pages.
				settingItems: root?.querySelectorAll('.setting-item').length ?? 0,
			};
		});
		console.log('[settings] hub → ' + JSON.stringify(hub));
		await browser.saveScreenshot(path.join(OUT, 'settings-01-overview.png'));
		expect(hub.spilling).toBe(0);

		expect(hub.ok).toBe(true);
		expect(hub.hasLaunchpad).toBe(true);
		expect(hub.launchButtons).toBeGreaterThanOrEqual(2);
		// Mirror the nine sections() cards, including Saved configurations and Import recipes.
		expect(hub.cardCount).toBe(9);
		expect(hub.cardTitles).toEqual([
			'Output', 'Connections',
			'Import behavior', 'Suggestions', 'Drafts', 'Advanced', 'Diagnostics',
			'Saved configurations', 'Import recipes',
		]);
		expect(hub.settingItems).toBe(0);

		// -- Stage B: click the Output card → its page (folder tree preview).
		const output = await browser.executeObsidian(async () => {
			const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
			const cards = Array.from(document.querySelectorAll('.crosswalker-settings-card'));
			const outputCard = cards.find(
				(c) => c.querySelector('.crosswalker-settings-card-title')?.textContent === 'Output',
			) as HTMLButtonElement | undefined;
			if (!outputCard) return { ok: false as const };
			outputCard.click();
			await sleep(400);
			const root = document.querySelector('.crosswalker-settings');
			return {
				ok: true as const,
				hasBack: !!root?.querySelector('.crosswalker-settings-back'),
				hasTree: !!root?.querySelector('.crosswalker-setting-preview .crosswalker-wb-tree'),
				cardsGone: (root?.querySelectorAll('.crosswalker-settings-card').length ?? 0) === 0,
			};
		});
		console.log('[settings] output page → ' + JSON.stringify(output));
		await browser.saveScreenshot(path.join(OUT, 'settings-02-section.png'));
		expect(output.ok).toBe(true);
		if (output.ok) {
			expect(output.hasBack).toBe(true);
			expect(output.hasTree).toBe(true);
			expect(output.cardsGone).toBe(true);
		}

		// -- Stage C: back to hub, force dark theme, screenshot the hub. Confirms
		//    the surface reads deliberately in BOTH color schemes.
		await browser.executeObsidian(async () => {
			const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
			(document.querySelector('.crosswalker-settings-back') as HTMLButtonElement | null)?.click();
			await sleep(300);
			document.body.classList.remove('theme-light');
			document.body.classList.add('theme-dark');
			const sc = document.querySelector('.vertical-tab-content-container') as HTMLElement | null;
			if (sc) sc.scrollTop = 0;
			await sleep(400);
		});
		await browser.saveScreenshot(path.join(OUT, 'settings-04-dark.png'));
	});

	const setTheme = (theme: string) => browser.executeObsidian((_obs, name) => {
		document.body.classList.remove('theme-light', 'theme-dark');
		document.body.classList.add(`theme-${name}`);
	}, theme);

	/** Open one settings section and return the names of the controls on it. */
	const openSection = (title: string) => browser.executeObsidian(async ({ app }, wanted) => {
		const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
		// @ts-expect-error — internal setting API
		if (!document.querySelector('.crosswalker-settings')) { app.setting.open(); app.setting.openTabById('crosswalker'); await sleep(400); }
		(document.querySelector('.crosswalker-settings-back') as HTMLButtonElement | null)?.click();
		await sleep(200);
		const card = Array.from(document.querySelectorAll<HTMLButtonElement>('.crosswalker-settings-card'))
			.find((c) => c.querySelector('.crosswalker-settings-card-title')?.textContent === wanted);
		card?.click();
		await sleep(300);
		return Array.from(document.querySelectorAll('.crosswalker-settings .setting-item-name')).map((el) => el.textContent);
	}, title);

	it('offers only settings that do something, in both themes', async () => {
		const expected: Record<string, string[]> = {
			'Import behavior': ['Import behavior', 'Live mapping workbench', 'Show file reading messages',
				'Show column statistics', 'Show sample values', 'Sample values shown'],
			'Suggestions': ['Suggestions', 'Suggest a saved config', 'Match confidence', 'Detect data patterns',
				'Skip the recognized-source card on exact matches'],
		};
		for (const theme of ['light', 'dark']) {
			await setTheme(theme);
			for (const section of ['Import behavior', 'Suggestions', 'Advanced']) {
				const names = await openSection(section);
				if (expected[section]) expect(names).toEqual(expected[section]);
				else {
					expect(names).toContain('Fast query index');
					expect(names).not.toContain('Streaming threshold');
					expect(names).not.toContain('Preview row limit');
				}
				await browser.saveScreenshot(path.join(OUT, `settings-05-${section.toLowerCase().replace(' ', '-')}-${theme}.png`));
			}
		}
	});

	it('describes Query index file as local app storage with no folder suggestions, in both themes (#189)', async () => {
		for (const theme of ['light', 'dark']) {
			await setTheme(theme);
			await openSection('Advanced');
			const info = await browser.executeObsidian(async () => {
				const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
				const item = Array.from(document.querySelectorAll<HTMLElement>('.crosswalker-settings .setting-item'))
					.find((el) => el.querySelector('.setting-item-name')?.textContent === 'Query index file');
				if (!item) return { found: false as const };
				item.scrollIntoView({ block: 'center' });
				await sleep(150);
				const input = item.querySelector<HTMLInputElement>('input[type="text"]');
				input?.focus();
				input?.dispatchEvent(new Event('input', { bubbles: true }));
				await sleep(200);
				const preview = item.nextElementSibling as HTMLElement | null;
				return {
					found: true as const,
					desc: item.querySelector('.setting-item-description')?.textContent ?? '',
					placeholder: input?.placeholder ?? '',
					value: input?.value ?? '',
					previewLabel: preview?.querySelector('.crosswalker-setting-preview-label')?.textContent ?? '',
					previewChip: preview?.querySelector('.crosswalker-wb-chip')?.textContent ?? '',
					suggestPopovers: document.querySelectorAll('.suggestion-container').length,
				};
			});
			expect(info.found).toBe(true);
			if (info.found) {
				expect(info.desc).not.toMatch(/relative to the vault root/i);
				expect(info.desc).toMatch(/its own storage on this device/i);
				expect(info.placeholder).toBe('.crosswalker.sqlite');
				expect(info.value).toBe('.crosswalker.sqlite');
				expect(info.previewLabel).toBe('Local app storage');
				expect(info.previewChip).toBe('.crosswalker.sqlite');
				expect(info.suggestPopovers).toBe(0);
			}
			await browser.saveScreenshot(path.join(OUT, `settings-07-query-index-${theme}.png`));
		}
	});

	it('switching the column display settings off changes step 2 of the wizard', async () => {
		/** Read a synthetic CSV and report what step 2 and the notices show. */
		const readSource = async (state: string) => {
			await browser.executeObsidian(({ app }) => {
				// @ts-expect-error — internal setting API
				app.setting?.close?.();
				document.querySelectorAll('.notice').forEach((el) => el.remove());
			});
			await requireImportWizard();
			const shown = await browser.executeObsidian(async () => {
				const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
				const modal = document.querySelector('.crosswalker-wizard-modal')!;
				const input = modal.querySelector('input[type=file]') as HTMLInputElement;
				const data = new DataTransfer();
				data.items.add(new File(['Item Code,Label,Owner\nZZ-1,First,Team A\nZZ-2,Second,\nZZ-3,Third,Team B\nZZ-4,Fourth,Team A'], 'settings-check.csv'));
				input.files = data.files;
				input.dispatchEvent(new Event('change'));
				let notices = '';
				for (let i = 0; i < 60 && !modal.querySelector('.crosswalker-column-table'); i++) {
					(modal.querySelector('.crosswalker-step-continue') as HTMLButtonElement | null)?.click();
					await sleep(200);
				}
				notices = Array.from(document.querySelectorAll('.notice')).map((el) => el.textContent).join('\n');
				return {
					headings: Array.from(modal.querySelectorAll('.crosswalker-column-table th')).map((el) => el.textContent),
					statistics: !!modal.querySelector('.crosswalker-stats-heading'),
					notices,
				};
			});
			for (const theme of ['light', 'dark']) {
				await setTheme(theme);
				await browser.saveScreenshot(path.join(OUT, `settings-06-columns-${state}-${theme}.png`));
			}
			await closeImportWizard();
			await clearAllDrafts();
			return shown;
		};
		/** Click the real toggles, so this covers the page, the saved value and the wizard. */
		const toggle = async (names: string[]) => {
			await openSection('Import behavior');
			await browser.executeObsidian(async (_obs, wanted) => {
				for (const item of Array.from(document.querySelectorAll('.crosswalker-settings .setting-item'))) {
					if (wanted.includes(item.querySelector('.setting-item-name')?.textContent ?? '')) {
						(item.querySelector('.checkbox-container') as HTMLElement).click();
						await new Promise((r) => setTimeout(r, 150));
					}
				}
			}, names);
		};
		const names = ['Show file reading messages', 'Show column statistics', 'Show sample values'];

		const before = await readSource('default');
		expect(before.headings).toEqual(['Column', 'Detected type', 'Sample values', 'Use as', 'Output key', 'In the vault']);
		expect(before.statistics).toBe(true);
		expect(before.notices).toContain('Parsed 4 rows with 3 columns.');

		await toggle(names);
		try {
			const after = await readSource('off');
			expect(after.headings).toEqual(['Column', 'Use as', 'Output key', 'In the vault']);
			expect(after.statistics).toBe(false);
			expect(after.notices).not.toContain('Parsed');
		} finally {
			await toggle(names);
		}
	});
});
