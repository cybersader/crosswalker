/**
 * Issue 210: mapping sets made by releases 0.1.3 to 0.1.6 refresh and convert.
 * Every vault here was written by that release's own code. See
 * tests/fixtures/older-mapping-sets/README.md.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { importSssom, knownSssomRecipeDigests } from '../src/import/sssom-importer';
import { importSetRecipePath } from '../src/import/import-set-recipes';
import { resumeConversion } from '../src/mappings/mapping-conversion';
import { readConversionMarkers } from '../src/mappings/conversion-marker';
import { MAPPING_SET_UPGRADED } from '../src/mappings/mapping-recipe';
import { findUpgrade } from '../src/upgrades/file-upgrades';
import { MAPPING_PRESETS } from '../src/import/recipe-registry';
import { importMappingSlots, type MappingRunDependencies } from '../src/import/stack/stack-run';
import { mappingSlotRunChoices } from '../src/import/stack/stack-persistence';
import { runCli } from '../cli/crosswalker';
import { captureIo, installByteFile } from './cli/helpers';
import {
	AC1, AC2, DIGEST, FOLDER, HASH, NOTE_SETS, SET, TABLE, TABLE_SETS,
	addPersonal, addTablePersonal, conversionReady, convert, edges, errorsOf, open, parts, refresh, rowsOf, stampOf, type Vault,
} from './helpers/older-mapping-sets';

installByteFile();

describe('refreshing notes from 0.1.3 to 0.1.6', () => {
	it.each(NOTE_SETS)('%s keeps everything outside the Crosswalker record', async (name) => {
		const vault = open(name, addPersonal);
		const before = vault.files();
		const result = await refresh(vault);
		expect(errorsOf(result)).toBe('');
		expect(result.generation).toMatchObject({ success: true, created: [], skipped: [] });
		expect(result.generation!.conflicts ?? []).toEqual([]);
		expect(result.summary.filter((line) => line === MAPPING_SET_UPGRADED)).toHaveLength(1);
		const after = vault.files();
		expect(Object.keys(edges(after))).toEqual(Object.keys(edges(before)));
		for (const file of Object.keys(edges(before))) {
			const [was, is] = [parts(before[file]), parts(after[file])];
			expect(is.body).toBe(was.body);
			// 0.1.6 wrote a converted confidence as text; every refresh writes the number.
			if (name === '0.1.6-table-to-notes' && was.own.sssom_confidence) was.own.sssom_confidence = Number(was.own.sssom_confidence);
			expect(is.own).toEqual(was.own);
			expect(Object.keys(is.own)).toEqual(Object.keys(was.own));
			expect(is.record.recipe).toEqual({ id: 'sssom-acme-to-beta', hash: HASH, recipe_document_digest: expect.stringMatching(new RegExp(`^${DIGEST}`)) });
			expect(is.record.import_set).toEqual(was.record.import_set);
		}
		expect(after['Notes/plan.md']).toBe(before['Notes/plan.md']);
		// Only the recipe copy and the release record every set has are new files.
		const added = Object.keys(after).filter((p) => !(p in before));
		expect(added).toHaveLength(2);
		expect(added).toContain(importSetRecipePath(SET, parts(after[AC1]).record.recipe.recipe_document_digest));
	});

	it('is a no-op the second time, and says nothing about an upgrade', async () => {
		const vault = open('0.1.6-notes', addPersonal);
		await refresh(vault);
		const after = vault.files();
		const second = await refresh(vault);
		expect(second.generation).toMatchObject({ success: true, created: [], updated: [], errors: [] });
		expect(second.summary).not.toContain(MAPPING_SET_UPGRADED);
		expect(vault.files()).toEqual(after);
	});

	it('still applies a changed source file, and upgrades a mapping the file dropped', async () => {
		const vault = open('0.1.6-notes', addPersonal);
		const source = vault.source.replace('Account review', 'Account inspection').split('\n').filter((l) => !l.includes('AC-3(1)')).join('\n');
		const dropped = Object.keys(edges(vault.files())).find((p) => p.includes('ac-3'))!;
		const was = vault.read(dropped);
		expect(errorsOf(await refresh(vault, 'notes', source))).toBe('');
		expect(parts(vault.read(AC2)).own.subject_label).toBe('Account inspection');
		expect(parts(vault.read(AC1)).own).toMatchObject({ review_status: 'approved', reviewer: 'Sam Example', ticket: 'SEC-42' });
		// The kept mapping gains one line and nothing else.
		expect(vault.read(dropped).split('\n').filter((l) => !l.includes('recipe_document_digest')).join('\n')).toBe(was);
		expect((await refresh(vault, 'notes', source)).summary).not.toContain(MAPPING_SET_UPGRADED);
	});

	it('leaves existing notes alone when they are skipped, and still upgrades them later', async () => {
		const vault = open('0.1.6-notes', addPersonal);
		const before = edges(vault.files());
		const source = `${vault.source}acme:AC-4\tNew\tskos:exactMatch\tbeta:B-40\tNew\tsemapv:ManualMappingCuration\t0.7\n`;
		const skipped = await importSssom(vault.app, source, null, null, { importSet: { id: SET }, overwriteMode: 'skip' });
		expect(errorsOf(skipped)).toBe('');
		expect(skipped.generation!.created).toHaveLength(1);
		expect(skipped.summary).not.toContain(MAPPING_SET_UPGRADED);
		expect(edges(vault.files())).toMatchObject(before);
		const replaced = await refresh(vault, 'notes', source);
		expect(errorsOf(replaced)).toBe('');
		expect(replaced.summary).toContain(MAPPING_SET_UPGRADED);
		expect(parts(vault.read(AC1)).own).toEqual(parts(before[AC1]).own);
	});

	it('keeps Windows line endings in a note it only upgrades', async () => {
		const vault = open('0.1.6-notes');
		const dropped = Object.keys(edges(vault.files())).find((p) => p.includes('ac-3'))!;
		vault.write(dropped, vault.read(dropped).replace(/\n/g, '\r\n'));
		expect(errorsOf(await refresh(vault, 'notes', vault.source.split('\n').filter((l) => !l.includes('AC-3(1)')).join('\n')))).toBe('');
		expect(vault.read(dropped)).toContain('recipe_document_digest');
		expect(vault.read(dropped).replace(/\r\n/g, '')).not.toContain('\n');
	});

	it('recognises framework names that contain "-to-"', () => {
		const record = { recipe: { id: 'sssom-a-to-b-to-c', hash: '' }, import_set: { id: SET, ontology: 'sssom' } };
		const digests = [knownSssomRecipeDigests('a', 'b-to-c')[4], knownSssomRecipeDigests('a-to-b', 'c')[4]];
		expect(digests[0]).not.toBe(digests[1]);
		const upgrades = digests.map((hash) => findUpgrade({ ...record, recipe: { ...record.recipe, hash } }));
		expect(upgrades[0]!.recipe.recipe_document_digest).not.toBe(upgrades[1]!.recipe.recipe_document_digest);
		expect(findUpgrade({ ...record, recipe: { ...record.recipe, hash: HASH } })).toBeUndefined();
	});

});

describe('framework stacks and the command line', () => {
	it('a stack offers the refresh of a set an older stack run recorded', () => {
		expect(knownSssomRecipeDigests('acme', 'beta')).toContain(HASH);
		const fact = { importSetId: SET, sourceDigest: 'before', recipeDigest: HASH, sourceName: 'acme.tsv' };
		expect(mappingSlotRunChoices('acme', 'beta', fact, true, 'after', HASH)).toEqual({ choices: ['refresh', 'new'], selected: 'new' });
	});
	it('a stack refresh of a notes set shows the real refusal', async () => {
		const vault = open('0.1.0-notes');
		const mapping = MAPPING_PRESETS.find((item) => item.kind === 'built-in')!;
		const dependencies: MappingRunDependencies = {
			log: () => undefined, listSets: async () => [], readBytes: async () => new Uint8Array(),
			importRows: async (_tsv, options) => importSssom(vault.app, vault.source, null, null, options),
		};
		await expect(importMappingSlots([mapping], [], new Map(), dependencies, [],
			new Map([[mapping.id, { mode: 'refresh' as const, setId: SET, folder: FOLDER }]])))
			.rejects.toThrow(/could not be imported\. This mapping set was made by an older version of Crosswalker/);
	});
	it.each([['0.1.3-notes', 'notes'], ['0.1.6-table', 'table']])('cw import --set refreshes %s', async (name) => {
		const vault = open(name);
		const source = path.join(vault.root, 'acme.sssom.tsv');
		fs.writeFileSync(source, vault.source);
		const run = async () => {
			const cap = captureIo();
			const code = await runCli(['import', '--vault', vault.root, '--source', source, '--set', SET], cap.io);
			return { code, text: JSON.stringify(cap) };
		};
		const first = await run();
		expect(first).toMatchObject({ code: 0, text: expect.stringContaining(MAPPING_SET_UPGRADED) });
		expect(first.text).toContain('3 written');
		const second = await run();
		expect(second.code).toBe(0);
		expect(second.text).not.toContain(MAPPING_SET_UPGRADED);
	});
});

describe('refreshing tables from 0.1.6', () => {
	it.each(TABLE_SETS)('%s keeps every row and review', async (name) => {
		const vault = open(name, addTablePersonal);
		const before = rowsOf(vault.read(TABLE));
		expect(before.find((row) => row.subject_id === 'acme:AC-1')).toMatchObject({ review_status: 'approved', notes: { review_notes: 'Checked' }, extra: { ticket: 'SEC-42' } });
		const result = await refresh(vault, 'table');
		expect(errorsOf(result)).toBe('');
		expect(result.summary.filter((line) => line === MAPPING_SET_UPGRADED)).toHaveLength(1);
		const text = vault.read(TABLE);
		expect(rowsOf(text)).toEqual(before);
		expect(stampOf(text)).toEqual({ id: 'sssom-acme-to-beta', hash: HASH, recipe_document_digest: expect.stringMatching(new RegExp(`^${DIGEST}`)) });
		const second = await refresh(vault, 'table');
		expect(errorsOf(second)).toBe('');
		expect(second.summary).not.toContain(MAPPING_SET_UPGRADED);
		expect(rowsOf(vault.read(TABLE))).toEqual(before);
	});
});

describe('converting older sets', () => {
	it.each(NOTE_SETS)('%s converts to a table and back with its review', async (name) => {
		const vault = open(name, conversionReady);
		const before = edges(vault.files());
		const table = await convert(vault, 'table');
		expect(table.reason).toBeUndefined();
		expect(table).toMatchObject({ ok: true, rows: 3, reviewsCarried: 1, warnings: [MAPPING_SET_UPGRADED] });
		expect(rowsOf(vault.read(TABLE)).find((row) => row.subject_id === 'acme:AC-1')).toMatchObject({
			review_status: 'approved', reviewer: 'Sam Example', notes: { review_notes: 'Checked: both sides' }, extra: { ticket: 'SEC-42' }, confidence: '0.9',
		});
		const notes = await convert(vault, 'notes');
		expect(notes.reason).toBeUndefined();
		expect(notes.warnings).toEqual([]);
		const after = edges(vault.files());
		expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
		for (const file of Object.keys(before)) {
			const [was, is] = [parts(before[file]), parts(after[file])];
			expect(is.body).toBe(was.body);
			if (was.own.sssom_confidence) was.own.sssom_confidence = String(was.own.sssom_confidence);
			expect(is.own).toEqual(was.own);
		}
	});

	it.each(TABLE_SETS)('%s converts to notes', async (name) => {
		const vault = open(name, addTablePersonal);
		const result = await convert(vault, 'notes');
		expect(result.reason).toBeUndefined();
		expect(result).toMatchObject({ ok: true, rows: 3, reviewsCarried: 1, warnings: [MAPPING_SET_UPGRADED] });
		expect(parts(vault.read(AC1)).own).toMatchObject({ review_status: 'approved', reviewer: 'Sam Example', review_notes: 'Checked', ticket: 'SEC-42' });
	});
});

describe('stopping part way', () => {
	/** Fail the nth note write from here on, as a full disk or a locked file would. */
	const failFrom = (vault: Vault, nth: number) => {
		const real = vault.app.vault.process;
		let writes = 0;
		vault.app.vault.process = async (file: unknown, fn: unknown) => {
			if ((writes += 1) >= nth) throw new Error('disk full');
			return real(file, fn);
		};
		return () => { vault.app.vault.process = real; };
	};
	it.each([1, 2, 3])('a refresh that fails at upgrade write %i can be run again', async (nth) => {
		const vault = open('0.1.6-notes', addPersonal);
		const before = vault.files();
		const restore = failFrom(vault, nth);
		const failed = await refresh(vault);
		expect(failed.generation!.success).toBe(false);
		const stamped = Object.values(edges(vault.files())).filter((text) => text.includes('recipe_document_digest')).length;
		expect(stamped).toBe(nth - 1);
		restore();
		const retried = await refresh(vault);
		expect(errorsOf(retried)).toBe('');
		expect(retried.summary).toContain(MAPPING_SET_UPGRADED);
		for (const [file, text] of Object.entries(edges(before))) {
			expect(parts(vault.read(file)).own).toEqual(parts(text).own);
			expect(parts(vault.read(file)).body).toBe(parts(text).body);
		}
	});
	it('a conversion that fails during the upgrade can be started again', async () => {
		const vault = open('0.1.6-notes', conversionReady);
		const restore = failFrom(vault, 2);
		const failed = await convert(vault, 'table');
		expect(failed).toMatchObject({ ok: false, phaseReached: 'not-started' });
		expect(await readConversionMarkers(vault.app)).toEqual([]);
		restore();
		expect(await convert(vault, 'table')).toMatchObject({ ok: true, rows: 3, reviewsCarried: 1 });
	});
	it('changes nothing when the recipe copy cannot be saved', async () => {
		const vault = open('0.1.6-notes');
		const before = vault.files();
		vault.app.vault.adapter.write = async () => { throw new Error('read-only'); };
		const result = await refresh(vault);
		expect(errorsOf(result)).toMatch(/could not save the settings this older mapping set needs.*Check that the vault folder is writable/);
		expect(vault.files()).toEqual(before);
	});
	it('replaces a damaged recipe copy left by an earlier attempt', async () => {
		const vault = open('0.1.6-notes');
		const digest = findUpgrade(parts(vault.read(AC1)).record)!.recipe.recipe_document_digest;
		await vault.app.vault.adapter.write(importSetRecipePath(SET, digest), '{"half":');
		expect(errorsOf(await refresh(vault))).toBe('');
		expect(errorsOf(await refresh(vault))).toBe('');
	});
	it.each(['0.1.6-interrupted-to-table', '0.1.6-interrupted-to-notes'])('%s: finishes a conversion 0.1.6 left half done', async (name) => {
		const vault = open(name);
		const [marker] = await readConversionMarkers(vault.app);
		expect(marker.phase).toBe('retiring');
		const result = await resumeConversion(vault.app, {}, marker);
		expect(result.reason).toBeUndefined();
		expect(result).toMatchObject({ ok: true, rows: 3, warnings: [MAPPING_SET_UPGRADED] });
	});
});

