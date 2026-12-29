/**
 * visual-vault-recognition.spec.ts — real-Obsidian verification and theme
 * screenshots for issue #191: choosing a file from the vault runs the same
 * recipe recognition and exact-match auto-apply path as choosing from disk.
 *
 * Screenshots land in test-screenshots/vault-recognition-*.png.
 */

import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { clearAllDrafts, closeImportWizard, requireImportWizard } from './helpers/wizard-modal';
import { removeFixtures } from './helpers/acceptance-vault';

const OUT = path.resolve('test-screenshots');
const SOURCE_DIR = 'VaultRecognitionTest';
const SOURCE_PATH = `${SOURCE_DIR}/synthetic-cprt.csv`;
const SOURCE_CSV = [
	'element_identifier,element_type,text',
	'GV.OC-01,subcategory,Invented organizational context outcome for verification.',
	'GV.OC-02,subcategory,Invented stakeholder expectation outcome for verification.',
].join('\n');

const setTheme = (theme: 'light' | 'dark') => browser.executeObsidian((_obs, name) => {
	document.body.classList.remove('theme-light', 'theme-dark');
	document.body.classList.add(`theme-${name}`);
}, theme);

async function chooseFileFromVaultPicker(query: string): Promise<void> {
	await browser.executeObsidian(() => {
		const btn = document.querySelector<HTMLButtonElement>('.crosswalker-wizard-modal .crosswalker-vault-pick-row button');
		if (!btn) throw new Error('Missing Choose from vault button');
		btn.click();
	});
	const input = browser.$('.prompt .prompt-input');
	await input.waitForDisplayed({ timeout: 10_000 });
	await input.setValue(query);
	await browser.waitUntil(() => browser.execute((expected) => {
		const items = Array.from(document.querySelectorAll<HTMLElement>('.prompt .suggestion-item'));
		const match = items.find((item) => item.textContent?.includes(expected));
		if (!match) return false;
		match.click();
		return true;
	}, query), { timeout: 10_000, timeoutMsg: `Vault picker did not list ${query}` });
}

describe('Visual — vault picker recipe recognition (#191)', function () {
	this.timeout(120_000);

	before(async () => {
		mkdirSync(OUT, { recursive: true });
		await browser.executeObsidian(async ({ app }, args) => {
			if (!app.vault.getAbstractFileByPath(args.dir)) {
				await app.vault.createFolder(args.dir);
			}
			const existing = app.vault.getAbstractFileByPath(args.filePath);
			if (existing) await app.vault.delete(existing, true);
			await app.vault.create(args.filePath, args.csv);
		}, { dir: SOURCE_DIR, filePath: SOURCE_PATH, csv: SOURCE_CSV });
	});

	after(async () => {
		await closeImportWizard();
		await clearAllDrafts();
		await browser.executeObsidian(async ({ app }) => {
			// @ts-expect-error Internal plugin registry.
			const plugin = app.plugins.plugins.crosswalker;
			if (plugin) {
				plugin.settings.autoApplyExactMatch = false;
				await plugin.saveSettings();
			}
		});
		await setTheme('light');
		await removeFixtures(SOURCE_DIR);
	});

	it('shows the recognized-source card on Step 1 when a matching CSV is picked from the vault', async () => {
		await browser.executeObsidian(async ({ app }) => {
			// @ts-expect-error Internal plugin registry.
			const plugin = app.plugins.plugins.crosswalker;
			plugin.settings.autoApplyExactMatch = false;
			await plugin.saveSettings();
		});
		await requireImportWizard();
		await chooseFileFromVaultPicker(SOURCE_PATH);

		await browser.$('.crosswalker-wizard-modal .crosswalker-recognized-card').waitForDisplayed({ timeout: 15_000 });
		const state = await browser.execute(() => {
			const modal = document.querySelector('.crosswalker-wizard-modal');
			return {
				step: modal?.querySelector('.crosswalker-step-indicator')?.textContent?.trim(),
				title: modal?.querySelector('.crosswalker-recognized-title')?.textContent?.trim(),
				fileName: modal?.querySelector('.crosswalker-file-card-name')?.textContent?.trim(),
			};
		});
		expect(state.step).toBe('Step 1 of 4');
		expect(state.fileName).toBe('synthetic-cprt.csv');
		expect(state.title).toContain('NIST CSF 2.0');

		for (const theme of ['light', 'dark'] as const) {
			await setTheme(theme);
			await browser.pause(250);
			await browser.saveScreenshot(path.join(OUT, `vault-recognition-card-${theme}.png`));
		}

		await closeImportWizard();
		await clearAllDrafts();
	});

	it('auto-applies an exact bundled match to Step 3 review when autoApplyExactMatch is on', async () => {
		await browser.executeObsidian(async ({ app }) => {
			// @ts-expect-error Internal plugin registry.
			const plugin = app.plugins.plugins.crosswalker;
			plugin.settings.autoApplyExactMatch = true;
			await plugin.saveSettings();
		});
		await requireImportWizard();
		await chooseFileFromVaultPicker(SOURCE_PATH);

		await browser.waitUntil(() => browser.execute(() => {
			const step = document.querySelector('.crosswalker-wizard-modal .crosswalker-step-indicator')?.textContent?.trim();
			return step === 'Step 3 of 4';
		}), { timeout: 15_000, timeoutMsg: 'Vault auto-apply did not reach Step 3 of 4' });

		for (const theme of ['light', 'dark'] as const) {
			await setTheme(theme);
			await browser.pause(250);
			await browser.saveScreenshot(path.join(OUT, `vault-recognition-auto-apply-${theme}.png`));
		}

		await closeImportWizard();
		await clearAllDrafts();
	});
});
