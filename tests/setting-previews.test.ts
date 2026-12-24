/**
 * setting-previews.test.ts — pure preview builders for the settings tab.
 *
 * Covers the live-illustrated previews rendered beside construct-referring
 * settings (spec 2026-07-05 §7l). No Obsidian dependency; see
 * src/settings/setting-previews.ts.
 */

import {
	outputPathTree,
	debugLogPathDisplay,
	sidecarPathDisplay,
	draftPathDisplay,
} from '../src/settings/setting-previews';

describe('outputPathTree', () => {
	it('nests each path segment as a folder, then adds a sample category + leaf note', () => {
		const tree = outputPathTree('Frameworks/NIST');
		expect(tree.map((n) => [n.depth, n.label, n.isFile])).toEqual([
			[0, 'Frameworks', false],
			[1, 'NIST', false],
			[2, 'Access Control', false],
			[3, 'AC-2 Account management.md', true],
		]);
	});

	it('trims and drops empty segments (leading/trailing/duplicate slashes)', () => {
		const tree = outputPathTree(' /Frameworks//NIST/ ');
		const folders = tree.filter((n) => !n.isFile).map((n) => n.label);
		expect(folders).toEqual(['Frameworks', 'NIST', 'Access Control']);
	});

	it('falls back to a "Vault root" label when the path is blank', () => {
		const tree = outputPathTree('');
		expect(tree[0]).toEqual({ depth: 0, label: 'Vault root', isFile: false });
	});

	it('always ends with exactly one file node', () => {
		const files = outputPathTree('A/B/C').filter((n) => n.isFile);
		expect(files).toHaveLength(1);
	});
});

describe('path-echo previews', () => {
	it('debug log path is the vault-root note name', () => {
		expect(debugLogPathDisplay()).toBe('crosswalker-debug.log');
	});
	it('sidecar path echoes the value, defaulting when blank', () => {
		expect(sidecarPathDisplay('data/x.sqlite')).toBe('data/x.sqlite');
		expect(sidecarPathDisplay('   ')).toBe('.crosswalker.sqlite');
	});
	it('draft path is the gitignored drafts folder', () => {
		expect(draftPathDisplay()).toBe('_crosswalker/drafts/');
	});
});
