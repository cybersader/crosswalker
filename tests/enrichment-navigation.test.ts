import { enrich, type EnrichNote } from '../src/generation/enrich';

const note = (path: string, curie: string, parent?: string): EnrichNote => ({
	path, curie, frontmatter: parent ? { parent: `[[${parent}]]` } : {}, facets: [],
});
const writeSet = (notes: EnrichNote[]) => new Set(notes.map((n) => n.path));

describe('enrichment navigation resolves duplicate basenames within the final import', () => {
	it('qualifies duplicate child names while keeping unique child output unchanged', () => {
		const notes = [
			note('F/P.md', 'test:P'), note('F/A/X.md', 'test:a', 'P'),
			note('F/B/X.md', 'test:b', 'P'), note('F/C/Y.md', 'test:c', 'P'),
		];
		const result = enrich(notes, { writeSet: writeSet(notes), ontology: 'test', config: { children_lists: true } });
		expect(result.childrenByPath.get('F/P.md')).toEqual(['[[F/A/X|X]]', '[[F/B/X|X]]', '[[Y]]']);
	});

	it('counts synthetic indexes, never links a GV hub to itself, and distinguishes WR indexes', () => {
		const notes = [
			note('F/GV/GV/GV.md', 'test:GV'), note('F/GV/GV.OC/GV.OC.md', 'test:GV.OC'),
			note('F/WR-a/WR/X.md', 'test:X'), note('F/WR-b/WR/Y.md', 'test:Y'),
		];
		const run = (batch: EnrichNote[]) => enrich(batch, {
			writeSet: writeSet(batch), ontology: 'test', rootFolder: 'F', config: { level_hubs: 'notes', children_lists: true },
		});
		const result = run(notes);
		const gv = result.levelHubs.notes.find((hub) => hub.path === 'F/GV/GV.md')!;
		expect(gv.frontmatter.children).toEqual(['[[F/GV/GV/GV|GV]]', '[[GV.OC]]']);
		expect(gv.childrenLinks).toEqual(gv.frontmatter.children);
		expect(gv.body).toContain('- [[F/GV/GV/GV|GV]]');
		expect(gv.body).not.toContain('[[GV]]');
		for (const branch of ['WR-a', 'WR-b']) {
			const hub = result.levelHubs.notes.find((h) => h.path === `F/${branch}/${branch}.md`)!;
			expect(hub.childrenLinks).toEqual([`[[F/${branch}/WR/WR|WR]]`]);
		}
		expect(run([...notes].reverse())).toEqual(result);
	});

	it('qualifies facet membership and root facet links when a facet hub shares a concept basename', () => {
		const notes = [note('F/Hub/Hub.md', 'test:A'), note('F/Other.md', 'test:B')];
		for (const n of notes) n.facets = [{ namespace: 'tactic', value: 'Hub' }];
		const result = enrich(notes, {
			writeSet: writeSet(notes), ontology: 'test', rootFolder: 'F',
			config: { facet_notes: 'notes', level_hubs: 'notes' },
		});
		expect(result.hubs[0].frontmatter.members).toEqual(['[[F/Hub/Hub|Hub]]', '[[Other]]']);
		const root = result.levelHubs.notes.find((hub) => hub.path === 'F/F.md')!;
		expect(root.facetLinks).toEqual(['[[F/Hub|Hub]]']);
		expect(root.body).toContain('- [[F/Hub|Hub]]');
	});

	it('keeps unique parent basenames shortened to bare wikilinks for rows and implied concepts', () => {
		const notes: EnrichNote[] = [{
			path: 'F/DomainA/CatA/Item1.md',
			curie: 'test:Item1',
			frontmatter: {},
			facets: [],
			layoutValues: [
				{ level: 'domain', value: 'DomainA', identity: 'DomainA' },
				{ level: 'category', value: 'CatA', identity: 'CatA' },
			],
		}];
		const result = enrich(notes, {
			writeSet: writeSet(notes),
			ontology: 'test',
			rootFolder: 'F',
			config: { children_lists: true, parent_links: true },
		});
		expect(result.parentByPath.get('F/DomainA/CatA/Item1.md')).toEqual({
			curie: 'test:CatA',
			label: 'CatA',
			link: '[[CatA]]',
		});
		const domain = result.impliedConcepts.find((hub) => hub.path === 'F/DomainA/DomainA.md')!;
		const category = result.impliedConcepts.find((hub) => hub.path === 'F/DomainA/CatA/CatA.md')!;
		expect(domain.frontmatter.children).toEqual(['[[CatA]]']);
		expect(category.frontmatter.parent).toBe('[[DomainA]]');
		expect(category.frontmatter.parent_curie).toBe('test:DomainA');
		expect(category.frontmatter.children).toEqual(['[[Item1]]']);
	});

	it('qualifies colliding parent basenames consistently across parent and children links', () => {
		const notes: EnrichNote[] = [
			{
				path: 'F/DirA/Shared/LeafA.md',
				curie: 'test:LeafA',
				frontmatter: {},
				facets: [],
				layoutValues: [
					{ level: 'dir', value: 'DirA', identity: 'DirA' },
					{ level: 'group', value: 'Shared', identity: 'DirA-Shared' },
				],
			},
			{
				path: 'F/DirA/Shared/SubA/ItemA.md',
				curie: 'test:ItemA',
				frontmatter: {},
				facets: [],
				layoutValues: [
					{ level: 'dir', value: 'DirA', identity: 'DirA' },
					{ level: 'group', value: 'Shared', identity: 'DirA-Shared' },
					{ level: 'sub', value: 'SubA', identity: 'SubA' },
				],
			},
			{
				path: 'F/DirB/Shared/LeafB.md',
				curie: 'test:LeafB',
				frontmatter: {},
				facets: [],
				layoutValues: [
					{ level: 'dir', value: 'DirB', identity: 'DirB' },
					{ level: 'group', value: 'Shared', identity: 'DirB-Shared' },
				],
			},
			{
				path: 'F/DirB/Shared/SubB/ItemB.md',
				curie: 'test:ItemB',
				frontmatter: {},
				facets: [],
				layoutValues: [
					{ level: 'dir', value: 'DirB', identity: 'DirB' },
					{ level: 'group', value: 'Shared', identity: 'DirB-Shared' },
					{ level: 'sub', value: 'SubB', identity: 'SubB' },
				],
			},
		];
		const run = (batch: EnrichNote[]) => enrich(batch, {
			writeSet: writeSet(batch),
			ontology: 'test',
			rootFolder: 'F',
			config: { children_lists: true, parent_links: true },
		});
		const result = run(notes);

		expect(result.parentByPath.get('F/DirA/Shared/LeafA.md')).toEqual({
			curie: 'test:DirA-Shared',
			label: 'Shared',
			link: '[[F/DirA/Shared/Shared|Shared]]',
		});
		expect(result.parentByPath.get('F/DirB/Shared/LeafB.md')).toEqual({
			curie: 'test:DirB-Shared',
			label: 'Shared',
			link: '[[F/DirB/Shared/Shared|Shared]]',
		});
		expect(result.parentByPath.get('F/DirA/Shared/SubA/ItemA.md')?.link).toBe('[[SubA]]');
		expect(result.parentByPath.get('F/DirB/Shared/SubB/ItemB.md')?.link).toBe('[[SubB]]');

		const dirA = result.impliedConcepts.find((hub) => hub.path === 'F/DirA/DirA.md')!;
		const dirB = result.impliedConcepts.find((hub) => hub.path === 'F/DirB/DirB.md')!;
		const sharedA = result.impliedConcepts.find((hub) => hub.path === 'F/DirA/Shared/Shared.md')!;
		const sharedB = result.impliedConcepts.find((hub) => hub.path === 'F/DirB/Shared/Shared.md')!;
		const subA = result.impliedConcepts.find((hub) => hub.path === 'F/DirA/Shared/SubA/SubA.md')!;
		const subB = result.impliedConcepts.find((hub) => hub.path === 'F/DirB/Shared/SubB/SubB.md')!;

		expect(dirA.frontmatter.children).toEqual(['[[F/DirA/Shared/Shared|Shared]]']);
		expect(dirB.frontmatter.children).toEqual(['[[F/DirB/Shared/Shared|Shared]]']);
		expect(sharedA.frontmatter.parent).toBe('[[DirA]]');
		expect(sharedB.frontmatter.parent).toBe('[[DirB]]');
		expect(subA.frontmatter.parent).toBe('[[F/DirA/Shared/Shared|Shared]]');
		expect(subA.frontmatter.parent_curie).toBe('test:DirA-Shared');
		expect(subB.frontmatter.parent).toBe('[[F/DirB/Shared/Shared|Shared]]');
		expect(subB.frontmatter.parent_curie).toBe('test:DirB-Shared');

		expect(run([...notes].reverse())).toEqual(result);
	});

	it('qualifies colliding hosted parent folders and resolves each folder to its own host', () => {
		const notes: EnrichNote[] = [
			{
				path: 'F/DirA/Shared/Shared.md',
				curie: 'test:DirA-Shared',
				frontmatter: {},
				facets: [],
				layoutValues: [
					{ level: 'dir', value: 'DirA', identity: 'DirA' },
					{ level: 'group', value: 'Shared' },
				],
			},
			{
				path: 'F/DirA/Shared/ChildA.md',
				curie: 'test:ChildA',
				frontmatter: {},
				facets: [],
				layoutValues: [
					{ level: 'dir', value: 'DirA', identity: 'DirA' },
					{ level: 'group', value: 'Shared' },
				],
			},
			{
				path: 'F/DirB/Shared/Shared.md',
				curie: 'test:DirB-Shared',
				frontmatter: {},
				facets: [],
				layoutValues: [
					{ level: 'dir', value: 'DirB', identity: 'DirB' },
					{ level: 'group', value: 'Shared' },
				],
			},
			{
				path: 'F/DirB/Shared/ChildB.md',
				curie: 'test:ChildB',
				frontmatter: {},
				facets: [],
				layoutValues: [
					{ level: 'dir', value: 'DirB', identity: 'DirB' },
					{ level: 'group', value: 'Shared' },
				],
			},
		];
		const result = enrich(notes, {
			writeSet: writeSet(notes),
			ontology: 'test',
			rootFolder: 'F',
			config: { children_lists: true, parent_links: true },
		});
		expect(result.parentByPath.get('F/DirA/Shared/ChildA.md')).toEqual({
			curie: 'test:DirA-Shared',
			label: 'Shared',
			link: '[[F/DirA/Shared/Shared|Shared]]',
		});
		expect(result.parentByPath.get('F/DirB/Shared/ChildB.md')).toEqual({
			curie: 'test:DirB-Shared',
			label: 'Shared',
			link: '[[F/DirB/Shared/Shared|Shared]]',
		});
		expect(result.childrenByPath.get('F/DirA/Shared/Shared.md')).toEqual(['[[ChildA]]']);
		expect(result.childrenByPath.get('F/DirB/Shared/Shared.md')).toEqual(['[[ChildB]]']);
	});
});

