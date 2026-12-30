import type { App } from 'obsidian';
import { materializeQuery } from '../src/views/materialize';
import { applyMigrations } from '../src/tier2/migrations';
import { projectFromTier1 } from '../src/tier2/projector';
import type { RawExecDb } from '../src/tier2/db';
import type { FsApp } from './fs-app';

/** Only evidence needs the index. Rebuild in memory, never touch the plugin's database. */
export async function saveSnapshot(fs: FsApp, slug: string, now?: Date) {
	const app = fs as unknown as App;
	let memory: RawExecDb | undefined;
	try {
		return await materializeQuery(app, slug, async () => {
			const { default: init } = await import('@sqlite.org/sqlite-wasm');
			const sqlite = await init();
			const db = new sqlite.oo1.DB(':memory:') as unknown as RawExecDb;
			memory = db;
			await applyMigrations(db);
			return { app, openTier2: async () => ({ db }), refreshForReport: () => projectFromTier1(app, db, { projectionMode: 'coverage' }) };
		}, { now });
	} finally {
		memory?.close?.();
	}
}
