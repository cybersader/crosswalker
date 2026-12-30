/**
 * Real-Obsidian visual and behavior verification for issues #342 and #343:
 *
 * 1. SSSOM import modal:
 *    - Vault picker excludes Crosswalker's own `.mapping-table.tsv` and
 *      `.removed-reviews.tsv` files while offering ordinary `.sssom.tsv` files.
 *    - Header comments without a space after `#` (`#mapping_set_id:...`) parse
 *      cleanly and the preview names the chosen file.
 *    - Pasting Crosswalker's own mapping table is refused in the preview with
 *      plain guidance and the Import button stays disabled.
 *
 * 2. Refreshing with "Skip existing (safe)":
 *    - Keeps "Skip existing (safe)" preselected.
 *    - Opens the Generation results screen when skipped controls differ or
 *      cannot be compared, listing requirement changes first (sorted by ID),
 *      tracking-only differences separately (never called requirement changes),
 *      notes without fingerprints as uncomparable, and omitting unchanged notes.
 *    - Leaves skipped notes completely untouched on disk.
 *
 * Invented data only. Captures light and dark screenshots to `test-screenshots/`.
 */

import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { removeFixtures } from './helpers/acceptance-vault';
import { captureThemes } from './helpers/capture-themes';
import { choose, generate, next, readSource, WIZARD, wizardText } from './helpers/own-list-journey';
import { closeImportWizard } from './helpers/wizard-modal';
import { requireFrontmatterIndexed } from './helpers/vault-readiness';

const IMPORT_FOLDER = 'MixupCheckImports';
const INTERNAL_FOLDER = '_crosswalker/mappings/alpha-to-beta';
const CONTROL_ROOT = 'Frameworks/skip-check-controls';
const CONTROL_SOURCE = 'skip-check-controls.csv';

const COMPACT_SSSOM = [
	'#curie_map:',
	'#  alpha: https://example.invalid/alpha/',
	'#  beta: https://example.invalid/beta/',
	'#  skos: http://www.w3.org/2004/02/skos/core#',
	'#mapping_set_id: https://example.invalid/sets/alpha-to-beta',
	'#mapping_set_version: 1.0',
	'#subject_source: alpha',
	'#object_source: beta',
	'subject_id\tpredicate_id\tobject_id\tmapping_justification\tconfidence',
	'alpha:A-1\tskos:exactMatch\tbeta:B-1\tsemapv:ManualMappingCuration\t0.95',
	'alpha:A-2\tskos:closeMatch\tbeta:B-2\tsemapv:ManualMappingCuration\t0.85',
].join('\n');

const INTERNAL_MAPPING_TABLE = [
	'# mapping_set_id: "https://example.invalid/sets/alpha-to-beta"',
	'# crosswalker_format: "crosswalker-mapping-table-v1"',
	'# import_set: "iset-ab12cd"',
	'# source_framework: "alpha"',
	'# target_framework: "beta"',
	'row_id\tsubject_id\tpredicate_id\tobject_id\tsssom_predicate\tpredicate_modifier\tmapping_justification\tconfidence\tsubject_label\tobject_label\tsubject_note\tobject_note\tmapping_provider\tmapping_set_id\treview_status\treviewer\tcrosswalker_notes\tcrosswalker_extra',
	'm-0000000000000001\talpha:A-1\tis_equivalent_to\tbeta:B-1\tskos:exactMatch\t\tsemapv:ManualMappingCuration\t0.95\t\t\t\t\t\thttps://example.invalid/sets/alpha-to-beta\tapproved\t\t\t',
].join('\n');

const INTERNAL_REMOVED_REVIEWS = [
	'# crosswalker_format: "crosswalker-removed-reviews-v1"',
	'# import_set: "iset-ab12cd"',
	'# mapping_set_id: "https://example.invalid/sets/alpha-to-beta"',
	'row_id\tsubject_id\tpredicate_id\tobject_id\tsssom_predicate\tpredicate_modifier\tmapping_justification\tconfidence\tsubject_label\tobject_label\tsubject_note\tobject_note\tmapping_provider\tmapping_set_id\treview_status\treviewer\tcrosswalker_notes\tcrosswalker_extra\tremoved_on\tremoved_from',
	'm-0000000000000002\talpha:A-2\tis_approximate_to\tbeta:B-2\tskos:closeMatch\t\tsemapv:ManualMappingCuration\t0.85\t\t\t\t\t\thttps://example.invalid/sets/alpha-to-beta\tapproved\t\t\t\t2026-12-29\thttps://example.invalid/sets/alpha-to-beta',
].join('\n');

