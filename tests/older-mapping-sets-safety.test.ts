/**
 * Review round 1 of issue 210: nothing a person saved may be lost while a set is
 * upgraded, refreshed or converted, and every message says what really happened.
 * Items that also apply to current sets run on both.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as obsidian from 'obsidian';
import { importSssom } from '../src/import/sssom-importer';
import { cancelConversionForSet } from '../src/import/stack/mapping-conversion-ui';
import { cancelConversion, resumeConversion } from '../src/mappings/mapping-conversion';
import { CONVERSION_MARKER_FORMAT, readConversionMarkers, serializeConversionMarker } from '../src/mappings/conversion-marker';
import { MAPPING_SET_UPGRADED } from '../src/mappings/mapping-recipe';
import { parseRemovedReviews, removedReviewsPathFor } from '../src/mappings/removed-reviews';
import { TableReviewStore } from '../src/mappings/table-review-store';
import { planUpgrade, type Upgrade } from '../src/upgrades/file-upgrades';
import { runCli } from '../cli/crosswalker';
import { createFsApp } from '../cli/fs-app';
import { captureIo, installByteFile } from './cli/helpers';
import {
	AC1, AC2, FOLDER, SET, TABLE, addTablePersonal, conversionReady, convert, edges, errorsOf, open, refresh, rowsOf, type Vault,
} from './helpers/older-mapping-sets';

installByteFile();

type Form = 'notes' | 'table';
type Age = 'older' | 'current';
const EACH_AGE: Age[] = ['older', 'current'];
const EACH_FORM: Form[] = ['notes', 'table'];
const EVERY = EACH_AGE.flatMap((age) => EACH_FORM.map((form) => [age, form] as const));

/** An older set, or the same set after one refresh, which makes it a current one. */
async function vaultOf(age: Age, form: Form, edit?: (files: Record<string, string>) => void): Promise<Vault> {
	const vault = open(form === 'notes' ? '0.1.6-notes' : '0.1.6-table', edit);
	if (age === 'current') expect(errorsOf(await refresh(vault, form))).toBe('');
	return vault;
}
const review = (text: string, reviewer: string) => text.split('\n').map((line) => {
	if (!line.includes('\tacme:AC-2\t')) return line;
	const cells = line.split('\t');
	cells.splice(-4, 2, 'approved', reviewer);
	return cells.join('\t');
}).join('\n');
/** Obsidian still answering with what these notes held before the files changed. */
function staleCache(vault: Vault, paths: string[]): () => void {
	const real = vault.app.metadataCache.getFileCache;
	const held = new Map(paths.map((p) => [p, real(vault.app.vault.getAbstractFileByPath(p))]));
	vault.app.metadataCache.getFileCache = (file: { path: string }) => held.get(file.path) ?? real(file);
	return () => { vault.app.metadataCache.getFileCache = real; };
}
async function cw(vault: Vault, source: string, ...more: string[]) {
	const file = path.join(vault.root, 'incoming.sssom.tsv');
	fs.writeFileSync(file, source);
	const cap = captureIo();
	const code = await runCli(['import', '--vault', vault.root, '--source', file, ...(more.includes('--set') ? [] : ['--set', SET]), ...more], cap.io);
	fs.rmSync(file);
	return { code, out: cap.out.join('\n'), err: cap.err.join('\n') };
}
/** Everything but run receipts, which record refused runs too. */
const content = (vault: Vault) => Object.fromEntries(Object.entries(vault.files()).filter(([p]) => !p.includes('/executions/')));

