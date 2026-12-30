/**
 * Guard against inline middle dots and bullet separators in user-facing UI, CLI,
 * library strings, and CSS `content` rules.
 *
 * Existing mapping-note filename templates remain allowlisted while issue #223's
 * filename-template decision is pending so existing vaults and frozen recipe
 * fingerprints do not drift.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';
import { deriveProvenance } from '../src/import/mapping/view-model';
import { formatBenchmarkSummary } from '../src/views/benchmark-primitives';

const REPO_ROOT = path.resolve(__dirname, '..');
const SCAN_DIRS = ['src', 'cli', 'tools/lib'];
const CSS_FILES = ['styles.css'];

const FORBIDDEN_TEXT_RE = /[\u00b7\u2022\u2219]|&middot;|&bull;|&#183;|&#8226;|&#x0*b7;|&#x2022;|&#x2219;/i;
const FORBIDDEN_RAW_RE = /[\u00b7\u2022\u2219]|\\u00[bB]7|\\u2022|\\u2219|&middot;|&bull;|&#183;|&#8226;|&#x0*b7;|&#x2022;|&#x2219;/i;
const FORBIDDEN_CSS_RE = /[\u00b7\u2022\u2219]|\\0*b7\b|\\2022\b|\\2219\b/i;

interface AllowlistEntry {
	file: string;
	/** Substring that uniquely identifies the allowed literal in `file`. */
	match: string;
	reason: string;
}

const ALLOWED_MIDDLE_DOTS: AllowlistEntry[] = [
	{
		file: 'src/import/sssom-importer.ts',
		match: '{subject_id|regex(^(?:[^:]*:)?([\\s\\S]*)$)|truncate(60)|name-safe|trim(.)|default(unnamed)} · {object_id|',
		reason: 'READABLE_SSSOM_FILE_TEMPLATE names mapping notes; changing it affects existing vaults and requires an explicit owner decision (issue #223).',
	},
	{
		file: 'src/mappings/frozen-mapping-recipes.ts',
		match: '{subject_id|regex(^(?:[^:]*:)?([\\s\\S]*)$)|truncate(60)|name-safe|trim(.)|default(unnamed)} · {object_id|',
		reason: 'Frozen mapping recipe filename template compared by fingerprint for existing vaults (issue #223).',
	},
	{
		file: 'src/generation/crosswalk-edge-pass.ts',
		match: '{subject_id|regex(^(?:[^:]*:)?([\\s\\S]*)$)|truncate(60)|name-safe|trim(.)|default(unnamed)} · {object_id|',
		reason: 'Frozen crosswalk-edge layout template compared by fingerprint for existing vaults (issue #223).',
	},
];

function walkTsFiles(dir: string, out: string[] = []): string[] {
	if (!fs.existsSync(dir)) return out;
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) walkTsFiles(full, out);
		else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
	}
	return out;
}

interface Finding {
	file: string;
	line: number;
	text: string;
}

function scanTypeScriptFile(absPath: string): Finding[] {
	const relPath = path.relative(REPO_ROOT, absPath).split(path.sep).join('/');
	const sourceText = fs.readFileSync(absPath, 'utf8');
	const sf = ts.createSourceFile(absPath, sourceText, ts.ScriptTarget.Latest, true);
	const findings: Finding[] = [];

	const visit = (node: ts.Node): void => {
		if (
			ts.isStringLiteral(node) ||
			ts.isNoSubstitutionTemplateLiteral(node) ||
			ts.isTemplateHead(node) ||
			ts.isTemplateMiddle(node) ||
			ts.isTemplateTail(node)
		) {
			const raw = node.getText(sf);
			if (FORBIDDEN_TEXT_RE.test(node.text) || FORBIDDEN_RAW_RE.test(raw)) {
				const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
				findings.push({ file: relPath, line: line + 1, text: node.text });
			}
		}
		ts.forEachChild(node, visit);
	};

	visit(sf);
	return findings;
}

function scanCssFile(absPath: string): Finding[] {
	const relPath = path.relative(REPO_ROOT, absPath).split(path.sep).join('/');
	const sourceText = fs.readFileSync(absPath, 'utf8');
	// Replace CSS comments with equal-newline blanks so line numbers stay accurate.
	const withoutComments = sourceText.replace(/\/\*[\s\S]*?\*\//g, (comment) =>
		comment.replace(/[^\n]/g, ' '),
	);
	const findings: Finding[] = [];
	const lines = withoutComments.split('\n');
	lines.forEach((line, index) => {
		if (FORBIDDEN_CSS_RE.test(line)) {
			findings.push({ file: relPath, line: index + 1, text: line.trim() });
		}
	});
	return findings;
}

describe('UI and CLI inline separator guard', () => {
	it('finds no unallowlisted middle dots or bullets in src/, cli/, tools/lib/, or styles.css', () => {
		const tsFiles = SCAN_DIRS.flatMap((dir) => walkTsFiles(path.join(REPO_ROOT, dir)));
		const allFindings: Finding[] = [
			...tsFiles.flatMap(scanTypeScriptFile),
			...CSS_FILES.map((f) => path.join(REPO_ROOT, f))
				.filter((f) => fs.existsSync(f))
				.flatMap(scanCssFile),
		];

		const matchedAllowlist = new Set<number>();
		const unexpected: Finding[] = [];

		for (const finding of allFindings) {
			const allowIndex = ALLOWED_MIDDLE_DOTS.findIndex(
				(entry) => entry.file === finding.file && finding.text.includes(entry.match),
			);
			if (allowIndex >= 0) {
				matchedAllowlist.add(allowIndex);
			} else {
				unexpected.push(finding);
			}
		}

		expect(unexpected).toEqual([]);

		// Ensure every allowlist entry is still needed (no stale exceptions).
		const unusedAllowlist = ALLOWED_MIDDLE_DOTS.filter((_, index) => !matchedAllowlist.has(index));
		expect(unusedAllowlist).toEqual([]);
	});

	it('formats provenance summaries with commas instead of middle dots', () => {
		const cases = [
			deriveProvenance({
				presetLabel: 'Browsable framework',
				isBuiltIn: true,
				unmodified: true,
				recommended: true,
			}).line,
			deriveProvenance({
				presetLabel: 'Browsable framework',
				isBuiltIn: true,
				unmodified: false,
				recommended: false,
			}).line,
			deriveProvenance({
				presetLabel: 'Browsable framework',
				isBuiltIn: true,
				unmodified: true,
				recommended: false,
				appliedConfigName: 'NIST CSF 2.0',
			}).line,
			deriveProvenance({
				presetLabel: 'Browsable framework',
				isBuiltIn: true,
				unmodified: false,
				recommended: false,
				appliedConfigName: 'NIST CSF 2.0',
			}).line,
		];

		expect(cases).toEqual([
			'Browsable framework, built-in preset, unmodified',
			'Browsable framework, custom, edited',
			'NIST CSF 2.0, your saved config',
			'NIST CSF 2.0, your saved config, edited',
		]);
		for (const line of cases) {
			expect(line).not.toMatch(/[·•∙]/);
		}
	});

	it('formats benchmark heap summary without middle dots', () => {
		const output = formatBenchmarkSummary({
			scales: [100],
			totalDurationMs: 12,
			heapMeasurable: true,
			peakHeapBytes: 2 * 1048576,
			results: [],
		});
		expect(output).toContain('Heap measurable: yes, peak op heap delta: 2.0 MB');
		expect(output).not.toMatch(/[·•∙]/);
	});
});
