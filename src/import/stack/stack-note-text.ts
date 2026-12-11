import { StackFileError, type NoteStep, type StackFields, type StackJsonValue } from './stack-file-contract';

export type FieldsYaml = (fields: StackFields) => string;

const PLAIN_KEY = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const YAML_KEYWORD = /^(?:null|~|true|false|yes|no|on|off|y|n)$/i;
const YAML_SPECIAL_NUM = /^[+-]?(?:\.inf|\.nan)$/i;
const YAML_NUMBER = /^[+-]?(?:0x[0-9a-f_]+|0o[0-7_]+|0b[01_]+|[0-9][0-9_]*(?:\.[0-9_]*)?(?:[eE][+-]?[0-9]+)?|\.[0-9][0-9_]*(?:[eE][+-]?[0-9]+)?)$/i;
const YAML_SEXAGESIMAL = /^[+-]?[0-9]+(?::[0-9]{1,2})+$/;
const YAML_TIMESTAMP = /^\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const YAML_DOC_MARKER = /^(?:---|\.\.\.)/;
const YAML_LEADING_INDICATOR = /^[-?:,[\]{}#&*!|>'"%@`]/;
const UNSAFE_PLAIN_CHARS = /[\p{Cc}\u2028\u2029[\]{}]/u;

function hasUnsafeBlockChar(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if ((code <= 0x1f && code !== 0x0a) || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
			return true;
		}
	}
	return false;
}

function quoteYamlString(value: string): string {
	return JSON.stringify(value)
		.replace(/\u0085/g, '\\N')
		.replace(/\u2028/g, '\\L')
		.replace(/\u2029/g, '\\P')
		.replace(/[\u007f-\u009f]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function isPlainSafeString(value: string): boolean {
	if (!value || value.trim() !== value) return false;
	if (UNSAFE_PLAIN_CHARS.test(value)) return false;
	if (YAML_LEADING_INDICATOR.test(value)) return false;
	if (YAML_DOC_MARKER.test(value)) return false;
	if (value.includes(': ') || value.includes(' #') || value.endsWith(':')) return false;
	if (YAML_KEYWORD.test(value) || YAML_SPECIAL_NUM.test(value) || YAML_NUMBER.test(value)) return false;
	if (YAML_SEXAGESIMAL.test(value) || YAML_TIMESTAMP.test(value)) return false;
	return true;
}

function formatKey(key: string): string {
	return PLAIN_KEY.test(key) && !YAML_KEYWORD.test(key) ? key : quoteYamlString(key);
}

function formatBlockScalar(value: string, contentIndent: number): string | null {
	if (!value.includes('\n') || hasUnsafeBlockChar(value)) return null;
	if (/^\n+$/.test(value)) return null;
	const lines = value.split('\n');
	const firstNonEmpty = lines.find((line) => line.length > 0);
	if (!firstNonEmpty || /^[ \t]/.test(firstNonEmpty)) return null;
	const pad = ' '.repeat(contentIndent);
	if (value.endsWith('\n\n')) {
		const body = lines.slice(0, -1).map((line) => (line ? `${pad}${line}` : '')).join('\n');
		return `|+\n${body}`;
	}
	if (value.endsWith('\n')) {
		const body = lines.slice(0, -1).map((line) => (line ? `${pad}${line}` : '')).join('\n');
		return `|\n${body}`;
	}
	const body = lines.map((line) => (line ? `${pad}${line}` : '')).join('\n');
	return `|-\n${body}`;
}

function formatScalar(value: Exclude<StackJsonValue, StackJsonValue[] | Record<string, StackJsonValue>>, contentIndent: number): string {
	if (value === null) return 'null';
	if (typeof value === 'boolean') return value ? 'true' : 'false';
	if (typeof value === 'number') {
		if (Number.isFinite(value)) return String(value);
		return value === Infinity ? '.inf' : value === -Infinity ? '-.inf' : '.nan';
	}
	const block = formatBlockScalar(value, contentIndent);
	if (block !== null) return block;
	return isPlainSafeString(value) ? value : quoteYamlString(value);
}

function isPlainObject(value: StackJsonValue): value is Record<string, StackJsonValue> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function serializeObject(obj: Record<string, StackJsonValue>, indent: number): string[] {
	const pad = ' '.repeat(indent);
	const lines: string[] = [];
	for (const [key, value] of Object.entries(obj)) {
		const formattedKey = formatKey(key);
		if (Array.isArray(value)) {
			if (value.length === 0) lines.push(`${pad}${formattedKey}: []`);
			else lines.push(`${pad}${formattedKey}:`, ...serializeArray(value, indent + 2));
		} else if (isPlainObject(value)) {
			if (Object.keys(value).length === 0) lines.push(`${pad}${formattedKey}: {}`);
			else lines.push(`${pad}${formattedKey}:`, ...serializeObject(value, indent + 2));
		} else {
			lines.push(`${pad}${formattedKey}: ${formatScalar(value, indent + 2)}`);
		}
	}
	return lines;
}

function serializeArray(items: StackJsonValue[], indent: number): string[] {
	const pad = ' '.repeat(indent);
	const lines: string[] = [];
	for (const item of items) {
		if (Array.isArray(item)) {
			if (item.length === 0) lines.push(`${pad}- []`);
			else lines.push(`${pad}-`, ...serializeArray(item, indent + 2));
		} else if (isPlainObject(item)) {
			const entries = Object.entries(item);
			if (entries.length === 0) {
				lines.push(`${pad}- {}`);
			} else {
				const nested = serializeObject(item, indent + 2);
				lines.push(`${pad}- ${nested[0].slice(indent + 2)}`, ...nested.slice(1));
			}
		} else {
			lines.push(`${pad}- ${formatScalar(item, indent + 2)}`);
		}
	}
	return lines;
}

/**
 * Deterministic, browser-safe YAML frontmatter serializer shared by CLI
 * (`cw stack build`) and browser/Obsidian stack downloads (`stack-browser-build.ts`)
 * so `note` and `set-fields` emit byte-identical YAML everywhere.
 */
export function serializeStackFieldsYaml(fields: StackFields): string {
	const lines = serializeObject(fields, 0);
	return lines.length ? `${lines.join('\n')}\n` : '';
}

export function stackNoteText(step: NoteStep, fieldsYaml: FieldsYaml = serializeStackFieldsYaml): string {
	return `---\n${fieldsYaml(step.frontmatter)}---\n\n${step.body}\n`;
}

export function setStackFields(target: string, text: string | undefined, fields: StackFields, fieldsYaml: FieldsYaml = serializeStackFieldsYaml): string {
	if (text === undefined) throw new StackFileError(`Could not set fields on "${target}": the note is missing. Check the path and that an earlier step creates the note.`);
	if (!/^---\r?\n(?:[\s\S]*?\r?\n)?---(?:\r?\n|$)/.test(text)) {
		throw new StackFileError(`Could not set fields on "${target}": it has no frontmatter. Add frontmatter or correct the path, then run the build again.`);
	}
	return text.replace(/^---\r?\n/, () => `---\n${fieldsYaml(fields)}`);
}
