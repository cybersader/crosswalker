import type { App } from 'obsidian';
import { yieldToHost } from '../utils/cooperative';

/** Only messages with a cause and a recovery action are passed to the command notice. */
export class OscalRefusal extends Error {}
export type Fields = Record<string, unknown>;
export function fields(value: unknown): Fields {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
}
export function requiredText(value: unknown, label: string): string {
	if (typeof value !== 'string' || !value.trim() || value !== value.trim()) {
		throw new OscalRefusal(`Provide a nonempty ${label} without surrounding whitespace in the export bindings.`);
	}
	return value;
}

/** Paths in the portable bindings are always vault-relative, on both surfaces. */
function jsonFile(app: App, path: unknown, label: string) {
	const name = requiredText(path, `${label} file path`);
	if (/[:\\]/.test(name) || name.split('/').some(p => !p || p === '.' || p === '..')) {
		throw new OscalRefusal(`Choose a vault-relative path for ${label}.`);
	}
	const file = app.vault.getFileByPath(name);
	if (!file) throw new OscalRefusal(`Could not find ${label} at ${name}. Choose its JSON file in this vault.`);
	return file;
}

export async function readVaultJson(app: App, path: unknown, label: string): Promise<Fields> {
	const file = jsonFile(app, path, label);
	try { return fields(JSON.parse(await app.vault.read(file))); }
	catch { throw new OscalRefusal(`Could not read ${label} at ${file.path}. Check that the file contains valid JSON.`); }
}

type ItemType = 'control' | 'statement';
export interface CatalogBinding {
	resource: { uuid: string; rlinks: { href: string; 'media-type': string; hashes: { algorithm: string; value: string }[] }[] };
	resolve(curie: string): { type: ItemType; 'id-ref': string };
}

/** Confirm actual OSCAL ids and types from the named local catalog, never from a CURIE alone. */
export async function bindCatalog(app: App, input: unknown, side: string): Promise<CatalogBinding> {
	const binding = fields(input);
	const href = requiredText(binding.href, `${side} catalog URL`);
	try {
		if (!/^https?:\/\/[^\s\\]+$/i.test(href)) throw new Error();
		const url = new URL(href);
		if (url.username || url.password || url.hash) throw new Error();
	} catch {
		throw new OscalRefusal(`Provide the absolute HTTP or HTTPS URL of the ${side} catalog in the bindings.`);
	}
	const file = jsonFile(app, binding.catalog, `${side} catalog`);
	let bytes: ArrayBuffer;
	let catalog: Fields;
	try {
		bytes = await app.vault.readBinary(file);
		catalog = fields(fields(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))).catalog);
	} catch { throw new OscalRefusal(`Could not read ${side} catalog ${file.path}. Choose an OSCAL catalog in UTF-8 JSON format.`); }
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
	const hash = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
	const uuid = requiredText(catalog.uuid, `${side} catalog UUID`);
	if (!/^[\da-f]{8}-[\da-f]{4}-[45][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(uuid)) {
		throw new OscalRefusal(`Choose an OSCAL ${side} catalog with a valid document UUID.`);
	}
	const ids = new Map<string, ItemType>();
	const pending: { key: string; nodes: unknown[] }[] = [];
	function children(parent: Fields, key: string) {
		const nodes = parent[key];
		if (Array.isArray(nodes)) pending.push({ key, nodes });
	}
	children(catalog, 'groups'); children(catalog, 'controls');
	let visited = 0;
	while (pending.length) {
		const { key, nodes } = pending.pop()!;
		for (const raw of nodes) {
			if (++visited % 256 === 0) await yieldToHost();
			const node = fields(raw);
			const type = key === 'controls' ? 'control' : key === 'parts' && node.name === 'statement' && (!node.ns || node.ns === 'http://csrc.nist.gov/ns/oscal') ? 'statement' : null;
			if (type && typeof node.id === 'string') {
				if (ids.has(node.id)) throw new OscalRefusal(`Ambiguous id ${node.id} in the ${side} catalog. Choose a catalog with unique endpoint ids.`);
				ids.set(node.id, type);
			}
			if (key === 'groups') children(node, 'groups');
			if (key !== 'parts') children(node, 'controls');
			if (key !== 'groups') children(node, 'parts');
		}
	}
	const prefix = typeof binding.prefix === 'string' && binding.prefix ? `${binding.prefix}:` : null;
	const overrides = fields(binding.ids);
	return {
		resource: { uuid: uuid.toLowerCase(), rlinks: [{ href, 'media-type': 'application/oscal.catalog+json', hashes: [{ algorithm: 'SHA-256', value: hash }] }] },
		resolve(curie) {
			const id = Object.prototype.hasOwnProperty.call(overrides, curie) ? overrides[curie] : prefix && curie.startsWith(prefix) ? curie.slice(prefix.length) : undefined;
			const type = typeof id === 'string' && /^\S(.*\S)?$/.test(id) ? ids.get(id) : undefined;
			if (!type || typeof id !== 'string') throw new OscalRefusal(`Cannot resolve ${side} endpoint ${curie}. Bind it to the id of a control or statement in the ${side} catalog.`);
			return { type, 'id-ref': id };
		},
	};
}