describe('1. a review saved while a table refresh runs', () => {
	const newer = (vault: Vault) => vault.source.replace('Shared logins', 'Other').replace('Access rules', 'Newer rules');
	it.each(EACH_AGE)('is never lost, whenever it is saved (%s table)', async (age) => {
		let refusals = 0;
		for (let moment = 1; moment <= 12; moment++) {
			const vault = await vaultOf(age, 'table');
			const real = vault.app.vault.read;
			let reads = 0;
			vault.app.vault.read = async (file: { path: string }) => {
				const text = await real(file);
				if (file.path === TABLE && (reads += 1) === moment) vault.write(TABLE, review(vault.read(TABLE), 'Casey'));
				return text;
			};
			const result = await refresh(vault, 'table', newer(vault));
			vault.app.vault.read = real;
			if (reads < moment) break;
			expect(vault.read(TABLE)).toContain('Casey');
			if (!result.generation!.success) {
				refusals += 1;
				expect(errorsOf(result)).toMatch(/changed while.*Nothing in it was overwritten\. Run the refresh again/);
			}
			expect(errorsOf(await refresh(vault, 'table', newer(vault)))).toBe('');
			expect(rowsOf(vault.read(TABLE)).find((row) => row.subject_id === 'acme:AC-2')).toMatchObject({ review_status: 'approved', reviewer: 'Casey' });
		}
		expect(refusals).toBeGreaterThan(0);
	});
	it('also keeps the refresh when it lands while a review is being saved', async () => {
		const vault = await vaultOf('current', 'table');
		let land = false;
		const store = new TableReviewStore(vault.app, {
			project: async () => undefined,
			markers: async () => {
				if (land) { land = false; expect(errorsOf(await refresh(vault, 'table', newer(vault)))).toBe(''); }
				return { markers: [], unusable: [] };
			},
		}, TABLE, { saveDelayMs: 60_000 });
		const row = (await store.load()).table.rows.find((r) => r.subject_id === 'acme:AC-2')!;
		store.queueEdit({ row_id: row.row_id, review_status: 'approved' });
		land = true;
		expect(await store.flush()).toMatchObject({ outcome: 'error', message: expect.stringMatching(/changed while.*Your edits are kept/) });
		expect(vault.read(TABLE)).toContain('Newer rules');
		expect(await store.flush()).toMatchObject({ outcome: 'saved', applied: 1 });
		expect(vault.read(TABLE)).toContain('Newer rules');
		expect(rowsOf(vault.read(TABLE)).find((r) => r.subject_id === 'acme:AC-2')).toMatchObject({ review_status: 'approved' });
	});
	it('also keeps an edit to the removed reviews file', async () => {
		const vault = await vaultOf('current', 'table', addTablePersonal);
		const without = vault.source.split('\n').filter((line) => !line.startsWith('acme:AC-1\t')).join('\n');
		expect(errorsOf(await refresh(vault, 'table', without))).toBe('');
		const companion = removedReviewsPathFor(TABLE);
		vault.write(TABLE, review(vault.read(TABLE), 'Casey'));
		const real = vault.app.vault.read;
		let edited = false;
		vault.app.vault.read = async (file: { path: string }) => {
			const text = await real(file);
			if (file.path === companion && !edited) { edited = true; vault.write(companion, vault.read(companion).replace('Sam Example', 'Sam Renamed')); }
			return text;
		};
		const result = await refresh(vault, 'table', without.split('\n').filter((line) => !line.startsWith('acme:AC-2\t')).join('\n'));
		expect(vault.read(companion)).toContain('Sam Renamed');
		expect(errorsOf(result)).toMatch(/changed while/);
		expect(vault.read(TABLE)).toContain('Casey');
	});
});

describe('2. a note that on disk belongs to another set', () => {
	it.each(EACH_AGE)('is not claimed while Obsidian is behind (%s set)', async (age) => {
		const vault = await vaultOf(age, 'notes');
		const restore = staleCache(vault, [AC1]);
		const other = vault.read(AC1).replace(`id: ${SET}`, 'id: iset-other1').replace('title:', 'review_status: approved\nreviewer: Other\ntitle:');
		vault.write(AC1, other);
		const before = content(vault);
		const result = await refresh(vault);
		expect(vault.read(AC1)).toBe(other);
		if (age === 'older') {
			expect(errorsOf(result)).toContain(AC1);
			expect(errorsOf(result)).toMatch(/no longer belongs to this mapping set/);
			expect(content(vault)).toEqual(before);
		} else {
			expect(result.summary.join('\n')).toMatch(new RegExp(`${AC1}[^\n]*Your version was kept`));
		}
		restore();
	});
	it('is not moved either, when a person had renamed the note', async () => {
		const vault = await vaultOf('current', 'notes');
		const mine = 'My renamed note.md';
		await vault.app.vault.rename(vault.app.vault.getAbstractFileByPath(AC1), mine);
		const restore = staleCache(vault, [mine]);
		const other = vault.read(mine).replace(`id: ${SET}`, 'id: iset-other1');
		vault.write(mine, other);
		const result = await refresh(vault);
		expect(vault.read(mine)).toBe(other);
		expect(result.summary.join('\n')).toContain(mine);
		restore();
	});
	it('is not claimed when it holds another mapping of the same set', async () => {
		const vault = await vaultOf('current', 'notes');
		const restore = staleCache(vault, [AC1]);
		const other = vault.read(AC2).replace('title:', 'review_status: approved\nreviewer: Other\ntitle:');
		vault.write(AC1, other);
		await refresh(vault);
		expect(vault.read(AC1)).toBe(other);
		restore();
	});
	it('is not upgraded when only its recipe name differs on disk', async () => {
		const vault = await vaultOf('older', 'notes');
		const restore = staleCache(vault, [AC1]);
		vault.write(AC1, vault.read(AC1).replace('id: sssom-acme-to-beta', 'id: sssom-other-to-beta'));
		const before = content(vault);
		expect(errorsOf(await refresh(vault))).toContain(AC1);
		expect(content(vault)).toEqual(before);
		restore();
	});
	it('is not moved to the trash as a duplicate release record', async () => {
		const vault = await vaultOf('current', 'notes');
		const record = Object.entries(vault.files()).find(([, text]) => text.includes('kind: mapping-set'))!;
		const copy = `${FOLDER}/zz copy.md`;
		await vault.app.vault.create(copy, record[1]);
		const restore = staleCache(vault, [copy]);
		const other = record[1].replace(`id: ${SET}`, 'id: iset-other1');
		vault.write(copy, other);
		await refresh(vault);
		expect(vault.read(copy)).toBe(other);
		restore();
	});
	it('is not moved to the trash by cancelling a conversion', async () => {
		const vault = await vaultOf('current', 'notes');
		const marker = { format: CONVERSION_MARKER_FORMAT, import_set: SET, from: 'table' as const, to: 'notes' as const, phase: 'writing' as const, target_path: FOLDER, source_count: 3, started_at: '', plugin_version: '', path: `${FOLDER}/${SET}.converting.json` };
		await vault.app.vault.create(marker.path, serializeConversionMarker(marker));
		const restore = staleCache(vault, [AC1]);
		vault.write(AC1, vault.read(AC1).replace(`id: ${SET}`, 'id: iset-other1'));
		await cancelConversion(vault.app, marker);
		expect(Object.keys(edges(vault.files()))).toEqual([AC1]);
		restore();
	});
});

