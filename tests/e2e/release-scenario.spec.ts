import { browser } from '@wdio/globals';
import { obsidianPage } from 'wdio-obsidian-service';
import { expect } from 'expect';
import { unzipSync } from 'fflate';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeImportWizard, requireImportWizard } from './helpers/wizard-modal';
import { waitForVaultIndexed } from './helpers/vault-readiness';
import { classificationCases } from '../package-classification';
import { runCliScenario } from '../cli/release-driver';
import {
	Scenario, destination, mappings, reviewed, inputs, original, changed, annotate, hash,
	csv, bridge, exportsAt, variants, inventory, checkReceipts, checkNotes, checkExports, packageManifest, checkNewRecord, checkMappingRole, comparableNotes, comparableReceipts, comparableInventory, auditEvents,
} from '../release-scenario';

const wizard = '.crosswalker-wizard-modal';
const card = '[data-recipe-id="release-demo"]';
const audit = '.crosswalker-audit-modal';
const command = (id: string) => browser.executeObsidianCommand(`crosswalker:${id}`);
async function until(label: string, test: () => Promise<boolean>) {
	try {
		await browser.waitUntil(test, { timeout: 15_000, interval: 150, timeoutMsg: label });
	} catch (error) {
		throw Error(`${error}: ${await browser.execute(() => [...document.querySelectorAll<HTMLElement>('.modal, .notice')].map(el => el.innerText.slice(-800)).join('\n'))}`);
	}
}
async function click(selector: string, text?: string) {
	await until(`Click ${selector} ${text ?? ''}`, () => browser.execute((selector, text) => {
		const el = Array.from(document.querySelectorAll<HTMLElement>(selector)).find(el => el.getClientRects().length
			&& !el.matches(':disabled') && (!text || el.innerText.trim() === text));
		el?.click();
		return Boolean(el);
	}, selector, text ?? ''));
}
const choose = (name: string) => click('.prompt .suggestion-item', name);
const next = () => click(`${wizard} .crosswalker-step-continue`);
const step = (n: number) => until(`Step ${n}`, () => browser.execute(n => document.querySelector('.crosswalker-step-indicator')?.textContent?.includes(`Step ${n}`) ?? false, n));
async function closeAudit() {
	await browser.keys(['Escape']);
	await until('Audit closed', () => browser.execute(() => !document.querySelector('.crosswalker-audit-modal')));
}

async function generate(run: Scenario, source: string) {
	const first = !run.receipts.length;
	if (first) {
		await requireImportWizard();
		await click(`${wizard} button`, 'Use a saved recipe');
		await click(`${card} button`, 'Use this recipe');
	} else {
		await command('browse-import-recipes');
		await click(`${card} .crosswalker-recipe-run-again`);
	}
	await step(1);
	await browser.execute((name, text) => {
		const input = document.querySelector<HTMLInputElement>('.crosswalker-wizard-modal input[type=file]')!;
		const transfer = new DataTransfer();
		transfer.items.add(new File([text], name));
		input.files = transfer.files;
		input.dispatchEvent(new Event('change'));
	}, csv, source);
	if (!first) await until('Source comparison', () => browser.execute(cls => Boolean(document.querySelector(cls)),
		source === original ? '.crosswalker-run-again-same' : '.crosswalker-run-again-changed'));
	await next();
	await step(3);
	if (first) {
		await click('button.crosswalker-dest-crumb');
		await browser.execute(path => {
			const input = document.querySelector<HTMLInputElement>('.crosswalker-dest-input')!;
			input.value = path;
			input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		}, destination);
	} else expect(await browser.execute(() => document.querySelector<HTMLSelectElement>('.crosswalker-import-set-review select')?.value)).toBe(run.set);
	await next();
	await step(4);
	expect(await browser.execute(first => {
		const item = Array.from(document.querySelectorAll('.crosswalker-wizard-modal .setting-item')).find(el => el.querySelector('.setting-item-name')?.textContent === 'If files exist');
		const select = item!.querySelector('select')!;
		if (first) { select.value = 'replace'; select.dispatchEvent(new Event('change')); }
		return select.value;
	}, first)).toBe('replace');
	await click(`${wizard} button`, 'Generate');
	await until('Import completed', () => browser.execute(() => !!document.querySelector('.crosswalker-results-summary')?.textContent || !document.querySelector('.crosswalker-wizard-modal')));
	expect((await waitForVaultIndexed()).ready).toBe(true);
	const r = run.capture(destination);
	const binding = await browser.executeObsidian(({ app }) => {
		// @ts-expect-error internal plugin registry, read only
		return app.plugins.plugins.crosswalker.settings.recipeRuns.find((r: { recipeId: string }) => r.recipeId === 'release-demo');
	});
	expect(binding).toMatchObject({ importSetId: run.set, recipeDocumentDigest: r.recipe?.recipe_document_digest,
		overwriteMode: 'replace', source: { name: csv, digest: hash(source) } });
	await closeImportWizard();
}

