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
 * import, no `instanceof TFile`: a file is recognised by carrying an
 * `extension`, which folders do not.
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

/** Drop a `#heading` or `#^block` suffix and surrounding space. */
function withoutSubpath(link: string): string {
	const hash = link.indexOf('#');
	return (hash === -1 ? link : link.slice(0, hash)).trim();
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
		const pipe = wiki[1].indexOf('|');
		const linkpath = withoutSubpath(pipe === -1 ? wiki[1] : wiki[1].slice(0, pipe));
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
	vault?: { getAbstractFileByPath?: (path: string) => unknown };
	metadataCache?: { getFirstLinkpathDest?: (linkpath: string, sourcePath: string) => unknown };
	workspace?: { layoutReady?: unknown };
}

function isFile(entry: unknown): boolean {
	return entry !== null
		&& typeof entry === 'object'
		&& typeof (entry as { extension?: unknown }).extension === 'string';
}

/**
 * The resolver both hosts use.
 *
 * Order: (1) if the host says its workspace is not ready yet, `unknown`;
 * (2) link resolution the way Obsidian resolves a wikilink, which reads the
 * vault's file list rather than any per-note index, so it does not lag behind
 * indexing; (3) a direct file lookup by the path as written, and with `.md`
 * added, which covers a host whose link resolution only knows Markdown names;
 * (4) `missing` only when link resolution was available and answered, and the
 * direct lookup answered too. Any lookup that throws, or a host without link
 * resolution, answers `unknown`.
 */
export function vaultEvidenceResolver(app: EvidenceHostApp): EvidenceDocumentResolver {
	return (linkpath, junctionPath) => {
		if (app.workspace && app.workspace.layoutReady === false) return 'unknown';

		const resolveLink = app.metadataCache?.getFirstLinkpathDest;
		const lookup = app.vault?.getAbstractFileByPath;
		if (typeof resolveLink !== 'function' && typeof lookup !== 'function') return 'unknown';

		if (typeof resolveLink === 'function') {
			if (isFile(resolveLink.call(app.metadataCache, linkpath, junctionPath))) return 'present';
		}
		if (typeof lookup === 'function') {
			const direct = linkpath.replace(/^\/+/, '');
			for (const candidate of [direct, `${direct}.md`]) {
				if (isFile(lookup.call(app.vault, candidate))) return 'present';
			}
		}
		return typeof resolveLink === 'function' ? 'missing' : 'unknown';
	};
}
