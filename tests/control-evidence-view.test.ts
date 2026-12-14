import { load } from 'js-yaml';
import type { App, BasesConfigFile } from 'obsidian';
import { buildEvidenceViewFactory, evidenceControl } from '../src/views/control-evidence-view';
import { readControlEvidence } from '../src/views/evidence-report-command';
import { renderRecipeTemplate } from '../src/views/recipe-templates';

jest.mock('obsidian', () => ({ ...jest.requireActual('./__mocks__/obsidian'),
	BasesView: class { registerEvent() {} register() {} },
}));
jest.mock('../src/views/evidence-report-command', () => ({ readControlEvidence: jest.fn() }));

const query = (control: string) => load(renderRecipeTemplate('evidence-for-control', { control })!) as BasesConfigFile;

it('only counts the complete, unmodified control filter on the active view', () => {
	const base = query('nist:AC-2');
	expect(evidenceControl(base, 'Counts today')).toBe('nist:AC-2');
	expect(evidenceControl(base, base.views![1].name)).toBeNull();
	expect(evidenceControl({ ...base, filters: { or: ['kind == "junction-note"', 'subject_curie == "nist:AC-2"'] } }, 'Counts today')).toBeNull();
	base.views![0].filters = { and: ['status == "approved"'] };
	expect(evidenceControl(base, 'Counts today')).toBeNull();
});

// Only the DOM helpers used by the view.
function element(text = '', tag = 'div'): HTMLElement {
	const node = document.createElement(tag);
	node.textContent = text;
	const child = (options: { text: string }) => node.appendChild(element(options.text));
	return Object.assign(node, {
		empty: () => node.replaceChildren(), setText: (value: string) => { node.textContent = value; },
		createDiv: child, createEl: (tag: string, options?: { text?: string }) => node.appendChild(element(options?.text, tag)),
	});
}

it('waits for its own results, discards superseded reads and clears an answer during refresh', async () => {
	jest.useFakeTimers();
	const read = jest.mocked(readControlEvidence);
	const refresh = new EventTarget();
	const root = element();
	let base = query('other:1');
	const deps = { app: { vault: { on: jest.fn() } } as unknown as App, openTier2: jest.fn(), refreshForReport: jest.fn() };
	const view = buildEvidenceViewFactory(deps, refresh)({ query: { getSerializable: () => base }, viewName: 'Counts today' }, root);
	try {
		view.onload();
		refresh.dispatchEvent(new Event('refresh'));
		await jest.advanceTimersByTimeAsync(5100);
		expect(read).not.toHaveBeenCalled();
		expect(root.textContent).toContain('Close and reopen');
		let complete!: (result: { message: string }) => void;
		read.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
		view.onDataUpdated();
		await jest.advanceTimersByTimeAsync(200);
		base = query('nist:AC-2');
		view.onDataUpdated();
		complete({ message: 'Old verdict' });
		await jest.advanceTimersByTimeAsync(1);
		expect(root.textContent).toBe('Checking evidence and indexing notes…');
		read.mockResolvedValueOnce({ links: [], unconfirmed: false, summary: { curie: 'nist:AC-2', title: 'Green',
			vault_path: 'control.md', coverage_state: 'uncovered', valid_count: 0, full_count: 0, partial_count: 0 } });
		await jest.advanceTimersByTimeAsync(200);
		expect(read).toHaveBeenLastCalledWith(deps, 'nist:AC-2');
		expect(root.textContent).toContain('No evidence links yet. Run “Crosswalker: Evidence: link evidence to a control”');
		refresh.dispatchEvent(new Event('refresh'));
		expect(root.textContent).toBe('Checking evidence and indexing notes…');
		read.mockResolvedValueOnce({ message: 'Indexing is not finished' });
		await jest.advanceTimersByTimeAsync(200);
		expect(root.textContent).toBe('Indexing is not finished');
	} finally {
		view.onunload();
		jest.useRealTimers();
	}
});

it('still renders an unchecked document among counting web links when the vault resolver throws', async () => {
	jest.useFakeTimers();
	const root = element();
	const app = { vault: { on: jest.fn() }, metadataCache: { getFirstLinkpathDest() { throw new Error('not ready'); } } } as unknown as App;
	const deps = { app, openTier2: jest.fn(), refreshForReport: jest.fn() };
	const view = buildEvidenceViewFactory(deps, new EventTarget())({
		query: { getSerializable: () => query('nist:AC-2') }, viewName: 'Counts today',
	}, root);
	const fields = { coverage: 'full', status: 'approved', reviewer: 'Team', reviewDate: '', expiry: '' };
	jest.mocked(readControlEvidence).mockResolvedValueOnce({
		links: [
			{ ...fields, path: 'web.md', object: 'https://example.org/private/document', reason: null },
			{ ...fields, path: 'absent.md', object: '[[Missing]]', reason: 'evidence-missing' },
			{ ...fields, path: 'unchecked.md', object: '[[Policy]]', reason: 'evidence-unchecked' },
		], unconfirmed: false, summary: { curie: 'nist:AC-2', title: 'Green', vault_path: 'control.md',
			coverage_state: 'covered', valid_count: 1, full_count: 1, partial_count: 0,
			web_only_links: [{ vault_path: 'web.md', site: 'example.org' }] },
	});
	try {
		view.onDataUpdated(); // Bases can signal before mounting the component.
		view.onload();
		await jest.advanceTimersByTimeAsync(200);
		expect(root.textContent).toContain('Crosswalker cannot check whether a web page still exists or has changed.');
		expect(root.textContent).toContain('example.org');
		expect(root.textContent).not.toContain('private/document');
		expect(root.textContent).toContain('could not confirm that the evidence document exists');
	} finally {
		view.onunload();
		jest.useRealTimers();
	}
});
