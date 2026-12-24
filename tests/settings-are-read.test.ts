/**
 * Every setting shown on the settings page is read by the feature it describes
 * (issue 188). Fifteen settings once changed only their own example, a debug
 * message or nothing at all, and nothing noticed.
 *
 * The scan reads the TypeScript syntax tree, so comments and strings do not
 * count as a use. Neither do the settings page itself, its examples, writing
 * the setting, normalizing it into itself, or a read that only decides whether
 * to log something. It cannot tell that the read does the right thing; the
 * behavior tests in settings-take-effect.test.ts do that.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';
import { DEFAULT_SETTINGS } from '../src/settings/settings-data';

const SRC = path.resolve(__dirname, '../src');
const PAGE = path.join(SRC, 'settings/settings-tab.ts');
/** The page, its examples, and the file that only declares the settings. */
const NOT_A_USE = new Set([PAGE, path.join(SRC, 'settings/setting-previews.ts'), path.join(SRC, 'settings/settings-data.ts')]);

function sources(dir: string): string[] {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) return entry.name === 'generated' ? [] : sources(full);
		return entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') ? [full] : [];
	});
}

const parse = (text: string) => ts.createSourceFile('x.ts', text, ts.ScriptTarget.ES2020, true);

/** The setting a node reads or writes: `settings.key`, `this.plugin.settings.key`, or `s.key` on the page. */
function settingName(node: ts.Node): string | null {
	if (!ts.isPropertyAccessExpression(node)) return null;
	const owner = node.expression;
	const name = ts.isIdentifier(owner) ? owner.text : ts.isPropertyAccessExpression(owner) ? owner.name.text : '';
	return name === 'settings' || name === 's' ? node.name.text : null;
}

const isLogCall = (node: ts.Node): boolean =>
	ts.isCallExpression(node) && /\bdebug\??\.(trace|info|warn|error)$/.test(node.expression.getText());

/** True when running this code does nothing but write a log line. */
function onlyLogs(node: ts.Node): boolean {
	if (isLogCall(node)) return true;
	if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isReturnStatement(node) || ts.isThrowStatement(node)
		|| ts.isBreakOrContinueStatement(node) || ts.isPostfixUnaryExpression(node)
		|| (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken)) return false;
	return ts.forEachChild(node, (child) => onlyLogs(child) ? undefined : true) !== true;
}

/** True when running this code only puts the setting itself right, as loading does. */
function onlyRepairs(node: ts.Node, key: string): boolean {
	if (ts.isBlock(node)) return node.statements.length > 0 && node.statements.every((statement) => onlyRepairs(statement, key));
	return ts.isExpressionStatement(node) && ts.isBinaryExpression(node.expression)
		&& node.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken && settingName(node.expression.left) === key;
}

function isRealRead(node: ts.Node, key: string): boolean {
	for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
		if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
			&& (parent.left === child || settingName(parent.left) === key)) return false;
		if (isLogCall(parent)) return false;
		if (ts.isIfStatement(parent) && parent.expression === child && onlyLogs(parent.thenStatement)
			&& (!parent.elseStatement || onlyLogs(parent.elseStatement))) return false;
		if (ts.isIfStatement(parent) && parent.expression === child && !parent.elseStatement && onlyRepairs(parent.thenStatement, key)) return false;
	}
	return true;
}

function collect(source: ts.SourceFile, accept: (node: ts.Node, key: string) => boolean = () => true): Set<string> {
	const found = new Set<string>();
	const visit = (node: ts.Node): void => {
		const key = settingName(node);
		if (key && key in DEFAULT_SETTINGS && accept(node, key)) found.add(key);
		ts.forEachChild(node, visit);
	};
	visit(source);
	return found;
}

it('every setting on the settings page is read outside the page and its examples', () => {
	const shown = collect(parse(fs.readFileSync(PAGE, 'utf8')));
	// The scan itself must still see the page.
	expect(shown.size).toBeGreaterThan(20);
	for (const key of ['defaultOutputPath', 'sampleValueCount', 'enablePatternDetection']) expect(shown).toContain(key);

	const read = new Set<string>();
	for (const file of sources(SRC)) {
		if (NOT_A_USE.has(file)) continue;
		const text = fs.readFileSync(file, 'utf8');
		if (!text.includes('ettings')) continue;
		for (const key of collect(parse(text), isRealRead)) read.add(key);
	}
	expect([...shown].filter((key) => !read.has(key))).toEqual([]);
});

it.each([
	['a comment', '// settings.showSampleValues'],
	['a write', 'this.settings.showSampleValues = true;'],
	['normalizing it into itself', 'this.settings.showSampleValues = this.settings.showSampleValues === true;'],
	['repairing a bad stored value', "if (!valid(this.settings.showSampleValues)) this.settings.showSampleValues = true;"],
	['a log argument', "this.plugin.debug.info('wizard', 'x', 'y', { on: this.plugin.settings.showSampleValues });"],
	['deciding whether to log', "if (this.plugin.settings.showSampleValues && !x) { if (__DEBUG__) { this.plugin.debug.trace('wizard', 'x', 'y'); } }"],
])('%s does not count as reading a setting', (_label, code) => {
	expect([...collect(parse(code), isRealRead)]).toEqual([]);
});

it.each([
	'if (this.plugin.settings.showSampleValues) render();',
	'const on = settings.showSampleValues !== false;',
	'new DebugLog(this.settings.showSampleValues);',
])('counts a real read: %s', (code) => {
	expect([...collect(parse(code), isRealRead)]).toEqual(['showSampleValues']);
});