async function mapAndExport(run: Scenario) {
	await command('import-sssom');
	await click('.modal button', 'Pick from vault');
	await browser.execute(name => {
		const row = Array.from(document.querySelectorAll('.modal .setting-item')).find(el => el.querySelector('.setting-item-name')?.textContent === name);
		row!.querySelector('button')!.click();
	}, bridge);
	await click('.modal button', 'Import');
	await click('.modal button', 'Close');
	expect((await waitForVaultIndexed()).ready).toBe(true);
	run.capture(mappings);
	await browser.executeObsidian(({ app }) => {
		// @ts-expect-error internal settings navigation
		app.setting.open();
		// @ts-expect-error internal settings navigation
		app.setting.openTabById('crosswalker');
	});
	await click('.crosswalker-settings-card-title', 'Advanced');
	await until('Opt in to SSSOM export', () => browser.execute(() => {
		const details = document.querySelector<HTMLDetailsElement>('.crosswalker-settings-advanced');
		if (!details) return false;
		details.open = true;
		const row = Array.from(details.querySelectorAll('.setting-item')).find(el => el.querySelector('.setting-item-name')?.textContent === 'Crosswalk mapping file export');
		const toggle = row?.querySelector<HTMLElement>('.checkbox-container');
		if (!toggle) return false;
		if (!toggle.classList.contains('is-enabled')) toggle.click();
		return toggle.classList.contains('is-enabled');
	}));
	await browser.executeObsidian(({ app }) => {
		// @ts-expect-error internal settings navigation
		app.setting.close();
	});
	for (const [i, name] of ['export-folder-as-crosswalk-mapping-file', 'export-oscal-mapping-collection'].entries()) {
		await command(name);
		await choose(mappings);
		if (i) await choose('bindings.json');
		await until(`Receipt for ${name}`, async () => run.pending.length === 1);
		run.capture();
	}
	return exportsAt.map(path => readFileSync(join(run.vault, path), 'utf8'));
}

async function history(run: Scenario) {
	await command('browse-run-history');
	for (const r of run.receipts) {
		await click('.crosswalker-audit-id', r.execution_id);
		await until('Selected receipt', () => browser.execute(id => !!document.querySelector('.crosswalker-audit-detail')?.textContent?.includes(id), r.execution_id));
		const detail = await browser.execute(() => document.querySelector('.crosswalker-audit-detail')!.textContent);
		for (const input of r.inputs) expect(detail).toContain(input.sha256);
		if (r.recipe) expect(detail).toContain(r.recipe.recipe_document_digest);
		if (r.trace_id) expect(detail).toContain(r.trace_id);
	}
	await closeAudit();
}

async function createPackage(run: Scenario, fixtures = false) {
	await command('create-package-snapshot');
	for (const folder of fixtures ? ['_crosswalker', 'Cases'] : [destination, mappings]) {
		await click(`${audit} button`, 'Add folder');
		await choose(folder);
	}
	// Capture the real download at the browser boundary, before URL revocation.
	const ids = fixtures ? [] : run.ids.slice(0, 4);
	const zip = await browser.executeAsync((ids, done) => {
		const rows = Array.from(document.querySelectorAll('.crosswalker-audit-checkbox-row'));
		for (const id of ids) rows.find(row => row.textContent?.includes(id))!.querySelector('input')!.click();
		const capture = (event: MouseEvent) => {
			if (!(event.target instanceof HTMLAnchorElement) || !event.target.download.endsWith('.zip')) return;
			event.preventDefault();
			document.removeEventListener('click', capture, true);
			void fetch(event.target.href).then(r => r.arrayBuffer()).then(buf => done(Array.from(new Uint8Array(buf))));
		};
		document.addEventListener('click', capture, true);
		Array.from(document.querySelectorAll('.crosswalker-audit-modal button')).find(el => el.textContent === 'Create and download zip')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
	}, ids);
	if (fixtures) {
		await until('Invalid receipt warning', () => browser.execute(() =>
			document.querySelector('.crosswalker-audit-warnings')?.textContent?.includes('exec-bad-record.json is not a valid run record') ?? false));
	}
	await closeAudit();
	return Uint8Array.from(zip as number[]);
}

async function inspect(run: Scenario, zip: Uint8Array) {
	const inspections = [];
	for (const bytes of variants(zip)) {
		const boundary = auditEvents(run).length;
		await command('inspect-verify-package');
		await until('Package file picker', () => browser.execute(data => {
			const input = document.querySelector<HTMLInputElement>('.crosswalker-audit-dropzone input[type=file]');
			if (!input) return false;
			const transfer = new DataTransfer();
			transfer.items.add(new File([new Uint8Array(data)], 'release.zip', { type: 'application/zip' }));
			input.files = transfer.files;
			input.dispatchEvent(new Event('change'));
			return true;
		}, Array.from(bytes)));
		await until('Package verdict', () => browser.execute(() => !!document.querySelector('.crosswalker-audit-axes')));
		const verdict = await browser.execute(() => ({
			axes: Array.from(document.querySelectorAll('.crosswalker-audit-axis-val'), el => el.textContent),
			errors: document.querySelector('.crosswalker-audit-errors')?.textContent,
		}));
		await closeAudit();
		inspections.push({ ...verdict, events: auditEvents(run).slice(boundary) });
	}
	return inspections;
}