function controlCsv(rows: Array<{ id: string; title: string; desc: string; owner: string }>): string {
	return [
		'Control ID,Control Name,Description,Owner',
		...rows.map((r) => `${r.id},"${r.title}","${r.desc}","${r.owner}"`),
	].join('\n');
}

const V1_CONTROLS = [
	{ id: 'AC-10', title: 'Lock screens', desc: 'Lock idle screens after 15 minutes.', owner: 'IT' },
	{ id: 'AC-2', title: 'Review access', desc: 'Review user access quarterly.', owner: 'IT' },
	{ id: 'AC-3', title: 'Encrypt laptops', desc: 'Encrypt every company laptop.', owner: 'IT' },
	{ id: 'AC-4', title: 'Daily backups', desc: 'Run encrypted daily backups.', owner: 'IT' },
	{ id: 'AC-5', title: 'Legacy check', desc: 'Check archived server rules.', owner: 'IT' },
];

const V2_CONTROLS = [
	{ id: 'AC-10', title: 'Lock screens', desc: 'Lock idle screens after 5 minutes with no exceptions.', owner: 'IT' },
	{ id: 'AC-2', title: 'Review access', desc: 'Review user access monthly and remove inactive accounts.', owner: 'IT' },
	{ id: 'AC-3', title: 'Encrypt laptops', desc: 'Encrypt every company laptop.', owner: 'Security Ops' },
	{ id: 'AC-4', title: 'Daily backups', desc: 'Run encrypted daily backups.', owner: 'IT' },
	{ id: 'AC-5', title: 'Legacy check', desc: 'Check archived server rules.', owner: 'IT' },
];

async function closeAllModals(): Promise<void> {
	for (let i = 0; i < 4; i++) {
		const open = await browser.execute(() => {
			const modal = document.querySelector('.modal-container');
			if (!modal) return false;
			const closeBtn = modal.querySelector<HTMLElement>('.modal-close-button');
			if (closeBtn) { closeBtn.click(); return true; }
			const cancelBtn = Array.from(modal.querySelectorAll<HTMLButtonElement>('button'))
				.find((b) => /^(Cancel|Close)$/i.test(b.textContent?.trim() ?? ''));
			if (cancelBtn) { cancelBtn.click(); return true; }
			return true;
		});
		if (!open) return;
		await browser.keys('Escape');
		await browser.pause(150);
	}
	await browser.waitUntil(() => browser.execute(() => !document.querySelector('.modal-container')), { timeout: 10_000 });
}

