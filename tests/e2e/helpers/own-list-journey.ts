/**
 * The journey of a person's own list through real windows: read a file in the
 * import wizard, approve evidence for a control, and open the coverage report.
 */
import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { removeFixtures } from './acceptance-vault';
import { captureThemes } from './capture-themes';
import { openImportWizard } from './wizard-modal';

export const WIZARD = '.crosswalker-wizard-modal';

export async function readSource(csv: string, name: string) {
	expect(await openImportWizard()).toMatchObject({ opened: true });
	await browser.execute((csv, name, wizard) => {
		const input = document.querySelector<HTMLInputElement>(`${wizard} input[type=file]`)!;
		const transfer = new DataTransfer();
		transfer.items.add(new File([csv], name, { type: 'text/csv' }));
		input.files = transfer.files;
		input.dispatchEvent(new Event('change'));
	}, csv, name, WIZARD);
	await next('Recognize each control by');
}

export async function next(expected: string) {
	await browser.waitUntil(() => browser.execute((wizard) => {
		const button = document.querySelector<HTMLButtonElement>(`${wizard} button.crosswalker-step-continue`);
		if (!button || button.disabled) return false;
		button.click();
		return true;
	}, WIZARD), { timeout: 20_000, timeoutMsg: 'The wizard offered no way forward' });
	await browser.waitUntil(async () => (await wizardText()).includes(expected),
		{ timeout: 30_000, timeoutMsg: `The wizard never showed "${expected}"` });
}

export const wizardText = () => browser.execute((wizard) => document.querySelector<HTMLElement>(wizard)?.innerText ?? '', WIZARD);

/** Bring one part of the wizard into view, then photograph both themes. */
export async function show(selector: string, name: string) {
	await browser.execute((selector) => document.querySelector(selector)?.scrollIntoView({ block: 'center' }), `${WIZARD} ${selector}`);
	await captureThemes(name);
}

export async function choose(setting: string, value: string) {
	await browser.execute((setting, value, wizard) => {
		const item = Array.from(document.querySelectorAll<HTMLElement>(`${wizard} .setting-item`))
			.find((el) => el.querySelector('.setting-item-name')?.textContent === setting);
		const select = item?.querySelector('select');
		if (!select) throw new Error(`No "${setting}" choice in the wizard`);
		select.value = value;
		select.dispatchEvent(new Event('change'));
	}, setting, value, WIZARD);
}

export async function generate() {
	await browser.execute((wizard) => {
		const button = Array.from(document.querySelectorAll<HTMLButtonElement>(`${wizard} button`)).find((el) => el.textContent === 'Generate');
		if (!button) throw new Error('No Generate button');
		button.click();
	}, WIZARD);
}

/** Link and approve one document, or approve an existing link again. */
export async function linkEvidence(control: string, evidence: string, again: boolean, screenshot?: string) {
	await browser.executeObsidianCommand('crosswalker:link-evidence-to-control');
	await browser.$('.modal-container .dropdown').waitForDisplayed();
	const item = (name: string) => browser.execute((name) => Array.from(document.querySelectorAll<HTMLElement>('.modal-container .setting-item'))
		.find((el) => el.querySelector('.setting-item-name')?.textContent === name && el.offsetParent !== null)?.innerText ?? '', name);
	await browser.execute((control, evidence) => {
		const items = Array.from(document.querySelectorAll<HTMLElement>('.modal-container .setting-item'));
		const field = (name: string) => items.find((el) => el.querySelector('.setting-item-name')?.textContent === name)!;
		const pick = field('Control').querySelector('select')!;
		pick.value = control;
		pick.dispatchEvent(new Event('change'));
		const input = field('Evidence').querySelector('input')!;
		input.value = evidence;
		input.dispatchEvent(new Event('input'));
		input.dispatchEvent(new Event('blur'));
	}, control, evidence);
	if (again) {
		await browser.waitUntil(async () => (await item('Approve again')) !== '', { timeout: 20_000, timeoutMsg: 'The window did not offer to approve again' });
	}
	await browser.execute((again) => {
		const items = Array.from(document.querySelectorAll<HTMLElement>('.modal-container .setting-item'));
		const field = (name: string) => items.find((el) => el.querySelector('.setting-item-name')?.textContent === name)!;
		if (again) field('Approve again').querySelector<HTMLElement>('.checkbox-container')!.click();
		else for (const [name, value] of [['Coverage', 'full'], ['Status', 'approved']]) {
			const select = field(name).querySelector('select')!;
			select.value = value;
			select.dispatchEvent(new Event('change'));
		}
	}, again);
	if (screenshot) await captureThemes(screenshot);
	await browser.execute((label) => Array.from(document.querySelectorAll('.modal-container button')).find((el) => el.textContent === label)!.dispatchEvent(new MouseEvent('click', { bubbles: true })), again ? 'Update link' : 'Create link');
	await browser.waitUntil(() => browser.execute(() => !document.querySelector('.modal-container')), { timeout: 20_000, timeoutMsg: 'The evidence window did not close' });
}

/** Open the coverage report for one framework, as written just now. */
export async function coverageReport(framework: string): Promise<string> {
	const report = `Reports/Evidence coverage - ${framework}.md`;
	await removeFixtures(report);
	await browser.executeObsidianCommand('crosswalker:evidence-coverage-report');
	await browser.waitUntil(() => browser.execute((framework) => {
		// With one framework in the vault the report opens without asking.
		const option = Array.from(document.querySelectorAll<HTMLElement>('.prompt .suggestion-item')).find((el) => el.innerText.startsWith(framework));
		option?.click();
		return !!option || !document.querySelector('.prompt');
	}, framework), { timeout: 20_000, timeoutMsg: 'The report did not offer this list' });
	await browser.waitUntil(() => browser.executeObsidian(({ app }, path) => app.workspace.getActiveFile()?.path === path, report),
		{ timeout: 30_000, timeoutMsg: 'The coverage report did not open' });
	return browser.executeObsidian(({ app }, path) => app.vault.adapter.read(path), report);
}