describe('3. skipping existing mappings in a table', () => {
	it.each(EACH_AGE)('is refused before a write (%s table)', async (age) => {
		const vault = await vaultOf(age, 'table', addTablePersonal);
		const before = content(vault);
		const run = await cw(vault, vault.source.replace('skos:exactMatch', 'skos:relatedMatch'), '--skip-existing');
		expect(run.code).toBe(1);
		expect(run.err).toMatch(/stored as one table.*without --skip-existing.*new set/);
		expect(content(vault)).toEqual(before);
	});
});

describe('4. a mapping file for another framework pair', () => {
	const file = (...pairs: string[]) => ['subject_id\tpredicate_id\tobject_id\tmapping_justification\tconfidence',
		...pairs.map((pair) => `${pair.replace('>', '\tskos:exactMatch\t')}\tsemapv:ManualMappingCuration\t0.9`), ''].join('\n');
	it.each(EVERY)('is refused before a write (%s %s)', async (age, form) => {
		for (const wrong of [file('gamma:1>delta:1'), file('acme:AC-1>gamma:1')]) {
			// A set whose file declared no release id, so the release check cannot catch it.
			const vault = open(form === 'notes' ? '0.1.5-notes' : '0.1.6-table');
			if (age === 'current') await refresh(vault, form);
			const before = content(vault);
			const result = await refresh(vault, form, wrong);
			expect(errorsOf(result)).toMatch(/This file maps (gamma to delta|acme to gamma), but the mapping set you chose maps acme to beta\./);
			expect(content(vault)).toEqual(before);
			const run = await cw(vault, wrong);
			expect(run.code).toBe(1);
			expect(run.err).toContain('acme to beta');
			expect(content(vault)).toEqual(before);
		}
	});
	it.each(EVERY)('does not refuse what works today (%s %s)', async (age, form) => {
		const legitimate: Array<[string, string]> = [
			['reversed', file('beta:B-10>acme:AC-1')],
			['several pairs, another one first', file('gamma:1>delta:1', 'acme:AC-1>beta:B-10')],
			['other names in the header', `# subject_source: "acme-catalog"\n# object_source: "beta-catalog"\n${file('acme:AC-1>beta:B-10')}`],
			['new prefixes under the same names', `# subject_source: "acme"\n# object_source: "beta"\n${file('acme-v2:AC-1>beta-v2:B-10')}`],
		];
		for (const [name, source] of legitimate) {
			const vault = await vaultOf(age, form);
			const result = await importSssom(vault.app, source, null, null, { importSet: { id: SET }, mappingForm: form, outputFolder: FOLDER });
			expect([name, errorsOf(result)]).toEqual([name, '']);
		}
	});
});

describe('5. a source framework whose name ends in "-to"', () => {
	it.each([['0.1.3-ends-in-to-notes', 'notes'], ['0.1.6-ends-in-to-notes', 'notes'], ['0.1.6-ends-in-to-table', 'table']] as const)('%s is upgraded', async (name, form) => {
		const vault = open(name);
		const result = await refresh(vault, form, vault.source.replaceAll('acme', 'acme-to'));
		expect(errorsOf(result)).toBe('');
		expect(result.summary).toContain(MAPPING_SET_UPGRADED);
	});
});

