import { BasesView, type App, type BasesConfigFile, type QueryController } from 'obsidian';
import { parseEvidenceTarget } from '../tier2/evidence-documents';
import { extractTier1Curie } from '../validation/validator';
import { REASON_HELP, WEB_CAVEAT } from './evidence-report';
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

function documentLink(app: App, cell: HTMLElement, object: string, source: string) {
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
			if (file) return noteLink(app, cell, file.path, label, file.path);
		} catch { /* An inconclusive lookup must not hide this or other links. */ }
		// Never create an empty, apparently present evidence file on click.
		return noteLink(app, cell, source, label, 'Open the link note to check the document path');
	}
	noteLink(app, cell, source, 'Open link note', 'Check the recorded address');
}

function draw(app: App, root: HTMLElement, result: Result) {
	if ('message' in result) { root.setText(result.message); return; }
	const { summary, links } = result;
	const state = { covered: 'Fully covered', partial: 'Partially covered', uncovered: 'No valid evidence' }[summary.coverage_state];
	const count = summary.valid_count;
	root.empty();
	root.createEl('strong', { text: `${summary.curie} (${summary.title || 'Untitled'}). ${state}: ${count} of ${links.length} ${links.length === 1 ? 'link' : 'links'} ${count === 1 ? 'counts' : 'count'} (${summary.full_count} full, ${summary.partial_count} partial).` });
	if (!links.length) {
		root.createEl('p', { text: 'No evidence links yet. Run “Crosswalker: Evidence: link evidence to a control” to add one.' });
		return;
	}
	if (summary.web_only_links) root.createEl('p', { text: `Coverage relies only on web links. ${WEB_CAVEAT}` });
	const table = root.createEl('table');
	const header = table.createEl('thead').createEl('tr');
	for (const text of ['Document', 'Counts', 'Coverage', 'Status', 'Reviewer', 'Review date', 'Expiry']) header.createEl('th', { text, attr: { scope: 'col' } });
	const body = table.createEl('tbody');
	const label = (text: string) => text ? text[0].toUpperCase() + text.slice(1) : 'Not set';
	for (const link of links) {
		const row = body.createEl('tr');
		documentLink(app, row.createEl('td'), link.object, link.path);
		const counts = row.createEl('td');
		if (link.reason) {
			const help = REASON_HELP[link.reason].replace(/`/g, '');
			counts.setText(`No. ${help.split('. ')[0].replace(/\.$/, '')}.`);
			counts.title = help;
		} else counts.createEl('strong', { text: 'Yes' });
		row.createEl('td', { text: label(link.coverage) });
		noteLink(app, row.createEl('td'), link.path, label(link.status), 'Open the evidence link note');
		row.createEl('td', { text: link.reviewer || 'Not set' });
		for (const date of [link.reviewDate, link.expiry]) {
			const text = date.replace(/^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.000)?Z$/, '$1');
			row.createEl('td', { text: text || 'Not set', attr: { title: date } });
		}
	}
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
			constructor() { super(host); }

			onload() {
				container.empty();
				this.root = container.createDiv({ cls: 'crosswalker-control-evidence', text: loading });
				const update = () => { if (this.ready) this.schedule(); };
				// A document can disappear without changing any matching link note.
				this.registerEvent(deps.app.vault.on('create', update));
				this.registerEvent(deps.app.vault.on('delete', update));
				this.registerEvent(deps.app.vault.on('rename', update));
				refresh.addEventListener('refresh', update);
				this.register(() => refresh.removeEventListener('refresh', update));
				if (this.ready) this.schedule();
				else this.timer = window.setTimeout(() => {
					this.root?.setText("Obsidian has not sent this query's results yet. Close and reopen the query.");
				}, 5000);
			}

			onunload() {
				this.revision++;
				window.clearTimeout(this.timer);
				this.root?.remove();
				this.root = undefined;
				this.ready = false;
			}

			onDataUpdated() {
				// Only this signal establishes that the shared controller has switched
				// queries. It can precede onload; a timeout is never a substitute.
				this.ready = true;
				if (this.root) this.schedule();
			}

			private schedule() {
				this.revision++;
				this.root?.setText(loading);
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
					const control = evidenceControl(host.query?.getSerializable?.(), host.viewName ?? this.config.name);
					if (!control) { this.root.setText(recreate); return; }
					const result = await readControlEvidence(deps, control);
					if (revision === this.revision) draw(deps.app, this.root, result);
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
