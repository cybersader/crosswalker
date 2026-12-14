import { browser } from '@wdio/globals';

export const matrixLoading = 'Loading the matrix…';

interface PivotObservation {
	observer: MutationObserver;
	changes: { ms: number; text: string }[];
}

type ObservedWindow = Window & { pivotObservation?: PivotObservation };

/** Record short-lived diagnoses too: polling the final grid alone misses them. */
export async function observePivot(selector = '.workspace-leaf.mod-active .crosswalker-pivot-grid') {
	await browser.execute(selector => {
		const changes: PivotObservation['changes'] = [];
		const start = performance.now();
		const observer = new MutationObserver(() => {
			const grid = document.querySelector(selector);
			const text = grid?.textContent?.trim() ?? '';
			if (grid && text !== changes.at(-1)?.text) changes.push({ ms: Math.round(performance.now() - start), text });
		});
		observer.observe(document.body, { childList: true, subtree: true, characterData: true });
		(window as ObservedWindow).pivotObservation = { observer, changes };
	}, selector);
}

export async function stopObservingPivot() {
	const changes = await browser.execute(() => {
		const state = (window as ObservedWindow).pivotObservation!;
		state.observer.disconnect();
		delete (window as ObservedWindow).pivotObservation;
		return state.changes;
	});
	console.log('[pivot] changes since open', JSON.stringify(changes));
	return changes;
}
