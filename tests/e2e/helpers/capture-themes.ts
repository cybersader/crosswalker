import { browser } from '@wdio/globals';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

/** Capture the same live view in both themes, then restore the sandbox's theme. */
export async function captureThemes(name: string, inspect?: (theme: string) => Promise<void>) {
	mkdirSync('test-screenshots', { recursive: true });
	// Startup and command notices otherwise cover the result being inspected.
	await browser.execute(() => document.querySelectorAll<HTMLElement>('.notice').forEach(el => el.click()));
	await browser.waitUntil(() => browser.execute(() => !document.querySelector('.notice')), { timeout: 15_000 });
	const original = await browser.execute(() => ({
		dark: document.body.classList.contains('theme-dark'), light: document.body.classList.contains('theme-light'),
	}));
	try {
		for (const theme of ['light', 'dark']) {
			await browser.execute(async theme => {
				document.body.classList.toggle('theme-dark', theme === 'dark');
				document.body.classList.toggle('theme-light', theme === 'light');
				await document.fonts.ready;
				await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
			}, theme);
			await inspect?.(theme);
			await browser.saveScreenshot(path.resolve('test-screenshots', `${name}-${theme}.png`));
		}
	} finally {
		await browser.execute(state => {
			document.body.classList.toggle('theme-dark', state.dark);
			document.body.classList.toggle('theme-light', state.light);
		}, original);
	}
}