const failProcess = (vault: Vault, nth: number) => {
	const real = vault.app.vault.process;
	let writes = 0;
	vault.app.vault.process = async (file: unknown, fn: unknown) => {
		if ((writes += 1) === nth) throw new Error('disk full');
		return real(file, fn);
	};
	return () => { vault.app.vault.process = real; };
};

describe('6 and 11. an interrupted upgrade', () => {
	it('checks files that were already upgraded when it is run again', async () => {
		const vault = open('0.1.6-notes');
		const restore = failProcess(vault, 2);
		const failed = errorsOf(await refresh(vault));
		restore();
		expect(failed).toMatch(/could not finish upgrading.*cw-acme-ac-2.*disk full.*1 of 3 files.*Try again to finish/);
		vault.write(AC1, vault.read(AC1).replace('title: "acme:AC-1 -> beta:B-10"', 'title: EDITED'));
		const before = content(vault);
		const retried = errorsOf(await refresh(vault));
		expect(retried).toContain(`${AC1}: Change its title property back to "acme:AC-1 -> beta:B-10".`);
		expect(content(vault)).toEqual(before);
	});
	it('reports every file that needs attention at once', async () => {
		const vault = open('0.1.6-notes', (files) => {
			for (const file of Object.keys(edges(files))) files[file] = files[file].replace(/^title: .*$/m, 'title: Mine');
		});
		const before = content(vault);
		const message = errorsOf(await refresh(vault));
		expect(message).toContain('3 files need attention');
		expect(message.split('\n').slice(1)).toHaveLength(3);
		expect(content(vault)).toEqual(before);
	});
});

it('11. names at most ten files in full and counts the rest', async () => {
	const vault = open('0.1.6-notes', (files) => { for (let i = 10; i < 23; i++) files[`Many/${i}.md`] = 'text\n'; });
	const step: Upgrade = {
		what: 'mapping set', instead: 'import the mapping file as a new set', recipe: { id: '', hash: '', recipe_document_digest: '' },
		check: () => ({ problem: 'Put it back' }), prepare: async () => undefined,
	};
	const message = await planUpgrade(vault.app, step, [...Array(13).keys()].map((i) => `Many/${i + 10}.md`)).catch((error: Error) => error.message) as string;
	const lines = message.split('\n');
	expect(lines[0]).toMatch(/13 files need attention before that\. The upgrade changed nothing\. Fix them and try again, or import the mapping file as a new set\.$/);
	expect(lines.slice(1)).toEqual([...[...Array(10).keys()].map((i) => `Many/${i + 10}.md: Put it back.`), 'And 3 more files.']);
});

describe('7. a conversion that cannot start', () => {
	it.each(EACH_FORM)('leaves an older set of %s unchanged when something is in the way', async (form) => {
		const vault = open(form === 'notes' ? '0.1.6-notes' : '0.1.6-table', (files) => {
			if (form === 'table') files[AC1] = 'My own note.\n';
			else conversionReady(files);
		});
		if (form === 'notes') vault.app.vault.adapter.exists = ((real) => async (p: string) => p === TABLE || real(p))(vault.app.vault.adapter.exists);
		const before = content(vault);
		const result = await convert(vault, form === 'notes' ? 'table' : 'notes');
		expect(result).toMatchObject({ ok: false, phaseReached: 'not-started' });
		expect(content(vault)).toEqual(before);
	});
	it('says that the set was upgraded when a later step fails', async () => {
		const vault = open('0.1.6-notes');
		const real = vault.app.vault.create;
		vault.app.vault.create = async () => { throw new Error('disk full'); };
		const result = await convert(vault, 'table');
		vault.app.vault.create = real;
		expect(result).toMatchObject({ ok: false, phaseReached: 'not-started' });
		expect(vault.read(AC1)).toContain('recipe_document_digest');
		expect(result.reason).toContain(MAPPING_SET_UPGRADED);
		expect(await convert(vault, 'table')).toMatchObject({ ok: true, rows: 3 });
	});
	it('says that the set was upgraded when the refresh after it fails', async () => {
		const vault = open('0.1.6-notes');
		const result = await importSssom(vault.app, vault.source, null, null, { importSet: { id: SET }, overwriteMode: 'error' });
		expect(result.generation!.success).toBe(false);
		expect(vault.read(AC1)).toContain('recipe_document_digest');
		expect(errorsOf(result)).toContain(MAPPING_SET_UPGRADED);
	});
	it('really leaves the table alone when removed reviews cannot be saved', async () => {
		const vault = open('0.1.6-table', addTablePersonal);
		const table = vault.read(TABLE);
		vault.app.vault.create = async () => { throw new Error('disk full'); };
		const result = await refresh(vault, 'table', vault.source.split('\n').filter((line) => !line.startsWith('acme:AC-1\t')).join('\n'));
		expect(errorsOf(result)).toMatch(/Could not save removed reviews.*so the mapping table was not changed/);
		expect(vault.read(TABLE)).toBe(table);
	});
});

