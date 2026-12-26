import { BasesView, type App, type BasesConfigFile, type QueryController } from 'obsidian';
import { parseEvidenceTarget } from '../tier2/evidence-documents';
import { extractTier1Curie } from '../validation/validator';
import { dateProblems, excludingDateProblem } from '../tier2/evidence-coverage';
import { BASELINE_HELP, exclusionHelp, WEB_CAVEAT } from './evidence-report';
import { readControlEvidence, type EvidenceViewDeps } from './evidence-report-command';

const loading = 'Checking evidence and indexing notes…';
const recreate = 'This view needs the original control filter. Recreate it with “Evidence for a control” or use the recorded links table.';

/** Empty Bases results cannot identify the control. Read the live filter, not
 * the first row or a sibling view. Never silently disregard a custom filter. */
export function evidenceControl(base?: BasesConfigFile, name?: string): string | null {
	const view = base?.views?.find(v => v.name === name);
	const filter = base?.filters;
	if (view?.type !== 'crosswalker-evidence' || view.filters || 'limit' in view ||
		!filter || typeof filter === 'string' || !('and' in filter) || filter.and.length !== 2) return null;
	let control: string | null = null;
	let junctions = false;
	for (const clause of filter.and) {
		if (typeof clause !== 'string') return null;
		if (/^\s*kind\s*==\s*"junction-note"\s*$/.test(clause)) junctions = true;
		else control = extractTier1Curie(/^\s*subject_curie\s*==\s*"([^"]+)"\s*$/.exec(clause)?.[1]);
	}
	return junctions ? control : null;
}

type Result = Awaited<ReturnType<typeof readControlEvidence>>;

function noteLink(app: App, cell: HTMLElement, path: string, label: string, title: string) {
	const link = cell.createEl('a', { text: label, href: path, attr: { title } });
	link.addEventListener('click', event => {
		event.preventDefault();
		const file = app.vault.getFileByPath(path);
		if (file) void app.workspace.getLeaf(event.ctrlKey || event.metaKey).openFile(file);
	});
}

function documentLink(app: App, cell: HTMLElement, object: string, source: string, watch: Set<string>) {
	const target = parseEvidenceTarget(object);
	if (target.kind === 'external' && /^https?:\/\//i.test(target.location)) {
		try {
			const url = new URL(target.location);
			cell.createEl('a', { text: url.hostname, href: url.href, attr: { target: '_blank', rel: 'noopener noreferrer' } });
			return;
		} catch { /* A malformed address is not a safe destination. */ }
	}
	if (target.kind === 'vault') {
		const label = target.linkpath.split('/').pop() || target.linkpath;
		try {
			const direct = target.linkpath.replace(/^\/+/, '');
			const file = app.metadataCache.getFirstLinkpathDest(target.linkpath, source)
				?? app.vault.getFileByPath(direct) ?? app.vault.getFileByPath(`${direct}.md`);
			if (file) {
				watch.add(file.path);
				return noteLink(app, cell, file.path, label, file.path);
			}
		} catch { /* An inconclusive lookup must not hide this or other links. */ }
		// Match a restored document even if its short link has no destination yet.
		const path = target.linkpath.includes('/') ? target.linkpath.replace(/^\/+/, '') : `/${target.linkpath}`;
		watch.add(path);
		watch.add(`${path}.md`);
		// Never create an empty, apparently present evidence file on click.
		return noteLink(app, cell, source, label, 'Open the link note to check the document path');
	}
	noteLink(app, cell, source, 'Open link note', 'Check the recorded address');
}

