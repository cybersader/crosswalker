// Opt-in only, outside WDIO's default tests/e2e glob. Generate with
// node tools/scale/run.mjs --fixture, then use e2e:xvfb -- --spec tools/scale/desktop.spec.ts.
import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { openVaultFile } from '../../tests/e2e/helpers/acceptance-vault';
import { matrixLoading, observePivot, stopObservingPivot } from '../../tests/e2e/helpers/pivot-observation';

const vault = '.workspace/scale-desktop/table-1/vault';
const root = '_crosswalker/queries';
const wait = { timeout: 90_000, interval: 25 };

async function choose(path: string) {
	await browser.waitUntil(() => browser.execute(path => {
		const item = Array.from(document.querySelectorAll<HTMLElement>('.prompt .suggestion-item'))
			.find(el => el.getClientRects().length && el.innerText.trim() === path);
		item?.click();
		return Boolean(item);
	}, path), { ...wait, timeoutMsg: `Picker did not offer ${path}` });
}

// Include the WebDriver round trips in interaction times. Track renderer stalls
// independently: the longest gap between callbacks of a 16 ms interval.
async function time(label: string, interact: () => Promise<void>) {
	await browser.execute(() => {
		let last = performance.now();
		let gap = 0;
		const tick = () => {
			const now = performance.now();
			gap = Math.max(gap, now - last);
			last = now;
		};
		const timer = setInterval(tick, 16);
		Object.assign(window, { finishScaleProbe: () => { clearInterval(timer); tick(); return Math.round(gap); } });
	});
	const start = performance.now();
	try {
		await interact();
		console.log(`[scale] ${label}: ${Math.round(performance.now() - start)} ms`);
	} finally {
		const gap = await browser.execute(() => (window as Window & { finishScaleProbe(): number }).finishScaleProbe());
		console.log(`[scale] ${label} maximum timer gap: ${gap} ms`);
	}
}

describe('10,000 mappings in a single table', function () {
	this.timeout(240_000);
	before(async () => {
		await browser.reloadObsidian({ vault, copy: true });
	});

	it('observes automatic startup, not a second manual projection', async () => {
		const result = await browser.waitUntil(() => browser.executeObsidian(({ app, obsidian }) => {
			// @ts-expect-error Internal registry, as in the sidecar smoke spec.
			const events = app.plugins.plugins.crosswalker.debug.getRingBuffer();
			const load = events.find((e: { op: string }) => e.op === 'loaded');
			const end = events.find((e: { op: string }) => ['auto-projection-complete', 'auto-projection-failed'].includes(e.op));
			return end && { version: obsidian.apiVersion, ms: Date.parse(end.ts) - Date.parse(load.ts),
				success: end.success, counts: end.counts, aborted: end.aborted };
		}), { ...wait, interval: 100, timeoutMsg: 'No terminal startup projection event' });
		console.log('[scale] plugin loaded to index ready', JSON.stringify(result));
		expect(result).toMatchObject({ success: true, aborted: false, counts: { mappings: 10_000, mapping_tables: 1, errors: 0 } });
	});

	it('opens the saved framework hierarchy and observes a control row', async () => {
		// Load-time regeneration can precede metadata readiness. Refresh before measuring.
		await browser.executeObsidianCommand('crosswalker:refresh-query-views');
		await browser.waitUntil(() => browser.executeObsidian(({ app }, root) => ['table', 'pivot'].every(slug =>
			!!app.vault.getFileByPath(`${root}/${slug}/view.base`)), root), wait);
		await time('saved hierarchy', async () => {
			await openVaultFile(`${root}/table/view.base`);
			await browser.waitUntil(() => browser.execute(() => /c-\d+/.test(document.querySelector<HTMLElement>(
				'.workspace-leaf.mod-active .bases-view[data-view-type="table"]')?.innerText ?? '')), wait);
		});
	});

	it('reads both 1,000-control axes and stops at the cell ceiling', async () => {
		await time('mapping coverage pivot', async () => {
			await observePivot();
			try {
				await openVaultFile(`${root}/pivot/view.base`);
				const outcome = await browser.waitUntil(() => browser.execute(loading => {
					const grid = document.querySelector('.workspace-leaf.mod-active .crosswalker-pivot-grid');
					if (grid?.querySelector('.crosswalker-pivot-cell')) return 'cells';
					const text = grid?.querySelector('.crosswalker-pivot-empty, .crosswalker-pivot-error')?.textContent?.trim();
					return text !== loading && text;
				}, matrixLoading), wait);
				console.log('[scale] pivot outcome:', outcome);
				// Ignore locale-specific thousands separators, but never accept an empty pivot.
				expect(String(outcome).replace(/(\d)[^\d](?=\d{3}\b)/g, '$1')).toMatch(/1000 rows and 1000 columns \(1000000 cells\), which is over the limit of 250000 cells/);
			} finally {
				const changes = await stopObservingPivot();
				const visible = changes.map(c => c.text).filter(Boolean);
				if (visible[0] === matrixLoading) visible.shift();
				expect(visible).toEqual([expect.stringContaining('over the limit of')]);
			}
		});
	});

	it('exports the entire OSCAL collection through the palette command', async () => {
		await time('OSCAL command to success notice', async () => {
			await browser.executeObsidianCommand('crosswalker:export-oscal-mapping-collection');
			await choose('Maps');
			await choose('bindings.json');
			await browser.waitUntil(() => browser.execute(() => Array.from(document.querySelectorAll('.notice'))
				.some(el => /Exported 10,?000 control mappings to Maps\.export\.oscal\.json/.test(el.textContent ?? ''))), wait);
		});
		const rows = await browser.executeObsidian(async ({ app }) => {
			const text = await app.vault.adapter.read('Maps.export.oscal.json');
			return JSON.parse(text)['mapping-collection'].mappings[0].maps.length;
		});
		expect(rows).toBe(10_000);
	});
});
