import type { App } from 'obsidian';
import { plural } from '../utils/plural';
import { familyHelp, type FamilyFilter, type FamilyResult } from './mapping-families';

const PAGE_SIZE = 100;

export function familySummary(filter: FamilyFilter, { rows, negated, groups }: FamilyResult) {
	const family = groups.find(g => g.id === filter.family)?.label ?? (filter.family || 'All families');
	const sources = new Set(rows.map(row => row.source.id)).size;
	const targets = new Set(rows.map(row => row.target.id)).size;
	return {
		heading: `${filter.side === 'source' ? 'Source' : 'Target'}: ${family}`,
		totals: `${plural(rows.length, 'mapping')}, ${plural(sources, 'source control')}, ${plural(targets, 'target control')}`,
		excluded: `${plural(negated.length, 'negated mapping')} excluded from totals.`,
	};
}

export function familyTable(list: FamilyResult['rows'], denied: boolean) {
	const reviews = list.some(row => row.review);
	function control({ id, path, title }: typeof list[number]['source']) {
		const text = title && title !== id ? `${id} ${title}` : id;
		return { text: path ? text : `${text} (no note found, or more than one)`, path };
	}
	return {
		headers: ['Source control', denied ? 'Denied relationship' : 'Relationship', 'Target control', 'Confidence', ...(reviews ? ['Review'] : [])],
		cells: (row: typeof list[number]): { text: string; path?: string }[] => [
			control(row.source), { text: row.relationship }, control(row.target), { text: row.confidence || 'Unscored' },
			...(reviews ? [{ text: row.review || 'Not recorded' }] : []),
		],
	};
}

export function renderFamilyMappings(app: App, root: HTMLElement, filter: FamilyFilter, result: FamilyResult, state = { offset: 0, denied: false }): void {
	root.empty();
	if (result.message) root.createEl('p', { text: result.message, attr: { role: 'status' } });
	const { rows, negated, groups } = result;
	if (!rows.length && !negated.length && !groups.length) {
		if (result.duplicates) root.createEl('p', { text: familyHelp(result) });
		return;
	}
	const { heading, totals, excluded } = familySummary(filter, result);
	root.createEl('strong', { text: heading });
	root.createEl('p', { text: totals });
	const controls = root.createDiv({ cls: 'crosswalker-family-controls' });
	controls.createSpan({ text: excluded });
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
		const { headers, cells } = familyTable(list, denied);
		for (const text of headers) header.createEl('th', { text, attr: { scope: 'col' } });
		const body = table.createEl('tbody');
		for (const row of list.slice(offset, offset + PAGE_SIZE)) {
			const tr = body.createEl('tr');
			for (const { text, path } of cells(row)) {
				const cell = tr.createEl('td');
				if (!path) { cell.setText(text); continue; }
				const link = cell.createEl('a', { text, attr: { href: path } });
				link.onclick = event => {
					event.preventDefault();
					void app.workspace.openLinkText(path, '', event.ctrlKey || event.metaKey);
				};
			}
		}
	}
	if (toggle) toggle.onclick = () => {
		state.denied = !state.denied;
		toggle.setText(toggleLabel());
		draw(0);
	};
	draw(state.offset);
}
