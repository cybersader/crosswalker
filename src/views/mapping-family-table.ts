import type { App } from 'obsidian';
import { plural } from '../utils/plural';
import { familyHelp, type FamilyFilter, type FamilyResult } from './mapping-families';

const PAGE_SIZE = 100;

export function renderFamilyMappings(app: App, root: HTMLElement, filter: FamilyFilter, result: FamilyResult, state = { offset: 0, denied: false }): void {
	root.empty();
	if (result.message) root.createEl('p', { text: result.message, attr: { role: 'status' } });
	const { rows, negated, groups } = result;
	if (!rows.length && !negated.length && !groups.length) {
		if (result.duplicates) root.createEl('p', { text: familyHelp(result) });
		return;
	}
	const family = groups.find(g => g.id === filter.family)?.label ?? (filter.family || 'All families');
	root.createEl('strong', { text: `${filter.side === 'source' ? 'Source' : 'Target'}: ${family}` });
	const sources = new Set(rows.map(row => row.source.id)).size;
	const targets = new Set(rows.map(row => row.target.id)).size;
	root.createEl('p', { text: `${plural(rows.length, 'mapping')}, ${plural(sources, 'source control')}, ${plural(targets, 'target control')}` });
	const controls = root.createDiv({ cls: 'crosswalker-family-controls' });
	controls.createSpan({ text: `${plural(negated.length, 'negated mapping')} excluded from totals.` });
	const toggleLabel = () => state.denied ? 'Back to included mappings' : 'Show negated mappings';
	const toggle = negated.length || state.denied ? controls.createEl('button', { text: toggleLabel() }) : undefined;
	const page = root.createDiv();
	root.createEl('p', { text: familyHelp(result) });
	root.createEl('p', { text: 'The count in the Bases toolbar is the number of mapping notes in the whole set, not the rows below. A set stored as a table shows 0 there.' });
	function draw(offset: number) {
		page.empty();
		const { denied } = state;
		const list = denied ? negated : rows;
		state.offset = offset = Math.min(offset, Math.max(0, Math.ceil(list.length / PAGE_SIZE) - 1) * PAGE_SIZE);
		if (!list.length) return;
		if (denied) page.createEl('p', { text: 'Negated mappings only. Each row denies the relationship shown.' });
		if (list.length > PAGE_SIZE) {
			const nav = page.createDiv({ cls: 'crosswalker-family-controls' });
			nav.createSpan({ text: `Rows ${offset + 1} to ${Math.min(offset + PAGE_SIZE, list.length)} of ${list.length} (${PAGE_SIZE} per page)` });
			const previous = nav.createEl('button', { text: 'Previous' });
			const next = nav.createEl('button', { text: 'Next' });
			previous.disabled = offset === 0;
			next.disabled = offset + PAGE_SIZE >= list.length;
			previous.onclick = () => draw(offset - PAGE_SIZE);
			next.onclick = () => draw(offset + PAGE_SIZE);
		}
		const table = page.createEl('table');
		const header = table.createEl('thead').createEl('tr');
		const reviews = list.some(row => row.review);
		for (const text of ['Source control', denied ? 'Denied relationship' : 'Relationship', 'Target control', 'Confidence', ...(reviews ? ['Review'] : [])]) {
			header.createEl('th', { text, attr: { scope: 'col' } });
		}
		const body = table.createEl('tbody');
		for (const row of list.slice(offset, offset + PAGE_SIZE)) {
			const tr = body.createEl('tr');
			const control = ({ id, path, title }: typeof row.source) => {
				const cell = tr.createEl('td');
				const text = title && title !== id ? `${id} ${title}` : id;
				if (!path) {
					cell.setText(`${text} (no note found, or more than one)`);
					return;
				}
				const link = cell.createEl('a', { text, attr: { href: path } });
				link.onclick = event => {
					event.preventDefault();
					void app.workspace.openLinkText(path, '', event.ctrlKey || event.metaKey);
				};
			};
			control(row.source);
			tr.createEl('td', { text: row.relationship });
			control(row.target);
			tr.createEl('td', { text: row.confidence || 'Unscored' });
			if (reviews) tr.createEl('td', { text: row.review || 'Not recorded' });
		}
	}
	if (toggle) toggle.onclick = () => {
		state.denied = !state.denied;
		toggle.setText(toggleLabel());
		draw(0);
	};
	draw(state.offset);
}
