/**
 * setting-previews.ts — pure preview builders for the settings tab.
 *
 * The design intent (spec 2026-07-05 §7l): every setting that controls a
 * vault-visible construct gets a small, live preview built from the user's
 * ACTUAL current values, so settings teach by showing an Obsidian primitive
 * (a folder tree) rather than only telling. A preview is only honest while the
 * import reads the same setting; do not add one for a setting nothing uses.
 *
 * These functions are PURE — no Obsidian imports, no DOM. They return plain
 * strings and node arrays; the settings tab wires them into DOM (reusing the
 * wizard's `.crosswalker-wb-tree` / `.crosswalker-wb-mini` look). Keeping them
 * pure makes every rule unit-testable without an Obsidian runtime.
 *
 * The sample data is deliberately compliance-flavored (an `AC-2` identifier)
 * to match the plugin's launch domain.
 */

/** One row in a mini folder tree. `depth` drives indentation; `isFile` picks the icon. */
export interface PreviewTreeNode {
	depth: number;
	label: string;
	isFile: boolean;
}

/** Representative sample concept used by the preview (one worked example). */
const SAMPLE = {
	value: 'Account management',
	id: 'AC-2',
};

// ---------------------------------------------------------------------------
// Output path → mini folder tree
// ---------------------------------------------------------------------------

/**
 * Build a mini folder tree illustrating where an import lands under `path`.
 * Each path segment becomes a nested folder, then a sample category folder,
 * a sample leaf note, and the folder note that Crosswalker writes.
 */
export function outputPathTree(path: string): PreviewTreeNode[] {
	const segments = String(path || '')
		.split('/')
		.map((s) => s.trim())
		.filter((s) => s.length > 0);

	const root = segments.length > 0 ? segments : ['Vault root'];
	const nodes: PreviewTreeNode[] = root.map((label, i) => ({
		depth: i,
		label,
		isFile: false,
	}));

	const base = root.length;
	nodes.push({ depth: base, label: 'Access Control', isFile: false });
	nodes.push({ depth: base + 1, label: `${SAMPLE.id} ${SAMPLE.value}.md`, isFile: true });
	return nodes;
}

// ---------------------------------------------------------------------------
// Path-echo previews (debug log, sidecar, drafts)
// ---------------------------------------------------------------------------

/** The debug log note is always written at vault root. */
export function debugLogPathDisplay(): string {
	return 'crosswalker-debug.log';
}

/** Echo the sidecar path, filling the default when blank. */
export function sidecarPathDisplay(path: string): string {
	return String(path || '').trim() || '.crosswalker.sqlite';
}

/** Drafts always live under this gitignored folder. */
export function draftPathDisplay(): string {
	return '_crosswalker/drafts/';
}
