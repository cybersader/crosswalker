// Same node:sqlite adapter shape as tests/mapping-table-consumers.test.ts.
import { createFsApp } from '../../cli/fs-app';
import { applyMigrations } from '../../src/tier2/migrations';
import { projectFromTier1 } from '../../src/tier2/projector';
import type { ExecInput } from '../../src/tier2/db';

// The project's Node 20 declarations predate the Node 22 SQLite module.
const { DatabaseSync } = require('node:sqlite');

async function rebuild() {
	const sqlite = new DatabaseSync(':memory:');
	const db = {
		exec(input: ExecInput) {
			if (typeof input === 'string') return sqlite.exec(input);
			const statement = sqlite.prepare(input.sql);
			if (input.rowMode === 'array') statement.setReturnArrays(true);
			const args = input.bind ? [input.bind] : [];
			if (input.returnValue === 'resultRows') return statement.all(...args);
			statement.run(...args);
		},
		close: () => sqlite.close(),
	};
	await applyMigrations(db);
	const result = await projectFromTier1(createFsApp(process.argv[2]) as never, db, { projectionMode: 'full' });
	if (!result.success || result.aborted || result.counts.mappings !== 10_000 || result.counts.concepts < 2_000) {
		throw new Error(JSON.stringify([result.counts, result.errors.slice(0, 2)]));
	}
	console.log(JSON.stringify(result.counts));
	db.close();
}
void rebuild();