function draw(app: App, root: HTMLElement, result: Result, watch: Set<string>) {
	if (result.message !== undefined) { root.setText(result.message); return; }
	const { summary, links, damaged, unbaselined } = result;
	watch.clear();
	watch.add(summary.vault_path);
	const state = { covered: 'Fully covered', partial: 'Partly covered', uncovered: 'Not covered' }[summary.coverage_state];
	const count = summary.valid_count;
	const time = new Date().toTimeString().slice(0, 5);
	root.empty();
	const headline = root.createEl('strong', { text: `${state}: ${count} of ${links.length} ${links.length === 1 ? 'link' : 'links'} ${count === 1 ? 'counts' : 'count'}. Checked at ${time}.` });
	const checking = headline.createEl('span');
	const caveat = unbaselined ? ` ${unbaselined} counted ${unbaselined === 1 ? 'link has' : 'links have'} no approval baseline.` : '';
	root.createDiv({ text: `${summary.curie} (${summary.title || 'Untitled'}). ${summary.full_count} full, ${summary.partial_count} partial.${caveat}` });
	for (const path of damaged) {
		watch.add(path);
		root.createEl('p', { text: `Coverage may be understated. Could not read ${path}. Check its link properties.` });
	}
	if (!links.length) {
		root.createEl('p', { text: 'No evidence links yet. Run “Crosswalker: Evidence: link evidence to a control” to add one.' });
		return checking;
	}
	if (summary.web_only_links) root.createEl('p', { text: `Coverage relies only on web links. ${WEB_CAVEAT}` });
	const table = root.createEl('table');
	const header = table.createEl('thead').createEl('tr');
	for (const text of ['Document', 'Counts', 'Coverage', 'Status', 'Reviewer', 'Review date', 'Expiry']) header.createEl('th', { text, attr: { scope: 'col' } });
	const body = table.createEl('tbody');
	const label = (text: string) => text ? text[0].toUpperCase() + text.slice(1) : 'Not set';
	for (const link of links) {
		const row = body.createEl('tr');
		watch.add(link.path);
		documentLink(app, row.createEl('td'), link.object, link.path, watch);
		const counts = row.createEl('td');
		if (link.reason) {
			const help = exclusionHelp(link.reason, excludingDateProblem(link.reason, link.reviewDate, link.expiry)).replace(/`/g, '').replace('run the report again', 'refresh this view');
			const expected = link.expected ? ` Expected: ${link.expected}.` : '';
			counts.setText(`No. ${help.split('. ')[0].replace(/\.$/, '')}.${expected}`);
			counts.title = help;
		} else if (Object.keys(dateProblems(link.reviewDate, link.expiry)).length) {
			counts.setText('Yes. A date cannot be used, so it may be out of date.');
			counts.title = 'Write dates like 2026-12-31.';
		} else if (link.outsideVault) {
			counts.setText('Yes. Outside the vault, so not checked.');
			counts.title = 'To let Crosswalker check that a document is present, save a copy in the vault and link to that copy.';
		} else if (link.baseline) {
			counts.setText('Yes. No approval baseline recorded.');
			counts.title = BASELINE_HELP[link.baseline];
		} else counts.createEl('strong', { text: 'Yes' });
		row.createEl('td', { text: label(link.coverage) });
		noteLink(app, row.createEl('td'), link.path, link.status || 'Not set', 'Open the evidence link note');
		row.createEl('td', { text: link.reviewer || 'Not set' });
		for (const date of [link.reviewDate, link.expiry]) {
			const text = date.replace(/^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.000)?Z$/, '$1');
			row.createEl('td', { text: text || 'Not set', attr: { title: date } });
		}
	}
	return checking;
}

/** Define the Bases subclass only when the host actually instantiates it.
 * Older Obsidian versions without Bases must still be able to load the plugin. */
export function buildEvidenceViewFactory(deps: EvidenceViewDeps, refresh: EventTarget) {
	return (controller: unknown, container: HTMLElement) => {
		const host = controller as QueryController & { query?: { getSerializable?(): BasesConfigFile }; viewName?: string };
		class EvidenceView extends BasesView {
			type = 'crosswalker-evidence';
			private root?: HTMLElement;
			private ready = false;
			private revision = 0;
			private timer?: number;
			private reading = false;
			private control?: string | null;
			private boundary?: number;
			private watch = new Set<string>();
			private checking?: HTMLElement;
			constructor() { super(host); }

			onload() {
				container.empty();
				this.root = container.createDiv({ cls: 'crosswalker-control-evidence', text: loading });
				const update = () => { if (this.ready) this.schedule(); };
				const { vault, metadataCache, workspace } = deps.app;
				const watched = (path: string) => this.watch.has(path) || this.watch.has(`/${path.slice(path.lastIndexOf('/') + 1)}`);
				const changed = ({ path }: { path: string }) => { if (watched(path)) update(); };
				this.registerEvent(vault.on('create', changed));
				this.registerEvent(vault.on('delete', changed));
				this.registerEvent(vault.on('rename', (file, old) => { if (watched(old) || watched(file.path)) update(); }));
				this.registerEvent(metadataCache.on('changed', (file, _data, cache) => {
					const fm = cache.frontmatter;
					if (watched(file.path) || (this.control && (fm?.curie === this.control || fm?.subject_curie === this.control))) update();
				}));
				this.registerEvent(workspace.on('active-leaf-change', leaf => {
					if (leaf?.view.containerEl.contains(container)) update();
				}));
				refresh.addEventListener('refresh', update);
				this.register(() => refresh.removeEventListener('refresh', update));
				if (this.ready) this.onDataUpdated();
				else this.timer = window.setTimeout(() => {
					this.root?.setText("Obsidian has not sent this query's results yet. Close and reopen the query.");
				}, 5000);
			}

			onunload() {
				this.revision++;
				window.clearTimeout(this.timer);
				window.clearTimeout(this.boundary);
				this.root?.remove();
				this.root = undefined;
				this.ready = false;
				this.control = undefined;
			}

			onDataUpdated() {
				// Only this signal establishes that the shared controller has switched
				// queries. It can precede onload; a timeout is never a substitute.
				this.ready = true;
				if (!this.root) return;
				// Bases can publish the same query again for unrelated vault changes.
				// Metadata events above cover edits and new links for the current control.
				let control: string | null;
				try { control = evidenceControl(host.query?.getSerializable?.(), host.viewName ?? this.config.name); }
				catch { control = null; }
				if (control === this.control) return;
				this.control = control;
				this.watch.clear();
				this.checking = undefined;
				this.root.setText(loading);
				this.schedule();
			}

			private wakeAt(at: number) {
				// Browser timers overflow after about 25 days. Re-arm long waits
				// without projecting again until the coverage clock actually changes.
				const delay = at - Date.now();
				if (delay <= 0) this.schedule();
				else this.boundary = window.setTimeout(() => this.wakeAt(at), Math.min(delay, 2_147_483_647));
			}

			private schedule() {
				this.revision++;
				this.checking?.setText(' Checking again…');
				window.clearTimeout(this.boundary);
				window.clearTimeout(this.timer);
				this.timer = window.setTimeout(() => {
					this.timer = undefined;
					void this.render();
				}, 150);
			}

			private async render() {
				if (this.reading || !this.root || !this.ready) return;
				const revision = this.revision;
				this.reading = true;
				try {
					const control = this.control;
					if (!control) { this.root.setText(recreate); return; }
					const result = await readControlEvidence(deps, control);
					if (revision !== this.revision) return;
					this.checking = draw(deps.app, this.root, result, this.watch);
					if ('nextCheck' in result && result.nextCheck !== null) this.wakeAt(result.nextCheck);
				} catch {
					if (revision === this.revision) this.root.setText('Could not check the evidence. Check the saved query and reopen it.');
				} finally {
					this.reading = false;
					if (revision !== this.revision && this.timer === undefined) void this.render();
				}
			}
		}
		return new EvidenceView();
	};
}