describe('8. a recipe copy that is saved damaged', () => {
	it.each(EACH_FORM)('stops the upgrade before a file is stamped (%s)', async (form) => {
		const vault = open(form === 'notes' ? '0.1.6-notes' : '0.1.6-table');
		const before = content(vault);
		const real = vault.app.vault.adapter.write;
		vault.app.vault.adapter.write = async (p: string, text: string) => real(p, p.includes('/import-sets/') ? text.slice(0, 40) : text);
		expect(errorsOf(await refresh(vault, form))).toMatch(/could not save the settings.*its files were not changed/);
		for (const [file, text] of Object.entries(before)) expect(vault.read(file)).toBe(text);
		vault.app.vault.adapter.write = real;
		expect(errorsOf(await refresh(vault, form))).toBe('');
		expect(errorsOf(await refresh(vault, form))).toBe('');
	});
});

describe('9. finishing a 0.1.6 conversion while Obsidian is behind', () => {
	it.each(['0.1.6-interrupted-to-notes', '0.1.6-interrupted-to-table'])('%s does not ask for a backup', async (name) => {
		const vault = open(name);
		staleCache(vault, Object.keys(edges(vault.files())));
		const [marker] = await readConversionMarkers(vault.app);
		const result = await resumeConversion(vault.app, {}, marker);
		expect(result.reason).toBeUndefined();
		expect(result).toMatchObject({ ok: true, rows: 3 });
	});
});

it.each([['0.1.6-notes', 'table'], ['0.1.6-table', 'notes'], ['0.1.6-notes', 'refresh']] as const)('9. %s to %s is not stopped while Obsidian reads the upgraded files again', async (name, to) => {
	const vault = open(name);
	const reading = new Set<string>();
	const cache = vault.app.metadataCache.getFileCache;
	vault.app.metadataCache.getFileCache = (file: { path: string }) => reading.has(file.path) ? null : cache(file);
	const later = (file: { path: string }) => { reading.add(file.path); setTimeout(() => reading.delete(file.path), 150); };
	for (const method of ['process', 'create'] as const) {
		const real = vault.app.vault[method];
		vault.app.vault[method] = async (target: { path: string } | string, value: unknown) => {
			const done = await real(target, value);
			later(typeof target === 'string' ? { path: target } : target);
			return done;
		};
	}
	if (to === 'refresh') {
		const refreshed = await refresh(vault);
		expect(errorsOf(refreshed)).toBe('');
		expect(refreshed.generation).toMatchObject({ created: [], updated: expect.arrayContaining([AC1, AC2]) });
		return;
	}
	const result = await convert(vault, to);
	expect(result.reason).toBeUndefined();
	expect(result).toMatchObject({ ok: true, rows: 3 });
});

describe('10. an unrelated damaged set', () => {
	it.each(EVERY)('does not stop cw from refreshing a healthy one (%s %s)', async (age, form) => {
		const vault = await vaultOf(age, form);
		const damaged = open('0.1.6-notes');
		for (const [i, [file, text]] of Object.entries(edges(damaged.files())).entries()) {
			fs.mkdirSync(path.join(vault.root, 'Elsewhere'), { recursive: true });
			vault.write(`Elsewhere/${path.basename(file)}`, text.replace(`id: ${SET}`, 'id: iset-broken').replace(/sssom:cw/g, 'sssom:zz').replace('scheme: endpoint-v1', i ? 'scheme: endpoint-v1' : 'scheme: set-qualified-v1'));
		}
		const run = await cw(vault, vault.source);
		expect(run.err).toBe('');
		expect(run.code).toBe(0);
	});
});

describe('a table refresh that changes nothing', () => {
	it('does not write the file', async () => {
		const vault = await vaultOf('older', 'table', addTablePersonal);
		expect(errorsOf(await refresh(vault, 'table'))).toBe('');
		const before = content(vault);
		const second = await refresh(vault, 'table');
		expect(second.generation).toMatchObject({ success: true, upToDate: [TABLE] });
		expect(content(vault)).toEqual(before);
		expect((await cw(vault, vault.source)).out).toContain(': 0 written.');
	});
});

