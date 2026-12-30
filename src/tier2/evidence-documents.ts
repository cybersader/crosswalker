/**
 * evidence-documents.ts — does the evidence end of a link exist? (2026-12-12)
 *
 * WHY THIS EXISTS
 *
 * The rollout decision (2026-08-21) defines valid evidence as a junction that
 * resolves at BOTH ends. The control end is checked by identity, in SQL. The
 * evidence end cannot be: an evidence document is an ordinary vault file, often
 * not a Crosswalker note and often not Markdown (a PDF, a spreadsheet), so it
 * has no row in the index. Its existence has to be asked of the host that
 * holds the files.
 *
 * THREE ANSWERS, NEVER TWO
 *
 * `present`, `missing`, `unknown`. "Cache lag is not absence": a host that has
 * not finished loading its file list must not report a real document as
 * missing, so every path that cannot prove absence answers `unknown`. Neither
 * `missing` nor `unknown` counts toward coverage; both are reported with their
 * own reason, so a reader never has to guess which one happened.
 *
 * HOST-AGNOSTIC
 *
 * Written against the narrow structural shape both hosts provide: Obsidian's
 * App and the command line's filesystem App (`cli/fs-app.ts`). No `obsidian`
 * import (the disk reader that needs `parseYaml` lives in
 * `evidence-junction-reader.ts`), no `instanceof TFile`: a file is recognised by carrying an `extension`,
 * which folders do not.
 */

/** What a host can say about one evidence document. */
export type EvidenceDocumentState = 'present' | 'missing' | 'unknown';

/**
 * Resolve one link path, as written in a junction's `object`, to a state.
 * `junctionPath` is the note the link is written in, for relative resolution.
 * May throw; a throw is read as `unknown`, never as `missing`.
 */
export type EvidenceDocumentResolver = (
	linkpath: string,
	junctionPath: string,
) => EvidenceDocumentState | Promise<EvidenceDocumentState>;

/** The evidence end of a link, parsed from the junction's `object` value. */
export type EvidenceTarget =
	/** A vault path or note name, with alias, heading and block reference removed. */
	| { kind: 'vault'; linkpath: string }
	/** A web address or other non-vault location. Crosswalker cannot check it. */
	| { kind: 'external'; location: string }
	/** Nothing that names a document (for example `[[#Heading]]` or `[[]]`). */
	| { kind: 'empty' };

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * Drop a `|alias`, then a `#heading` or `#^block` suffix, and surrounding
 * space. The alias goes first: `Policy|Scope #3` names `Policy`, not
 * `Policy|Scope `. The schema allows an alias on a bare target, and an
 * unquoted `[[Policy|Alias]]` in YAML reaches the index without its brackets.
 */
function withoutSubpath(link: string): string {
	const pipe = link.indexOf('|');
	const named = pipe === -1 ? link : link.slice(0, pipe);
	const hash = named.indexOf('#');
	return (hash === -1 ? named : named.slice(0, hash)).trim();
}

/**
 * Parse the `object` of a junction into the document it names.
 *
 * Accepts the forms a person or a producer may write: `[[path|alias]]`,
 * `![[embed]]`, `[[note#Heading]]`, `[[note#^block]]`, `[text](path)` and a bare
 * path. A Windows drive letter is not a scheme, so `C:` style values are never
 * mistaken for web addresses; they are simply not vault paths and will not be
 * found.
 */
export function parseEvidenceTarget(object: string): EvidenceTarget {
	const raw = object.trim();

	const wiki = /^!?\[\[([\s\S]*)\]\]$/.exec(raw);
	if (wiki) {
		const linkpath = withoutSubpath(wiki[1]);
		return linkpath ? { kind: 'vault', linkpath } : { kind: 'empty' };
	}

	const markdown = /^!?\[[^\]]*\]\(([\s\S]*)\)$/.exec(raw);
	let target = markdown ? markdown[1].trim().replace(/^<([\s\S]*)>$/, '$1') : raw;
	if (SCHEME.test(target) && !/^[a-z]:[\\/]/i.test(target)) {
		return { kind: 'external', location: target };
	}
	if (markdown) {
		try { target = decodeURI(target); } catch { /* keep the text as written */ }
	}
	const linkpath = withoutSubpath(target);
	return linkpath ? { kind: 'vault', linkpath } : { kind: 'empty' };
}