describe('Mapping file mix-up protection and skipped-control change reporting', function () {
	this.timeout(240_000);

	before(async () => {
		await removeFixtures(IMPORT_FOLDER, INTERNAL_FOLDER, CONTROL_ROOT);
		await browser.executeObsidian(async ({ app }, args) => {
			// @ts-expect-error internal plugin API
			const plugin = app.plugins.plugins.crosswalker;
			plugin.settings.enableConfigSuggestions = false;
			plugin.settings.enableShapeWorkbench = false;
			plugin.settings.enableDraftSessions = false;

			const ensureFolder = async (folder: string) => {
				const parts = folder.split('/');
				let current = '';
				for (const part of parts) {
					current = current ? `${current}/${part}` : part;
					if (!app.vault.getFolderByPath(current)) await app.vault.createFolder(current);
				}
			};
			await ensureFolder(args.importFolder);
			await ensureFolder(args.internalFolder);
			await app.vault.create(`${args.importFolder}/alpha-to-beta.sssom.tsv`, args.sssom);
			await app.vault.create(`${args.internalFolder}/alpha-to-beta.mapping-table.tsv`, args.table);
			await app.vault.create(`${args.internalFolder}/alpha-to-beta.removed-reviews.tsv`, args.removed);
		}, {
			importFolder: IMPORT_FOLDER,
			internalFolder: INTERNAL_FOLDER,
			sssom: COMPACT_SSSOM,
			table: INTERNAL_MAPPING_TABLE,
			removed: INTERNAL_REMOVED_REVIEWS,
		});
	});

	after(async () => {
		await closeImportWizard();
		await closeAllModals();
		await removeFixtures(IMPORT_FOLDER, INTERNAL_FOLDER, CONTROL_ROOT);
	});

	it('excludes internal mapping tables from the SSSOM picker, names the chosen file, reads no-space headers, and refuses pasted mapping tables', async () => {
		await browser.executeObsidianCommand('crosswalker:import-sssom');
		await browser.$('.modal-container h2').waitForDisplayed();

		// Open vault file picker and verify internal mapping files are excluded.
		await browser.execute(() => {
			const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('.modal button'))
				.find((b) => b.textContent?.trim() === 'Pick from vault');
			if (!btn) throw new Error('Pick from vault button not found');
			btn.click();
		});
		await browser.waitUntil(() => browser.execute(() =>
			Array.from(document.querySelectorAll('.modal h3')).some((h) => h.textContent?.includes('Pick SSSOM TSV file'))),
		{ timeout: 10_000, timeoutMsg: 'SSSOM vault file picker did not open' });

		const offered = await browser.execute(() => {
			const modals = Array.from(document.querySelectorAll('.modal'));
			const picker = modals[modals.length - 1];
			return Array.from(picker.querySelectorAll('.setting-item-name')).map((el) => el.textContent?.trim() ?? '');
		});
		expect(offered).toContain(`${IMPORT_FOLDER}/alpha-to-beta.sssom.tsv`);
		expect(offered.some((p) => p.endsWith('.mapping-table.tsv'))).toBe(false);
		expect(offered.some((p) => p.endsWith('.removed-reviews.tsv'))).toBe(false);

		// Select the valid SSSOM file (with no-space `#` headers) and verify preview names the file.
		await browser.execute((targetPath) => {
			const modals = Array.from(document.querySelectorAll('.modal'));
			const picker = modals[modals.length - 1];
			const item = Array.from(picker.querySelectorAll('.setting-item'))
				.find((el) => el.querySelector('.setting-item-name')?.textContent?.trim() === targetPath);
			const btn = item?.querySelector<HTMLButtonElement>('button');
			if (!btn) throw new Error(`Select button not found for ${targetPath}`);
			btn.click();
		}, `${IMPORT_FOLDER}/alpha-to-beta.sssom.tsv`);

		await browser.waitUntil(async () => {
			const text = await browser.$('#crosswalker-sssom-preview').getText();
			return text.includes(`${IMPORT_FOLDER}/alpha-to-beta.sssom.tsv`) && text.includes('Mapping rows');
		}, { timeout: 15_000, timeoutMsg: 'SSSOM preview did not show chosen file and parsed rows' });

		const previewText = await browser.$('#crosswalker-sssom-preview').getText();
		expect(previewText).toContain('Source file');
		expect(previewText).toContain(`${IMPORT_FOLDER}/alpha-to-beta.sssom.tsv`);
		expect(previewText).toContain('alpha');
		expect(previewText).toContain('beta');
		expect(previewText).toContain('https://example.invalid/sets/alpha-to-beta');

		await captureThemes('mapping-mixup-sssom-preview');

		// Now paste Crosswalker's own mapping table and verify it is refused with Import disabled.
		await browser.execute(() => {
			const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('.modal button'))
				.find((b) => b.textContent?.trim() === 'Paste TSV');
			if (!btn) throw new Error('Paste TSV button not found');
			btn.click();
		});
		await browser.waitUntil(() => browser.execute(() => !!document.querySelector('.modal textarea')),
			{ timeout: 10_000, timeoutMsg: 'Paste TSV textarea did not open' });
		await browser.execute((tableText) => {
			const textarea = document.querySelector<HTMLTextAreaElement>('.modal textarea')!;
			textarea.value = tableText;
			textarea.dispatchEvent(new Event('input', { bubbles: true }));
			const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('.modal button'))
				.find((b) => b.textContent?.trim() === 'Use this TSV');
			if (!btn) throw new Error('Use this TSV button not found');
			btn.click();
		}, INTERNAL_MAPPING_TABLE);

		await browser.waitUntil(async () => {
			const text = await browser.$('#crosswalker-sssom-preview').getText();
			return text.includes('Crosswalker\'s own stored mapping table');
		}, { timeout: 15_000, timeoutMsg: 'Refusal message did not render in SSSOM preview' });

		const refusedText = await browser.$('#crosswalker-sssom-preview').getText();
		expect(refusedText).toContain('Review a mapping table');
		expect(refusedText).toContain('Import and export: export folder as a crosswalk mapping file');

		const importDisabled = await browser.execute(() => {
			const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('.modal button'))
				.find((b) => b.textContent?.trim() === 'Import');
			return btn?.disabled ?? false;
		});
		expect(importDisabled).toBe(true);

		await captureThemes('mapping-mixup-refused');
		await closeAllModals();
	});

	it('reports skipped controls that differ in the new file on a Skip existing refresh without writing to skipped notes', async () => {
		await readSource(controlCsv(V1_CONTROLS), CONTROL_SOURCE);
		await next('Preview output');
		await next('Generate notes');
		await generate();

		const expectedPaths = V1_CONTROLS.map((c) => `${CONTROL_ROOT}/${c.title}.md`);
		await requireFrontmatterIndexed({ pathPrefixes: expectedPaths, expectedCount: 5, requireKeys: ['_crosswalker'] });
		await closeImportWizard();

		// Read the minted set ID and strip fingerprints from AC-5 so it cannot be compared.
		const setId = await browser.executeObsidian(async ({ app }, args) => {
			const firstFm = app.metadataCache.getCache(args.firstPath)?.frontmatter as { _crosswalker?: { import_set?: { id?: string } } } | undefined;
			const id = firstFm?._crosswalker?.import_set?.id;
			const legacyFile = app.vault.getAbstractFileByPath(args.legacyPath);
			if (legacyFile && 'path' in legacyFile) {
				const text = await app.vault.read(legacyFile as any);
				const stripped = text
					.replace(/^ {2}review_cid:.*\n/m, '')
					.replace(/^ {2}concept_cid:.*\n/m, '')
					.replace(/^ {2}review_groups:\n(?: {4}.*\n)*/m, '');
				await app.vault.modify(legacyFile as any, stripped);
			}
			return id ?? '';
		}, { firstPath: `${CONTROL_ROOT}/Review access.md`, legacyPath: `${CONTROL_ROOT}/Legacy check.md` });
		expect(setId).toMatch(/^iset-[a-z0-9]{6}$/);

		// Wait for metadataCache to reflect the stripped note.
		await browser.waitUntil(() => browser.executeObsidian(({ app }, p) => {
			const cw = app.metadataCache.getCache(p)?.frontmatter?._crosswalker as Record<string, unknown> | undefined;
			return cw !== undefined && !cw.review_cid && !cw.concept_cid;
		}, `${CONTROL_ROOT}/Legacy check.md`), { timeout: 15_000, timeoutMsg: 'Legacy note cache did not update' });

		// Snapshot exact file bytes before skip-mode refresh.
		const beforeContents = await browser.executeObsidian(async ({ app }, paths) => {
			const out: Record<string, string> = {};
			for (const p of paths) {
				const f = app.vault.getAbstractFileByPath(p);
				if (f) out[p] = await app.vault.read(f as any);
			}
			return out;
		}, expectedPaths);

		// Refresh the same set while leaving "Skip existing (safe)" selected.
		await readSource(controlCsv(V2_CONTROLS), CONTROL_SOURCE);
		await next('Preview output');
		await next('Generate notes');
		await choose('Import set', setId);

		// Verify "Skip existing (safe)" is still the preselected option!
		const selectedOverwrite = await browser.execute((wizard) => {
			const item = Array.from(document.querySelectorAll<HTMLElement>(`${wizard} .setting-item`))
				.find((el) => el.querySelector('.setting-item-name')?.textContent === 'If files exist');
			return item?.querySelector('select')?.value ?? '';
		}, WIZARD);
		expect(selectedOverwrite).toBe('skip');

		await generate();
		await browser.waitUntil(async () => (await wizardText()).includes('Generation results'),
			{ timeout: 40_000, timeoutMsg: 'Generation results screen did not open for skipped changes' });

		const results = await wizardText();
		expect(results).toContain('Skipped: 5 existing notes');
		expect(results).toContain('Skipped 2 controls whose requirement changed in the new file.');
		expect(results).toContain('Skipped controls whose requirement changed');
		expect(results).toContain('Only tracking or formatting details differ on 1 skipped control. Its requirement did not change.');
		expect(results).toContain('Could not compare 1 skipped control with the new file.');
		expect(results).toContain('no recorded fingerprint, were not matched by recorded identity, or their properties could not be read');
		expect(results).toContain('Replace existing');
		expect(results).not.toContain('skip-check-controls:AC-4');

		// Verify section guidance paragraphs and the Close button actually render visibly (not crushed to 0px by flexbox).
		const layoutCheck = await browser.execute((wizard) => {
			const descriptions = Array.from(document.querySelectorAll<HTMLElement>(`${wizard} .crosswalker-wizard-content > p.setting-item-description`));
			const closeBtn = Array.from(document.querySelectorAll<HTMLButtonElement>(`${wizard} .crosswalker-wizard-footer button`))
				.find((b) => b.textContent?.trim() === 'Close');
			return {
				descCount: descriptions.length,
				minDescHeight: descriptions.length > 0 ? Math.min(...descriptions.map((el) => el.getBoundingClientRect().height)) : 0,
				closeHeight: closeBtn?.getBoundingClientRect().height ?? 0,
			};
		}, WIZARD);
		expect(layoutCheck.descCount).toBe(3);
		expect(layoutCheck.minDescHeight).toBeGreaterThan(15);
		expect(layoutCheck.closeHeight).toBeGreaterThan(15);

		const changedLabels = await browser.execute((wizard) =>
			Array.from(document.querySelectorAll(`${wizard} .crosswalker-skipped-changed strong`)).map((el) => el.textContent?.trim() ?? ''),
		WIZARD);
		expect(changedLabels).toEqual(['skip-check-controls:AC-2', 'skip-check-controls:AC-10']);

		const changedPaths = await browser.execute((wizard) =>
			Array.from(document.querySelectorAll(`${wizard} .crosswalker-skipped-changed .crosswalker-left-control-path`)).map((el) => el.textContent?.trim() ?? ''),
		WIZARD);
		expect(changedPaths).toEqual([`${CONTROL_ROOT}/Review access.md`, `${CONTROL_ROOT}/Lock screens.md`]);

		const detailsLabels = await browser.execute((wizard) =>
			Array.from(document.querySelectorAll(`${wizard} .crosswalker-skipped-details-only strong`)).map((el) => el.textContent?.trim() ?? ''),
		WIZARD);
		expect(detailsLabels).toEqual(['skip-check-controls:AC-3']);

		const uncomparableLabels = await browser.execute((wizard) =>
			Array.from(document.querySelectorAll(`${wizard} .crosswalker-skipped-uncomparable strong`)).map((el) => el.textContent?.trim() ?? ''),
		WIZARD);
		expect(uncomparableLabels).toEqual(['skip-check-controls:AC-5']);

		await captureThemes('skipped-changes-results');

		// Verify clicking "Open note" opens the first changed skipped control.
		await browser.execute((wizard) => {
			const btn = document.querySelector<HTMLButtonElement>(`${wizard} .crosswalker-skipped-changed button`);
			if (!btn) throw new Error('Open note button missing');
			btn.click();
		}, WIZARD);
		await browser.waitUntil(() => browser.executeObsidian(({ app }, p) => app.workspace.getActiveFile()?.path === p, `${CONTROL_ROOT}/Review access.md`),
			{ timeout: 10_000, timeoutMsg: 'Clicking Open note did not open Review access.md' });

		// Verify skipped notes on disk are completely untouched.
		const afterContents = await browser.executeObsidian(async ({ app }, paths) => {
			const out: Record<string, string> = {};
			for (const p of paths) {
				const f = app.vault.getAbstractFileByPath(p);
				if (f) out[p] = await app.vault.read(f as any);
			}
			return out;
		}, expectedPaths);
		expect(afterContents).toEqual(beforeContents);
	});
});