describe('re-import parent reader resolves parent_curie and full path targets accurately', () => {
	it('resolves path-qualified parent links without falling back to first-match basename', () => {
		const notes: EnrichNote[] = [
			note('F/DirA/Parent.md', 'test:a-parent'),
			note('F/DirB/Parent.md', 'test:b-parent'),
			{ path: 'F/DirA/ChildA.md', curie: 'test:a-child', frontmatter: { parent: '[[F/DirA/Parent|Parent]]' }, facets: [] },
			{ path: 'F/DirB/ChildB.md', curie: 'test:b-child', frontmatter: { parent: '[[F/DirB/Parent.md|Parent]]' }, facets: [] },
		];
		const result = enrich(notes, {
			writeSet: writeSet(notes),
			ontology: 'test',
			rootFolder: 'F',
			config: { children_lists: true },
		});
		expect(result.childrenByPath.get('F/DirA/Parent.md')).toEqual(['[[ChildA]]']);
		expect(result.childrenByPath.get('F/DirB/Parent.md')).toEqual(['[[ChildB]]']);
	});

	it('uses parent_curie as primary authority even when parent basenames collide or links disagree', () => {
		const notes: EnrichNote[] = [
			note('F/DirA/Parent.md', 'test:a-parent'),
			note('F/DirB/Parent.md', 'test:b-parent'),
			{
				path: 'F/DirB/ChildB.md',
				curie: 'test:b-child',
				frontmatter: { parent: '[[Parent]]', parent_curie: 'test:b-parent' },
				facets: [],
			},
			{
				path: 'F/DirA/ChildA.md',
				curie: 'test:a-child',
				frontmatter: { parent: '[[F/DirB/Parent|Parent]]', parent_curie: 'test:a-parent' },
				facets: [],
			},
		];
		const result = enrich(notes, {
			writeSet: writeSet(notes),
			ontology: 'test',
			rootFolder: 'F',
			config: { children_lists: true },
		});
		expect(result.childrenByPath.get('F/DirA/Parent.md')).toEqual(['[[ChildA]]']);
		expect(result.childrenByPath.get('F/DirB/Parent.md')).toEqual(['[[ChildB]]']);
	});

	it('refuses ambiguous bare parent links, mismatched path-qualified links, and unresolved parent_curie', () => {
		const notes: EnrichNote[] = [
			note('F/DirA/Parent.md', 'test:a-parent'),
			note('F/DirB/Parent.md', 'test:b-parent'),
			{ path: 'F/DirC/Ambiguous.md', curie: 'test:c1', frontmatter: { parent: '[[Parent]]' }, facets: [] },
			{ path: 'F/DirC/MissingPath.md', curie: 'test:c2', frontmatter: { parent: '[[F/Missing/Parent|Parent]]' }, facets: [] },
			{
				path: 'F/DirC/MissingCurie.md',
				curie: 'test:c3',
				frontmatter: { parent: '[[F/DirA/Parent|Parent]]', parent_curie: 'test:missing' },
				facets: [],
			},
		];
		const result = enrich(notes, {
			writeSet: writeSet(notes),
			ontology: 'test',
			rootFolder: 'F',
			config: { children_lists: true },
		});
		expect(result.childrenByPath.size).toBe(0);
	});
});