/** The part of an App this module reads. Every member is optional on purpose. */
export interface EvidenceHostApp {
	vault?: {
		getAbstractFileByPath?: (path: string) => unknown;
		read?: (file: never) => Promise<string>;
	};
	metadataCache?: {
		getFirstLinkpathDest?: (linkpath: string, sourcePath: string) => unknown;
		getFileCache?: (file: never) => { frontmatter?: Record<string, unknown> } | null;
	};
	workspace?: { layoutReady?: unknown };
}

type FileState = EvidenceDocumentState | { unindexed: object; fallback: EvidenceDocumentState };

function evidenceFile(app: EvidenceHostApp, entry: unknown): FileState | undefined {
	if (!entry || typeof entry !== 'object') return;
	const { extension } = entry as { extension?: unknown };
	if (typeof extension !== 'string') return;
	// An audit copy must never satisfy a missing-document link, even after a rename.
	if (extension === 'md' && app.metadataCache?.getFileCache) {
		const cache = app.metadataCache.getFileCache(entry as never);
		// Ordinary Markdown exists as soon as the vault resolves it. Only a
		// possible generated copy needs to wait for its properties to arrive.
		if (!cache) {
			const path = (entry as { path?: string }).path ?? '';
			return { unindexed: entry, fallback: /^_crosswalker\/queries\/[^/]+\/snapshots\//.test(path) ? 'unknown' : 'present' };
		}
		if (cache.frontmatter?.['crosswalker.materialized'] === true && cache.frontmatter.do_not_edit === true) return 'missing';
	}
	return 'present';
}

/**
 * The resolver both hosts use.
 *
 * Order: (1) if the host says its workspace is not ready yet, `unknown`;
 * (2) link resolution the way Obsidian resolves a wikilink, which reads the
 * vault's file list. For Markdown, also check the generated snapshot flag; (3) a direct file lookup by the path as written, and with `.md`
 * added, which covers a host whose link resolution only knows Markdown names;
 * (4) `missing` only when link resolution was available and answered, and the
 * direct lookup answered too. Any lookup that throws, or a host without link
 * resolution, answers `unknown`.
 */
export function vaultEvidenceResolver(app: EvidenceHostApp): EvidenceDocumentResolver {
	return (linkpath, junctionPath) => {
		const result = resolveInVault(app, linkpath, junctionPath);
		if (typeof result === 'string') return result;
		if (!app.vault?.read) return result.fallback;
		// A newly moved snapshot may have no cache entry. Only this cold path
		// reads the file, checking the two literal flags the snapshot writer emits.
		return app.vault.read(result.unindexed as never).then(text => {
			const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1] ?? '';
			return /^crosswalker\.materialized: true$/m.test(header) && /^do_not_edit: true$/m.test(header) ? 'missing' : 'present';
		});
	};
}

/** The synchronous core of `vaultEvidenceResolver`. May throw. */
function resolveInVault(app: EvidenceHostApp, linkpath: string, junctionPath: string): FileState {
	{
		if (app.workspace && app.workspace.layoutReady === false) return 'unknown';

		const resolveLink = app.metadataCache?.getFirstLinkpathDest;
		const lookup = app.vault?.getAbstractFileByPath;
		if (typeof resolveLink !== 'function' && typeof lookup !== 'function') return 'unknown';

		if (typeof resolveLink === 'function') {
			const state = evidenceFile(app, resolveLink.call(app.metadataCache, linkpath, junctionPath));
			if (state) return state;
		}
		if (typeof lookup === 'function') {
			const direct = linkpath.replace(/^\/+/, '');
			for (const candidate of [direct, `${direct}.md`]) {
				const state = evidenceFile(app, lookup.call(app.vault, candidate));
				if (state) return state;
			}
		}
		return typeof resolveLink === 'function' ? 'missing' : 'unknown';
	}
}

/**
 * The answer the link editor gives for the evidence path a person typed, by
 * the same rules the coverage report uses for the link the editor will write.
 * The editor writes `[[path|name]]`, so that is what is parsed here.
 */
export function evidenceStateForEditor(
	app: EvidenceHostApp,
	evidencePath: string,
	sourcePath: string,
): EvidenceDocumentState {
	// Synchronous on purpose: the editor asks this inside its write lock, and
	// an await there would move every later step of the write.
	const target = parseEvidenceTarget(`[[${evidencePath}]]`);
	if (target.kind !== 'vault') return target.kind === 'empty' ? 'missing' : 'unknown';
	try {
		const result = resolveInVault(app, target.linkpath, sourcePath);
		return typeof result === 'string' ? result : result.fallback;
	} catch {
		return 'unknown';
	}
}