describe('round 2, 1. a decision withdrawn while its mapping is being removed', () => {
	const COMPANION = removedReviewsPathFor(TABLE);
	const without = (vault: Vault) => vault.source.split('\n').filter((line) => !line.startsWith('acme:AC-2\t')).join('\n');
	const kept = (vault: Vault) => fs.existsSync(path.join(vault.root, COMPANION)) ? parseRemovedReviews(vault.read(COMPANION), SET, COMPANION).entries : [];
	const active = (vault: Vault) => rowsOf(vault.read(TABLE)).find((row) => row.subject_id === 'acme:AC-2');
	/** Replace the approval in the table by what the person decides next. */
	const DECISIONS: Array<[string, (text: string) => string, string | undefined]> = [
		['proposed', (text) => text.replace('\tapproved\tCasey\t', '\tproposed\t\t'), 'proposed'],
		['cleared', (text) => text.replace('\tapproved\tCasey\t', '\t\t\t'), undefined],
		['deprecated', (text) => text.replace('\tapproved\tCasey\t', '\tdeprecated\tCasey\t'), 'deprecated'],
	];
	/** An approved mapping leaves the source, and the decision changes after the removed reviews file was written. */
	async function interrupted(age: Age, decide: (text: string) => string, spoil?: (vault: Vault) => void): Promise<{ vault: Vault; failed: string }> {
		const vault = await vaultOf(age, 'table');
		vault.write(TABLE, review(vault.read(TABLE), 'Casey'));
		const real = vault.app.vault.create;
		vault.app.vault.create = async (p: string, text: string) => {
			const file = await real(p, text);
			if (p === COMPANION) { vault.write(TABLE, decide(vault.read(TABLE))); spoil?.(vault); }
			return file;
		};
		const result = await refresh(vault, 'table', without(vault));
		vault.app.vault.create = real;
		expect(result.generation!.success).toBe(false);
		return { vault, failed: errorsOf(result) };
	}
	describe.each(EACH_AGE)('%s table', (age) => {
		it.each(DECISIONS)('stays %s when the mapping returns', async (_name, decide, status) => {
			const { vault, failed } = await interrupted(age, decide);
			expect(failed).toMatch(/changed while.*Run the refresh again/);
			expect(kept(vault)).toEqual([]);
			expect(errorsOf(await refresh(vault, 'table', without(vault)))).toBe('');
			expect(active(vault)).toBeUndefined();
			expect(errorsOf(await refresh(vault, 'table'))).toBe('');
			expect(active(vault)!.review_status ?? 'none').toBe(status === 'deprecated' ? 'deprecated' : 'none');
		});
		it.each(DECISIONS)('is never replaced by the older approval when that cannot be taken back (%s)', async (_name, decide) => {
			const { vault, failed } = await interrupted(age, decide, (v) => {
				v.app.vault.process = ((real) => async (file: { path: string }, fn: unknown) => {
					if (file.path === COMPANION) throw new Error('locked');
					return real(file, fn);
				})(v.app.vault.process);
			});
			expect(failed).toMatch(/could not be taken back/);
			expect(kept(vault)).toHaveLength(1);
			const reopened = { ...vault, app: createFsApp(vault.root) };
			const dropped = await refresh(reopened, 'table', without(vault));
			expect(errorsOf(dropped)).toBe('');
			expect(dropped.summary.join('\n')).toMatch(/more than one decision for 1 mapping: acme:AC-2 to beta:B-20/);
			const returned = await refresh(reopened, 'table');
			expect(active(vault)!.review_status).toBeUndefined();
			expect(returned.summary.join('\n')).toMatch(/more than one decision for 1 mapping: acme:AC-2 to beta:B-20.*does not restore/);
			expect(kept(vault).length).toBeGreaterThan(1);
		});
	});
	it('takes back only its own line when someone edited the file meanwhile', async () => {
		const { vault } = await interrupted('current', DECISIONS[0][1], (v) => {
			const lines = v.read(COMPANION).trimEnd().split('\n');
			v.write(COMPANION, [...lines, lines[lines.length - 1].replace(/acme:AC-2/g, 'acme:AC-9').replace('Casey', 'Someone')].join('\n') + '\n');
		});
		expect(kept(vault).map((entry) => [entry.subject_id, entry.reviewer])).toEqual([['acme:AC-9', 'Someone']]);
	});
	it('finishes a cleanup that failed on the next refresh', async () => {
		const vault = await vaultOf('current', 'table');
		vault.write(TABLE, review(vault.read(TABLE), 'Casey'));
		await refresh(vault, 'table', without(vault));
		const real = vault.app.vault.process;
		vault.app.vault.process = async (file: { path: string }, fn: unknown) => {
			if (file.path === COMPANION) throw new Error('locked');
			return real(file, fn);
		};
		const restored = await refresh(vault, 'table');
		expect(restored.summary.join('\n')).toMatch(/until the next refresh/);
		expect([active(vault)!.reviewer, kept(vault).length]).toEqual(['Casey', 1]);
		vault.app.vault.process = real;
		expect(errorsOf(await refresh(vault, 'table'))).toBe('');
		expect([active(vault)!.reviewer, kept(vault).length]).toEqual(['Casey', 0]);
	});
});

