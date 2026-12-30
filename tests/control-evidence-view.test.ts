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

it('waits for its own results, discards superseded reads and keeps the answer marked during refresh', async () => {
	jest.useFakeTimers();
	const read = jest.mocked(readControlEvidence);
	const refresh = new EventTarget();
	const root = element();
	let base = query('other:1');
	const deps = { app: { vault: { on: jest.fn() }, workspace: { on: jest.fn() }, metadataCache: { on: jest.fn() } } as unknown as App, openTier2: jest.fn(), refreshForReport: jest.fn() };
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
		read.mockResolvedValueOnce({ links: [], damaged: [], nextCheck: null, unbaselined: 0, summary: { curie: 'nist:AC-2', title: 'Green',
			vault_path: 'control.md', coverage_state: 'uncovered', valid_count: 0, full_count: 0, partial_count: 0 } });
		await jest.advanceTimersByTimeAsync(200);
		expect(read).toHaveBeenLastCalledWith(deps, 'nist:AC-2');
		expect(root.textContent).toContain('No evidence links yet. Run “Crosswalker: Evidence: link evidence to a control”');
		refresh.dispatchEvent(new Event('refresh'));
		expect(root.textContent).toContain('Checking again…');
		expect(root.textContent).toContain('No evidence links yet');
		read.mockResolvedValueOnce({ message: 'Indexing is not finished' });
		await jest.advanceTimersByTimeAsync(200);
		expect(root.textContent).toBe('Indexing is not finished');
	} finally {
		view.onunload();
		jest.useRealTimers();
	}
});

it('shows the report caveats, expected paths and raw status even if navigation lookup throws', async () => {
	jest.useFakeTimers();
	const root = element();
	const app = { vault: { on: jest.fn() }, workspace: { on: jest.fn() }, metadataCache: { on: jest.fn(), getFirstLinkpathDest() { throw new Error('not ready'); } } } as unknown as App;
	const deps = { app, openTier2: jest.fn(), refreshForReport: jest.fn() };
	const view = buildEvidenceViewFactory(deps, new EventTarget())({
		query: { getSerializable: () => query('nist:AC-2') }, viewName: 'Counts today',
	}, root);
	const fields = { baseline: null, expected: undefined, coverage: 'full', status: 'approved', reviewer: 'Team', reviewDate: '', expiry: '' };
	jest.mocked(readControlEvidence).mockResolvedValueOnce({
		links: [
			{ ...fields, baseline: 'unrecorded', path: 'web.md', object: 'https://example.org/private/document', reason: null },
			{ ...fields, status: 'Approved', expected: 'Policies/Missing', path: 'absent.md', object: '[[Missing]]', reason: 'evidence-missing' },
			{ ...fields, status: 'in_review', path: 'unchecked.md', object: '[[Policy]]', reason: 'evidence-unchecked' },
		], damaged: ['broken.md'], nextCheck: null, unbaselined: 1, summary: { curie: 'nist:AC-2', title: 'Green', vault_path: 'control.md',
			coverage_state: 'covered', valid_count: 1, full_count: 1, partial_count: 0,
			web_only_links: [{ vault_path: 'web.md', site: 'example.org' }] },
	});
	try {
		view.onDataUpdated(); // Bases can signal before mounting the component.
		view.onload();
		await jest.advanceTimersByTimeAsync(200);
		expect(root.textContent).toContain('Crosswalker cannot check whether a web page still exists or has changed.');
		expect(root.textContent).toMatch(/^Fully covered: 1 of 3 links counts\. Checked at \d\d:\d\d/);
		expect(root.textContent).toContain('1 counted link has no approval baseline');
		expect(root.textContent).toMatch(/Coverage may be understated.*broken.md/);
		const rows = root.querySelectorAll('tbody tr');
		expect(rows[0].children[1].textContent).toBe('Yes. No approval baseline recorded.');
		expect(rows[0].children[1].getAttribute('title')).toContain('Re-approve this link');
		expect(rows[1].children[1].textContent).toContain('Expected: Policies/Missing');
		expect(rows[1].children[3].textContent).toBe('Approved');
		expect(rows[2].children[3].textContent).toBe('in_review');
		expect(rows[2].children[1].getAttribute('title')).toContain('refresh this view');
		expect(root.textContent).toContain('example.org');
		expect(root.textContent).not.toContain('private/document');
		expect(root.textContent).toContain('could not confirm that the evidence document exists');
	} finally {
		view.onunload();
		jest.useRealTimers();
	}
});

