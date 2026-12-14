/** Identical carriers for the unit parsers and real desktop package builder. */
export const classificationCases: { path: string; text: string; role: string; identity?: string }[] = [
	{ path: '_crosswalker/queries/demo/index.md', text: '---\ntitle: Example\n---\n', role: 'query' },
	{ path: 'Cases/LICENSE.md', text: '---\ntitle: License\n---\n', role: 'license' },
	{ path: 'Cases/data.yaml', text: '---\nkind: concept\n---\n', role: 'asset' },
	{ path: 'Cases/release.md', text: '---\nkind: mapping-set\nmapping_set_id: 2026-12-14\n---\n', role: 'mapping-set', identity: '2026-12-14' },
	...Object.entries({
		concept: 'concept-note', 'concept-note': 'concept-note', facet: 'concept-note', hub: 'concept-note',
		'crosswalk-edge': 'crosswalk-edge', 'junction-note': 'junction-note', unknown: 'other',
	}).map(([kind, role]) => ({ path: `Cases/${kind}.md`, text: `---\nkind: ${kind}\n---\n`, role })),
];