describe('round 2, 2. mapping files whose ids are web addresses', () => {
	const file = (head: [string, string] | undefined, ...pairs: Array<[string, string]>) => [
		...(head ? [`# subject_source: "${head[0]}"`, `# object_source: "${head[1]}"`] : []),
		'subject_id\tpredicate_id\tobject_id\tmapping_justification\tconfidence',
		...pairs.map(([from, to]) => `${from}\tskos:exactMatch\t${to}\tsemapv:ManualMappingCuration\t0.9`), ''].join('\n');
	const one = (n: number): [string, string] => [`https://one.test/cat/${n}`, `https://two.test/cat/${n}`];
	const other = (n: number): [string, string] => [`https://three.test/cat/${n}`, `https://four.test/cat/${n}`];
	it.each([['notes', true], ['table', true], ['notes', false], ['table', false]] as const)('a wrong one is refused (%s, frameworks declared: %s)', async (form, declared) => {
		const vault = open('0.1.6-table', (files) => { for (const p of Object.keys(files)) if (p.startsWith('_crosswalker/')) delete files[p]; });
		const created = await importSssom(vault.app, file(declared ? ['alpha', 'beta'] : undefined, one(1), one(2)), null, null, { importSet: 'new', mappingForm: form });
		const id = created.generation!.importSetId!;
		const before = content(vault);
		const run = await cw(vault, file(declared ? ['gamma', 'delta'] : undefined, other(1), other(2)), '--set', id);
		expect(run.code).toBe(1);
		expect(run.err).toMatch(/Nothing was changed\. Choose the set this file belongs to/);
		expect(content(vault)).toEqual(before);
		for (const [name, source] of [
			['same', file(declared ? ['alpha', 'beta'] : undefined, one(1), one(3))],
			['reversed', file(undefined, [one(1)[1], one(1)[0]])],
			['several pairs', file(undefined, other(1), one(1))],
			['other names', file(['gamma', 'delta'], one(1))],
		] as const) expect([name, errorsOf(await importSssom(vault.app, source, null, null, { importSet: { id }, mappingForm: form }))]).toEqual([name, '']);
	});
	it('cw names the table it wrote', async () => {
		const vault = await vaultOf('current', 'table');
		const run = await cw(vault, vault.source.replace('subject_source: "acme"', 'subject_source: "acme-catalog"').replace('Access rules', 'Newer rules'));
		expect(run.out).toContain(`into ${TABLE}: 3 written.`);
	});
});

describe('round 2, 3 and 6. what a note on disk has to prove', () => {
	it.each(EACH_AGE)('a note without an ownership record is not taken over while Obsidian is behind (%s set)', async (age) => {
		const vault = await vaultOf(age, 'notes');
		const restore = staleCache(vault, [AC1]);
		const unowned = vault.read(AC1).replace(/ {2}import_set:\n(?: {4}.*\n)*/, '').replace('title:', 'review_status: approved\nreviewer: Alex\ntitle:');
		if (age === 'older') {
			// Straight after the last upgrade write, so only the refresh is left to notice.
			const real = vault.app.vault.process;
			let writes = 0;
			vault.app.vault.process = async (file: unknown, fn: unknown) => {
				const done = await real(file, fn);
				if ((writes += 1) === 3) vault.write(AC1, unowned);
				return done;
			};
		} else vault.write(AC1, unowned);
		await refresh(vault);
		expect(vault.read(AC1)).toBe(unowned);
		restore();
	});
	it('nor one that lost its id', async () => {
		const vault = await vaultOf('current', 'notes');
		const restore = staleCache(vault, [AC1]);
		const nameless = vault.read(AC1).replace(/^curie: .*\n/m, '').replace('title:', 'reviewer: Alex\ntitle:');
		vault.write(AC1, nameless);
		await refresh(vault);
		expect(vault.read(AC1)).toBe(nameless);
		restore();
	});
	it.each(EACH_AGE)('spaces around a recorded id do not matter (%s set)', async (age) => {
		const vault = await vaultOf(age, 'notes');
		vault.write(AC1, vault.read(AC1).replace(/^curie: "(.*)"$/m, 'curie: "  $1 "').replace('Access policy', 'Older words'));
		const result = await refresh(vault);
		expect([errorsOf(result), result.generation!.conflicts ?? []]).toEqual(['', []]);
		expect(vault.read(AC1)).toContain('Access policy');
	});
});