it('rechecks at the supplied deadline, on activation and on relevant edits, not unrelated churn', async () => {
	jest.useFakeTimers();
	const root = element();
	const events = new Map<string, (...args: unknown[]) => void>();
	const on = (event: string, fn: (...args: unknown[]) => void) => events.set(event, fn);
	const app = { vault: { on }, workspace: { on }, metadataCache: { on, getFirstLinkpathDest: () => ({ path: 'docs/Policy.md' }) } } as unknown as App;
	const view = buildEvidenceViewFactory({ app, openTier2: jest.fn(), refreshForReport: jest.fn() }, new EventTarget())({
		query: { getSerializable: () => query('nist:AC-2') }, viewName: 'Counts today',
	}, root);
	const read = jest.mocked(readControlEvidence).mockReset();
	const link = { path: 'link.md', object: '[[Policy]]', status: 'approved', coverage: 'full', reviewer: '', reviewDate: '',
		expiry: new Date(Date.now() + 4000).toISOString(), baseline: null, expected: undefined };
	const summary = { curie: 'nist:AC-2', title: 'Green', vault_path: 'control.md', partial_count: 0 };
	const sourcePath = '_crosswalker/import-sets/iset-abc123/source-columns.json';
	read.mockResolvedValueOnce({ links: [{ ...link, reason: null }], nextCheck: Date.now() + 5000, damaged: [], unbaselined: 0,
		summary: { ...summary, coverage_state: 'covered', valid_count: 1, full_count: 1 } });
	read.mockResolvedValue({ links: [{ ...link, reason: 'expired' }], sourcePath, sourceWarning: 'Controls no longer in the source may still be counted.', nextCheck: Date.now() + 60_000, damaged: [], unbaselined: 0,
		summary: { ...summary, coverage_state: 'uncovered', valid_count: 0, full_count: 0 } });
	try {
		view.onload(); view.onDataUpdated();
		await jest.advanceTimersByTimeAsync(200);
		for (let i = 0; i < 30; i++) {
			events.get('create')!({ path: i % 2 ? `Other/${i}.md` : 'Other/control.md' });
			view.onDataUpdated();
			await jest.advanceTimersByTimeAsync(100);
		}
		expect(root.textContent).toMatch(/^Fully covered: .*Checked at \d\d:\d\d/);
		expect(root.textContent).not.toContain('Checking');
		expect(read).toHaveBeenCalledTimes(1);
		await jest.advanceTimersByTimeAsync(2000);
		expect(read).toHaveBeenCalledTimes(2);
		expect(root.textContent).toContain('past its expiry date');
		events.get('active-leaf-change')!({ view: { containerEl: root } });
		await jest.advanceTimersByTimeAsync(200);
		events.get('changed')!({ path: 'control.md' }, '', {});
		await jest.advanceTimersByTimeAsync(200);
		events.get('delete')!({ path: 'docs/Policy.md' });
		await jest.advanceTimersByTimeAsync(200);
		expect(read).toHaveBeenCalledTimes(5);
		expect(root.textContent).toContain('Controls no longer in the source may still be counted.');
		// No note needs to change when a clean run resolves a previous warning.
		read.mockResolvedValueOnce({ sourcePath, links: [], damaged: [], unbaselined: 0, nextCheck: null,
			summary: { ...summary, coverage_state: 'uncovered', valid_count: 0, full_count: 0 } });
		events.get('modify')!({ path: sourcePath });
		await jest.advanceTimersByTimeAsync(200);
		expect(read).toHaveBeenCalledTimes(6);
		expect(root.textContent).not.toContain('Controls no longer in the source');
	} finally {
		view.onunload();
		expect(jest.getTimerCount()).toBe(0);
		jest.useRealTimers();
	}
});
