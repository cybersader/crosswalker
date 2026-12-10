import type { App, TFile } from 'obsidian';
import type { DiscoveredImportSet, ImportSetReadSnapshot } from '../generation/import-set';
import { MAPPING_SET_KIND } from '../generation/import-set-block';
import { importSetIdOf, readConversionReadState } from '../mappings/conversion-marker';
import type { MappingSetNote, MappingSetReadSources } from '../mappings/mapping-set';
import { MAPPING_TABLE_SUFFIX, readMappingTableFile, type MappingTableFile } from '../mappings/mapping-table-reader';
import { yieldToHost } from '../utils/cooperative';
import { readNoteFrontmatterState, type NoteFrontmatterRead } from './note-frontmatter';

/** One export's Tier 1 observations, never reused across commands. No derived database. */
export class ExportSnapshot implements ImportSetReadSnapshot, MappingSetReadSources {
	readonly conversion: ReturnType<typeof readConversionReadState>;
	readonly markdown: TFile[];
	private readonly tableFiles: TFile[];
	private readonly parsed = new Map<string, MappingTableFile>();
	private readonly scoped = new Map<string, NoteFrontmatterRead>();
	private readonly releases = new Map<string, MappingSetNote[]>();
	private readonly pending: TFile[] = [];

	constructor(private readonly app: App) {
		const inventory = app.vault.getFiles?.() ?? app.vault.getMarkdownFiles();
		this.markdown = inventory.filter(f => f.path.endsWith('.md'));
		this.tableFiles = inventory.filter(f => f.path.endsWith(MAPPING_TABLE_SUFFIX)).sort((a, b) => a.path.localeCompare(b.path));
		this.conversion = readConversionReadState(app, undefined, inventory);
	}

	async tables(root = ''): Promise<MappingTableFile[]> {
		const out: MappingTableFile[] = [];
		for (const file of this.tableFiles) {
			if (root && !file.path.startsWith(`${root}/`)) continue;
			let table = this.parsed.get(file.path);
			if (!table) {
				table = await readMappingTableFile(this.app, file, true);
				this.parsed.set(file.path, table);
			}
			out.push(table);
		}
		return out;
	}

	async note(file: TFile): Promise<NoteFrontmatterRead> {
		const state = await readNoteFrontmatterState(this.app, file);
		this.scoped.set(file.path, state);
		return state;
	}

	/** Discovery visits each file once. Build its release lookup from those same observations. */
	properties(file: TFile): Record<string, unknown> | undefined {
		const scoped = this.scoped.get(file.path);
		let fm: Record<string, unknown> | undefined;
		if (scoped) fm = scoped.state === 'ok' ? scoped.frontmatter : undefined;
		else {
			const entry = this.app.metadataCache.getFileCache(file);
			fm = entry?.frontmatter;
			if (!entry || (entry.frontmatterPosition && (!fm || !Object.keys(fm).length))) this.pending.push(file);
		}
		if (fm?.kind === MAPPING_SET_KIND) {
			const id = importSetIdOf(fm._crosswalker);
			if (id) {
				const notes = this.releases.get(id) ?? [];
				notes.push({ file, frontmatter: fm });
				this.releases.set(id, notes);
			}
		}
		return fm;
	}

	async releaseNotes(set: DiscoveredImportSet): Promise<MappingSetNote[]> {
		const notes = [...(this.releases.get(set.id) ?? [])];
		const paths = new Set(set.paths);
		let visited = 0;
		for (const file of this.pending) {
			if (++visited % 128 === 0) await yieldToHost();
			if (!paths.has(file.path) && !(set.root && file.path.startsWith(`${set.root}/`))) continue;
			const state = await readNoteFrontmatterState(this.app, file, {});
			if (state.state === 'ok' && state.frontmatter.kind === MAPPING_SET_KIND && importSetIdOf(state.frontmatter._crosswalker) === set.id) {
				notes.push({ file, frontmatter: state.frontmatter });
			}
		}
		return notes.sort((a, b) => a.file.path.localeCompare(b.file.path));
	}
}