describe('round 2, 4. cancelling a conversion to a table', () => {
	const marker = { format: CONVERSION_MARKER_FORMAT, import_set: SET, from: 'notes' as const, to: 'table' as const, phase: 'verifying' as const, target_path: TABLE, source_count: 3, started_at: '2026-01-01T00:00:00.000Z', plugin_version: '', path: `${FOLDER}/${SET}.converting.json` };
	const table = (set: string, produced = '2026-10-01') => open('0.1.6-table', addTablePersonal).read(TABLE).replaceAll(SET, set).replace('2026-10-01', produced);
	const removable = (vault: Vault) => { vault.app.vault.adapter.remove = async (p: string) => fs.rmSync(path.join(vault.root, p)); };
	it.each([
		['another set', table('iset-other1')],
		['this set, but an earlier table', table(SET, '2025-10-01')],
		['something unreadable', 'My own list\n'],
	])('leaves a table of %s in place', async (_name, text) => {
		const vault = await vaultOf('current', 'notes');
		await vault.app.vault.create(marker.path, serializeConversionMarker(marker));
		await vault.app.vault.create(TABLE, text);
		removable(vault);
		await vault.app.vault.adapter.write(`${TABLE}.tmp`, table('iset-other1'));
		const before = content(vault);
		await expect(cancelConversion(vault.app, marker)).rejects.toThrow(/does not hold the table this conversion wrote.*Nothing was moved or deleted.*cancel again/);
		expect(content(vault)).toEqual(before);
		// The advice works: once the file is out of the way, cancelling finishes.
		await vault.app.vault.rename(vault.app.vault.getAbstractFileByPath(TABLE), 'Mine.tsv');
		await cancelConversion(vault.app, marker);
		expect(await readConversionMarkers(vault.app)).toEqual([]);
		expect(vault.read('Mine.tsv')).toBe(text);
		expect(vault.read(`${TABLE}.tmp`)).toContain('iset-other1');
	});
	it('tells the person why, instead of blaming an open file', async () => {
		const vault = await vaultOf('current', 'notes');
		await vault.app.vault.create(marker.path, serializeConversionMarker(marker));
		await vault.app.vault.create(TABLE, 'My own list\n');
		const notice = jest.spyOn(obsidian, 'Notice').mockImplementation((() => ({})) as never);
		await cancelConversionForSet(vault.app, SET, 'my set', () => undefined);
		expect(notice.mock.calls.map(([text]) => String(text)).join()).toMatch(/does not hold the table this conversion wrote/);
		notice.mockRestore();
	});
	it('still removes what the conversion wrote', async () => {
		const vault = await vaultOf('current', 'notes');
		await vault.app.vault.create(marker.path, serializeConversionMarker(marker));
		await vault.app.vault.create(TABLE, table(SET));
		removable(vault);
		await vault.app.vault.adapter.write(`${TABLE}.tmp`, table(SET));
		await cancelConversion(vault.app, marker);
		expect(Object.keys(vault.files()).filter((p) => p.startsWith(TABLE) || p === marker.path)).toEqual([]);
	});
});

it.each(EACH_AGE)('round 2, 5. a table moved while the refresh runs is not written twice (%s)', async (age) => {
	let refused = 0;
	const vault = await vaultOf(age, 'table');
	for (let moment = 1; moment <= 8; moment++) {
		const real = vault.app.vault.read;
		let reads = 0;
		vault.app.vault.read = async (file: { path: string }) => {
			const text = await real(file);
			if (file.path === TABLE && (reads += 1) === moment) await vault.app.vault.rename(vault.app.vault.getAbstractFileByPath(TABLE), 'Moved.mapping-table.tsv');
			return text;
		};
		const result = await refresh(vault, 'table', vault.source.replace('Access rules', `Rules ${moment}`));
		vault.app.vault.read = real;
		if (reads < moment) break;
		expect(Object.keys(vault.files()).filter((p) => p.endsWith('.mapping-table.tsv'))).toEqual(['Moved.mapping-table.tsv']);
		// Moved before the table was found: refreshed where it is now. Moved later: refused.
		if (!result.generation!.success) { refused += 1; expect(errorsOf(result)).toMatch(/moved|changed while/); }
		else expect(vault.read('Moved.mapping-table.tsv')).toContain(`Rules ${moment}`);
		expect(errorsOf(await refresh(vault, 'table'))).toBe('');
		await vault.app.vault.rename(vault.app.vault.getAbstractFileByPath('Moved.mapping-table.tsv'), TABLE);
	}
	expect(refused).toBeGreaterThan(0);
});
