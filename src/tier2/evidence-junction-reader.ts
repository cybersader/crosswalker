/**
 * evidence-junction-reader.ts — read a link note's `object` from disk
 * (2026-12-12).
 *
 * Separate from `evidence-documents.ts` because it needs `parseYaml` from
 * `obsidian`, and the coverage queries must stay loadable without it (see the
 * AM-58 pure-module test). The command line host provides `parseYaml` too.
 */

import { parseYaml } from 'obsidian';
import type { EvidenceHostApp } from './evidence-documents';

/**
 * Read a link note's `object` from the file itself, bypassing the index. Null
 * when the note cannot be found, read or parsed, or carries no `object`: the
 * caller then knows nothing, and must not conclude anything.
 */
export type JunctionObjectReader = (junctionPath: string) => Promise<string | null>;

/**
 * The reader both hosts use. `vault.read` reads the bytes on disk, not the
 * metadata cache, which is the point: this is asked only when the index's copy
 * of the link may be behind the note (for example straight after a rename
 * rewrote the link). The value is turned into a string the same way the index
 * does it, so the two can be compared.
 */
export function vaultJunctionObjectReader(app: EvidenceHostApp): JunctionObjectReader {
	return async (junctionPath) => {
		const lookup = app.vault?.getAbstractFileByPath;
		const read = app.vault?.read;
		if (typeof lookup !== 'function' || typeof read !== 'function') return null;
		const file = lookup.call(app.vault, junctionPath);
		if (!file || typeof (file as { extension?: unknown }).extension !== 'string') return null;
		const text = await read.call(app.vault, file as never);
		const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
		if (!block) return null;
		const parsed = parseYaml(block[1]) as unknown;
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
		const object = (parsed as Record<string, unknown>).object;
		if (object === null || object === undefined) return null;
		// Same conversion as the index (projector `String(fm.object ?? '')`).
		// eslint-disable-next-line @typescript-eslint/no-base-to-string -- must match the index conversion byte for byte
		const value = String(object);
		return value.trim() === '' ? null : value;
	};
}