describe('Desktop release scenario', function () {
	this.timeout(180_000);
	let run: Scenario;
	let exported: string[];
	let zip: Uint8Array;
	let inspections: Awaited<ReturnType<typeof inspect>>;
	before(async () => {
		run = new Scenario(await obsidianPage.getVaultPath());
		await browser.executeObsidian(async ({ app }, files) => {
			if (!app.vault.getAbstractFileByPath('_crosswalker/import-recipes')) await app.vault.createFolder('_crosswalker/import-recipes');
			for (const [name, data] of Object.entries(files)) await app.vault.create(name, data);
		}, inputs);
		await generate(run, original);
		await generate(run, original);
		await browser.executeObsidian(async ({ app }, path, text) => {
			await app.vault.modify(app.vault.getFileByPath(path)!, text);
		}, reviewed, annotate(run.stages[1][reviewed]));
		run.captureBeforeRefresh();
		await generate(run, changed);
		exported = await mapAndExport(run);
		await history(run);
		zip = await createPackage(run);
		inspections = await inspect(run, zip);
	});
	it('reopens the saved recipe, changes one control, preserves edits and validates the mapping release and both exports', () => {
		checkNotes(run.stages);
		checkExports(exported);
	});
	it('checks all six history receipts against the files and audit events', () => checkReceipts(run, 'ui'));
	it('verifies the downloaded package and rejects changed and missing payloads by name', () => {
		expect(inventory(run, zip)).toHaveLength(26);
		expect(inspections).toHaveLength(3);
		for (const [i, { axes, errors }] of inspections.entries()) {
			expect(axes).toEqual([
				i ? 'No (corrupted)' : 'Yes (intact)',
				'No (unsigned)',
				'Not applicable. This package is not signed, so there is no signer to trust.',
			]);
			if (i) expect(errors).toContain(reviewed);
		}
		expect(auditEvents(run).map(e => e.event)).toContain('manifest_published');
	});
	it('records a new matching package verdict for each intact, changed and missing payload inspection', () => {
		const manifest = packageManifest(unzipSync(zip));
		const expected = [true, false, false].map(inventory_intact => [expect.objectContaining({
			execution_id: manifest.executions[0],
			details: expect.objectContaining({
				package_id: manifest.package_id, package_version: manifest.package_version,
				inventory_intact, signature_valid: false, signer_trusted: false,
				affected_files: inventory_intact ? [] : [reviewed],
			}),
		})]);
		expect(inspections.map(({ events }) => events.filter(e => e.event === 'package_verified'))).toEqual(expected);
	});
	it('records creation of a new mapping release', () => checkNewRecord(run.receipts[3]));
	it('classifies the mapping release record as a mapping set in the package', () => checkMappingRole(run.stages[3], inventory(run, zip)));
	describe('against a fresh command-line run', () => {
		let cli: ReturnType<typeof runCliScenario>;
		before(() => { cli = runCliScenario(); });
		it('matches every note byte except per-run stamps', () => expect(comparableNotes(run.stages)).toEqual(comparableNotes(cli.stages)));
		it('matches both exports byte for byte', () => expect(exported).toEqual(cli.exported));
		it('matches common receipt facts', () => expect(comparableReceipts(run.receipts)).toEqual(comparableReceipts(cli.receipts)));
		it('matches inventory and execution links', () => expect(comparableInventory(inventory(run, zip), run.receipts)).toEqual(comparableInventory(cli.artifacts, cli.receipts)));
	});
	it('classifies the CLI fixtures with the desktop parser and warns about an invalid receipt', async () => {
		const parsed = await browser.executeObsidian(async ({ app, obsidian }, fixtures) => {
			for (const { path, text } of fixtures) {
				const folder = path.slice(0, path.lastIndexOf('/'));
				if (!app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
				await app.vault.create(path, text);
			}
			await app.vault.create('_crosswalker/executions/exec-bad-record.json', '{broken');
			return typeof obsidian.parseYaml('mapping_set_id: 2026-12-14').mapping_set_id;
		}, classificationCases);
		console.log(`Desktop date-like mapping identity parsed as ${parsed}`);
		const manifest = packageManifest(unzipSync(await createPackage(run, true)));
		for (const { path, role, identity } of classificationCases) {
			const item = manifest.artifacts.find(a => a.path === path)!;
			expect(item.role).toBe(role);
			expect(item.identity).toBe(identity);
			if (!path.endsWith('.md')) expect(item.media_type).not.toBe('text/markdown');
		}
		expect(manifest.executions).not.toContain('exec-bad-record');
	});
});