describe('refusals change nothing', () => {
	const refused = async (vault: Vault, form: 'notes' | 'table' = 'notes') => {
		const before = vault.files();
		const result = await refresh(vault, form);
		expect(result.generation!.success).toBe(false);
		expect(vault.files()).toEqual(before);
		const converted = await convert(vault, form === 'notes' ? 'table' : 'notes');
		expect(converted.ok).toBe(false);
		expect(vault.files()).toEqual(before);
		return [errorsOf(result), converted.reason!];
	};
	it.each(['0.1.0-notes', '0.1.2-notes', '0.1.0-refreshed-by-0.1.6'])('%s is refused in plain words', async (name) => {
		for (const message of await refused(open(name))) {
			expect(message).toMatch(/older version of Crosswalker.*Nothing was changed.*still open and read.*import it as a new set/);
			expect(message).not.toMatch(/recipe|digest|fixture|legacy|0\.1\./);
		}
	});
	it('names the note and the way back when a generated property was edited by hand', async () => {
		const [message] = await refused(open('0.1.6-notes', (files) => { files[AC1] = files[AC1].replace('title: "acme:AC-1 -> beta:B-10"', 'title: My title'); }));
		expect(message).toContain(AC1);
		expect(message).toContain('Change its title property back to "acme:AC-1 -> beta:B-10"');
	});
	it('names the note when text inside the managed block was edited by hand', async () => {
		const [message] = await refused(open('0.1.6-notes', (files) => { files[AC2] = files[AC2].replace('`acme:AC-2` intersects', 'My words. `acme:AC-2` intersects'); }));
		expect(message).toContain(AC2);
		expect(message).toMatch(/Move your own text below the second line/);
	});
	it.each<[string, (text: string) => string]>([
		['a changed fingerprint', (text) => text.replace(HASH, `sha256-${'0'.repeat(64)}`)],
		['a damaged fingerprint', (text) => text.replace(HASH, 'sha256-9ecc')],
		['a missing fingerprint', (text) => text.replace(`    hash: ${HASH}\n`, '')],
		['a different recipe name', (text) => text.replace('id: sssom-acme-to-beta', 'id: sssom-acme-to-gamma')],
		['a note from 0.1.2', (text) => text.replace(HASH, 'sha256-33dfb53300000000000000000000000000000000000000000000000000000000')],
	])('refuses a set where one note has %s', async (_what, damage) => {
		for (const message of await refused(open('0.1.6-notes', (files) => { files[AC2] = damage(files[AC2]); }))) {
			expect(message).toMatch(/import/);
		}
	});
	it('names the note when a property the mapping needs is gone', async () => {
		const [message] = await refused(open('0.1.6-notes', (files) => { files[AC2] = files[AC2].replace('object_id: "beta:B-20"\n', ''); }));
		expect(message).toContain(AC2);
		expect(message).toMatch(/missing or unreadable\. Restore the file from a backup/);
	});
	it('refuses a table whose record was damaged', async () => {
		await refused(open('0.1.6-table', (files) => { files[TABLE] = files[TABLE].replace(HASH, `sha256-${'0'.repeat(64)}`); }), 'table');
	});
	it('refuses a note rearranged so the record cannot be updated in place', async () => {
		const [message] = await refused(open('0.1.6-notes', (files) => {
			files[AC2] = files[AC2].replace(/ {2}recipe:\n {4}id: (\S+)\n {4}hash: (\S+)\n/, '  recipe: {id: $1, hash: $2}\n');
		}));
		expect(message).toMatch(/record was rearranged or damaged/);
	});
});

describe('current sets take the path they always did', () => {
	it('never looks for an upgrade and writes no upgrade line', async () => {
		const vault = open('0.1.6-notes', (files) => { for (const file of Object.keys(files)) if (file.startsWith('_crosswalker/')) delete files[file]; });
		const created = await importSssom(vault.app, vault.source, null, null, { importSet: 'new' });
		const id = created.generation!.importSetId!;
		const before = vault.files();
		const process = jest.spyOn(vault.app.vault, 'process');
		const again = await importSssom(vault.app, vault.source, null, null, { importSet: { id } });
		expect(again.generation).toMatchObject({ success: true, updated: [], errors: [] });
		expect(again.summary).not.toContain(MAPPING_SET_UPGRADED);
		expect(process).not.toHaveBeenCalled();
		expect(vault.files()).toEqual(before);
		expect(findUpgrade(parts(Object.values(before).find((text) => text.includes('kind: crosswalk-edge'))!).record)).toBeUndefined();
	});
});
