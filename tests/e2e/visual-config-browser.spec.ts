/**
 * visual-config-browser.spec.ts — visual verification for the config browser modal.
 *
 * Captures screenshots of the modal in both light and dark themes (collapsed list
 * and expanded card). Used to verify layout and separator rendering without manual
 * Obsidian sessions. Not part of routine CI — run on demand:
 *
 *   bun run e2e:xvfb -- --spec tests/e2e/visual-config-browser.spec.ts
 *
 * Screenshots land in `test-screenshots/`.
 */

import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const OUT_DIR = path.resolve('test-screenshots');
const SEED_ID = 'cfg_visual_synthetic_demo';

describe('Visual — config browser modal', function () {
	this.timeout(90_000);

	let prevTheme: 'dark' | 'light' = 'dark';

	before(async () => {
		mkdirSync(OUT_DIR, { recursive: true });
		prevTheme = await browser.executeObsidian(async ({ app }, seedId) => {
			const isDark = document.body.classList.contains('theme-dark');
			// @ts-expect-error — internal plugins API
			const plugin = app.plugins.plugins['crosswalker'];
			const now = new Date().toISOString();
			const existing = plugin.settings.savedConfigs as Array<{ id: string }>;
			if (!existing.some((c) => c.id === seedId)) {
				existing.unshift({
					id: seedId,
					name: 'Synthetic Policy Controls',
					description: 'Invented configuration for visual verification.',
					createdAt: now,
					updatedAt: now,
					lastUsedAt: now,
					fingerprint: {
						columnNames: ['Control ID', 'Family', 'Title', 'Description'],
						columnCount: 4,
						sourceType: 'csv',
					},
					config: {
						name: 'Synthetic Policy Controls',
						output: { basePath: 'Frameworks/Synthetic Policy Controls' },
						mapping: {
							hierarchy: [{ column: 'Family', level: 0 }],
							frontmatter: [{ column: 'Control ID', key: 'control_id' }],
							body: [{ column: 'Description', heading: 'Description' }],
						},
					},
				});
				await plugin.saveSettings();
			}
			return isDark ? 'dark' : 'light';
		}, SEED_ID);
	});

	after(async () => {
		await browser.executeObsidian(async ({ app }, { mode, seedId }) => {
			document.body.classList.toggle('theme-dark', mode === 'dark');
			document.body.classList.toggle('theme-light', mode !== 'dark');
			// @ts-expect-error — internal plugins API
			const plugin = app.plugins.plugins['crosswalker'];
			plugin.settings.savedConfigs = (plugin.settings.savedConfigs as Array<{ id: string }>).filter(
				(c) => c.id !== seedId,
			);
			await plugin.saveSettings();
		}, { mode: prevTheme, seedId: SEED_ID });
	});

	it('captures collapsed and expanded states in both themes without middle-dot separators', async () => {
		await browser.executeObsidian(({ app }) => {
			// @ts-expect-error — internal commands API
			app.commands.executeCommandById('crosswalker:browse-saved-configs');
		});

		const modal = await browser.$('.crosswalker-config-browser-modal');
		await modal.waitForDisplayed({ timeout: 10_000 });
		await browser.pause(400);

		const metaText = await browser.executeObsidian(() =>
			document.querySelector('.crosswalker-config-browser-modal .crosswalker-card-meta')?.textContent ?? '',
		);
		expect(metaText).toContain('4 columns, CSV');
		expect(metaText).not.toMatch(/[·•∙]/);

		for (const theme of ['light', 'dark'] as const) {
			await browser.executeObsidian((_o, mode) => {
				document.body.classList.toggle('theme-dark', mode === 'dark');
				document.body.classList.toggle('theme-light', mode !== 'dark');
			}, theme);
			await browser.pause(250);
			await browser.saveScreenshot(path.join(OUT_DIR, `config-browser-collapsed-${theme}.png`));
		}

		const expandBtn = await browser.$('.crosswalker-config-browser-modal .crosswalker-expand-btn');
		await expandBtn.click();
		await browser.pause(350);

		const timestampsText = await browser.executeObsidian(() =>
			document.querySelector('.crosswalker-config-browser-modal .crosswalker-timestamps')?.textContent ?? '',
		);
		expect(timestampsText).toContain('Created:');
		expect(timestampsText).toContain('updated:');
		expect(timestampsText).not.toMatch(/[·•∙]/);

		for (const theme of ['light', 'dark'] as const) {
			await browser.executeObsidian((_o, mode) => {
				document.body.classList.toggle('theme-dark', mode === 'dark');
				document.body.classList.toggle('theme-light', mode !== 'dark');
			}, theme);
			await browser.pause(250);
			await browser.saveScreenshot(path.join(OUT_DIR, `config-browser-expanded-${theme}.png`));
		}

		await browser.keys(['Escape']);
		await browser.pause(300);
	});
});
