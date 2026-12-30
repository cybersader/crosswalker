/**
 * Real Obsidian verification for the four first-user evidence and connections fixes:
 * 1. Explore framework connections shows no false warning in a brand-new vault
 *    (even with _crosswalker/SKILL.md and ordinary notes present), while still
 *    warning when a vault record genuinely cannot be read.
 * 2. Evidence link notes show always-true guidance pointing to the live evidence
 *    view and coverage report, never static "Counted" / "Not yet counted" boxes.
 * 3. Opening "Evidence: link evidence to a control" from a proposed link note
 *    preselects that link, approves it with a review baseline, and keeps
 *    hand-approved links counting with a warning.
 * 4. Optional Reviewer and Expiry date fields appear in the evidence link window,
 *    record valid values, and preserve unshown properties when updating.
 *
 * Invented data only (Harbor Beacon and Northstar Yard).
 */
import { browser, $ } from '@wdio/globals';
import { expect } from 'expect';
import * as fs from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { captureThemes } from './helpers/capture-themes';

const SOURCE_SET = 'iset-hb0001';
const TARGET_SET = 'iset-ny0001';
const MAP_SET = 'iset-map001';
const CID_HB01 = `sha256-${'1'.repeat(64)}`;
const CID_HB02 = `sha256-${'2'.repeat(64)}`;

function writeNote(root: string, rel: string, content: string): void {
	const full = path.join(root, rel);
	fs.mkdirSync(path.dirname(full), { recursive: true });
	fs.writeFileSync(full, content);
}

function conceptMarkdown(curie: string, title: string, setId: string, ontology: string, reviewCid: string): string {
	return [
		'---',
		`curie: ${curie}`,
		'kind: concept',
		`title: "${title}"`,
		'_crosswalker:',
		'  spec_version: "https://crosswalker.dev/spec/tier1.schema.json"',
		`  review_cid: ${reviewCid}`,
		'  producer:',
		'    kind: plugin-engine',
		'    name: crosswalker-plugin',
		'    version: "0.1.12"',
		'  import_set:',
		`    id: ${setId}`,
		'    scheme: endpoint-v1',
		`    ontology: ${ontology}`,
		'---',
		'',
		`# ${title}`,
		'',
		`Invented control requirement for ${curie}.`,
		'',
	].join('\n');
}

describe('First evidence steps and clean connections', function () {
	this.timeout(240_000);
	let root: string;
	let proposedLinkPath = '';

	before(async () => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-first-evidence-'));
		writeNote(root, 'Frameworks/Harbor-Beacon/HB-01.md', conceptMarkdown('hb:HB-01', 'Approve new accounts', SOURCE_SET, 'hb', CID_HB01));
		writeNote(root, 'Frameworks/Harbor-Beacon/HB-02.md', conceptMarkdown('hb:HB-02', 'Review privileged access quarterly', SOURCE_SET, 'hb', CID_HB02));
		writeNote(root, 'Frameworks/Northstar-Yard/NY-01.md', conceptMarkdown('ny:NY-01', 'Account provisioning approval', TARGET_SET, 'ny', `sha256-${'3'.repeat(64)}`));
		writeNote(root, '_crosswalker/mappings/hb-to-ny/HB-01--NY-01.md', [
			'---',
			'curie: xwalk:hb01-ny01',
			'kind: crosswalk-edge',
			'subject_id: hb:HB-01',
			'predicate_id: is_equivalent_to',
			'object_id: ny:NY-01',
			'subject_note: "[[Frameworks/Harbor-Beacon/HB-01]]"',
			'object_note: "[[Frameworks/Northstar-Yard/NY-01]]"',
			'mapping_set_id: https://example.org/hb-to-ny',
			'_crosswalker:',
			'  spec_version: "https://crosswalker.dev/spec/tier1.schema.json"',
			'  producer:',
			'    kind: plugin-engine',
			'    name: crosswalker-plugin',
			'    version: "0.1.12"',
			'  import_set:',
			`    id: ${MAP_SET}`,
			'    scheme: endpoint-v1',
			'    ontology: hb-to-ny',
			'    mapping_form: notes',
			'---',
			'',
			'# HB-01 is equivalent to NY-01',
			'',
		].join('\n'));
		writeNote(root, 'Evidence/Access review SOP.md', '---\nauthor: Morgan Diaz\ntags: [policy]\n---\n\n# Access review SOP\n\nInvented procedure for quarterly access reviews.\n');
		writeNote(root, 'Notes/Team checklist.md', '# Team checklist\n\nOrdinary user note without frontmatter.\n');

		await browser.reloadObsidian({ vault: root });
		await browser.waitUntil(async () => browser.executeObsidian(({ app }) => {
			const files = app.vault.getMarkdownFiles();
			return files.some((f) => f.path === '_crosswalker/SKILL.md')
				&& files.some((f) => f.path === 'Frameworks/Harbor-Beacon/HB-02.md')
				&& files.every((f) => app.metadataCache.getFileCache(f) !== null);
		}), { timeout: 60_000, timeoutMsg: 'Fresh vault did not finish indexing with _crosswalker/SKILL.md' });
	});

	after(() => {
		if (root && fs.existsSync(root)) fs.rmSync(root, { recursive: true, force: true });
	});

	it('shows no false warning in Explore framework connections in a new vault, and still warns on a broken record', async () => {
		await browser.executeObsidian(({ app }) => {
			// @ts-expect-error internal command API
			app.commands.executeCommandById('crosswalker:explore-framework-connections');
		});
		await $('.crosswalker-connections').waitForDisplayed({ timeout: 20_000 });
		await $('[aria-label="Source set"]').selectByAttribute('value', SOURCE_SET);
		await $('[aria-label="Target set"]').selectByAttribute('value', TARGET_SET);
		await browser.waitUntil(async () => (await $('.cw-connections-output').getText()).includes('Connections: 1'), { timeout: 20_000 });

		// Clean new vault with _crosswalker/SKILL.md and ordinary notes must show zero warnings.
		expect(await $('.cw-connections-warning').isExisting()).toBe(false);
		await $('.cw-connections-coverage summary').click();
		const detailsText = await $('.cw-connections-coverage').getText();
		expect(detailsText).toContain('Coverage complete for readable canonical assertions: 0 mapping exclusions, 0 other files not evaluated');
		await captureThemes('first-evidence-connections');
		await $('.cw-connections-close').click();
		await $('.crosswalker-connections-modal').waitForExist({ reverse: true });

		// Now add a genuinely unreadable record and confirm the warning DOES appear.
		await browser.executeObsidian(async ({ app }) => {
			await app.vault.create('Damaged record.md', '---\n: : :\n  - invalid\n---\n');
		});
		await browser.waitUntil(() => browser.executeObsidian(({ app }) =>
			Boolean(app.vault.getFileByPath('Damaged record.md')) && app.metadataCache.getCache('Damaged record.md') !== null),
		{ timeout: 15_000 });
		await browser.executeObsidian(({ app }) => {
			// @ts-expect-error internal command API
			app.commands.executeCommandById('crosswalker:explore-framework-connections');
		});
		await $('.crosswalker-connections').waitForDisplayed({ timeout: 20_000 });
		await $('[aria-label="Source set"]').selectByAttribute('value', SOURCE_SET);
		await $('[aria-label="Target set"]').selectByAttribute('value', TARGET_SET);
		await browser.waitUntil(async () => (await $('.cw-connections-output').getText()).includes('Connections: 1'), { timeout: 20_000 });
		expect(await $('.cw-connections-warning').getText()).toContain('Some vault records could not be checked');
		await $('.cw-connections-close').click();
		await $('.crosswalker-connections-modal').waitForExist({ reverse: true });

		// Clean up the damaged record so the remaining tests run on a healthy vault.
		await browser.executeObsidian(async ({ app }) => {
			const file = app.vault.getFileByPath('Damaged record.md');
			if (file) await app.vault.delete(file);
		});
	});

	it('creates a proposed link with Reviewer and Expiry date and renders always-true guidance without stale boxes', async () => {
		// Open the SECOND control (HB-02) to verify preselection works for non-first controls.
		await browser.executeObsidian(async ({ app }) => {
			const file = app.vault.getFileByPath('Frameworks/Harbor-Beacon/HB-02.md')!;
			await app.workspace.getLeaf(false).openFile(file, { active: true });
			// @ts-expect-error internal command API
			app.commands.executeCommandById('crosswalker:link-evidence-to-control');
		});
		await browser.$('.modal-container .dropdown').waitForDisplayed({ timeout: 20_000 });

		// Enter evidence path and trigger lookup.
		await browser.execute(() => {
			const modal = document.querySelector('.modal-container')!;
			const evidence = modal.querySelector<HTMLInputElement>('input[placeholder="Evidence/MFA policy.md"]')!;
			evidence.value = 'Evidence/Access review SOP.md';
			evidence.dispatchEvent(new Event('input'));
			evidence.dispatchEvent(new Event('blur'));
		});
		await browser.waitUntil(() => browser.execute(() => {
			const modal = document.querySelector('.modal-container');
			return Boolean(modal?.textContent?.includes('No link exists for this control and this evidence yet.'));
		}), { timeout: 20_000, timeoutMsg: 'Pair lookup did not settle for new link' });

		// Fill Reviewer and Expiry date, verify Expiry date explanation text.
		const modalInfo = await browser.execute(() => {
			const items = Array.from(document.querySelectorAll<HTMLElement>('.modal-container .setting-item'));
			const find = (name: string) => items.find((el) => el.querySelector('.setting-item-name')?.textContent === name)!;
			const reviewer = find('Reviewer').querySelector<HTMLInputElement>('input')!;
			reviewer.value = 'Morgan Diaz';
			reviewer.dispatchEvent(new Event('input'));
			const expiryItem = find('Expiry date');
			const expiry = expiryItem.querySelector<HTMLInputElement>('input')!;
			expiry.value = '2027-06-30';
			expiry.dispatchEvent(new Event('input'));
			expiry.dispatchEvent(new Event('change'));
			return {
				expiryType: expiry.type,
				expiryDesc: expiryItem.querySelector('.setting-item-description')?.textContent ?? '',
				buttonText: Array.from(document.querySelectorAll('.modal-container button')).map((b) => b.textContent),
			};
		});
		expect(modalInfo.expiryType).toBe('date');
		expect(modalInfo.expiryDesc).toContain('counts through the end of this day');
		expect(modalInfo.buttonText).toContain('Create link');

		// Screenshot the evidence link window with the two new fields in both themes.
		await captureThemes('first-evidence-modal-fields');

		// Save as Proposed and inspect the opened link note.
		await browser.execute(() => {
			const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('.modal-container button'))
				.find((b) => b.textContent === 'Create link')!;
			btn.click();
		});
		await browser.waitUntil(() => browser.execute(() => !document.querySelector('.modal-container')), { timeout: 20_000 });
		proposedLinkPath = await browser.waitUntil(() => browser.executeObsidian(({ app }) => {
			const active = app.workspace.getActiveFile()?.path ?? '';
			return active.startsWith('Evidence/Junctions/') ? active : false;
		}), { timeout: 20_000, timeoutMsg: 'New proposed link note did not open' });

		// Switch to Reading view so the rendered callout is visible in screenshots.
		await browser.executeObsidian(async ({ app }, linkPath) => {
			await app.workspace.getLeaf(false).openFile(app.vault.getFileByPath(linkPath)!, { state: { mode: 'preview' }, active: true });
		}, proposedLinkPath);
		await browser.$('.workspace-leaf.mod-active .markdown-preview-view .callout').waitForDisplayed({ timeout: 15_000 });
		await browser.execute(() => {
			document.querySelector('.workspace-leaf.mod-active .markdown-preview-view .callout')?.scrollIntoView({ block: 'center' });
		});

		const rawProposed = await browser.executeObsidian(({ app }, p) => app.vault.adapter.read(p), proposedLinkPath);
		expect(rawProposed).toContain('status: proposed');
		expect(rawProposed).toContain('reviewer: "Morgan Diaz"');
		expect(rawProposed).toContain('expires_at: 2027-06-30');
		expect(rawProposed).not.toContain('reviewed_against:');
		expect(rawProposed).toContain('[!note] How coverage is checked');
		expect(rawProposed).toContain('Crosswalker: Evidence: link evidence to a control');
		expect(rawProposed).toContain('Crosswalker: Evidence: create coverage report');
		expect(rawProposed).toContain('Evidence for a control');
		expect(rawProposed).not.toContain('Not yet counted');
		expect(rawProposed).not.toContain('Change `status` to `approved`');

		await captureThemes('first-evidence-proposed-note');
	});

	it('approves the proposed link directly from the link note, preserves unshown properties, and keeps hand-approved links counting with a warning', async () => {
		// Add unshown properties to verify the window never clears what it does not display.
		await browser.executeObsidian(async ({ app }, p) => {
			await app.fileManager.processFrontMatter(app.vault.getFileByPath(p)!, (fm) => {
				fm.review_date = '2026-12-30';
				fm.notes = 'Sampled quarterly review records.';
			});
		}, proposedLinkPath);
		await browser.waitUntil(() => browser.executeObsidian(({ app }, p) =>
			app.metadataCache.getCache(p)?.frontmatter?.notes === 'Sampled quarterly review records.', proposedLinkPath),
		{ timeout: 15_000 });

		// Verify the note's file-menu offers the quick entry point to review/update this link.
		const menuTitles = await browser.executeObsidian(({ app, obsidian }, p) => {
			const menu = new obsidian.Menu();
			const titles: string[] = [];
			const orig = menu.addItem.bind(menu);
			menu.addItem = (cb) => orig((item) => {
				const origTitle = item.setTitle.bind(item);
				item.setTitle = (t: string | DocumentFragment) => { titles.push(String(t)); return origTitle(t); };
				cb(item);
			});
			app.workspace.trigger('file-menu', menu, app.vault.getFileByPath(p)!, 'more-options');
			return titles;
		}, proposedLinkPath);
		expect(menuTitles).toContain('Review or update evidence link');

		// Run the command right from the open proposed link note.
		await browser.executeObsidian(({ app }) => {
			// @ts-expect-error internal command API
			app.commands.executeCommandById('crosswalker:link-evidence-to-control');
		});
		await browser.waitUntil(() => browser.execute(() => {
			const modal = document.querySelector('.modal-container');
			return Boolean(modal?.textContent?.includes('already have a link at'));
		}), { timeout: 20_000, timeoutMsg: 'Window did not prefill and resolve the open proposed link note' });

		// Confirm present values are shown and approve in the window.
		const prefilled = await browser.execute(() => {
			const items = Array.from(document.querySelectorAll<HTMLElement>('.modal-container .setting-item'));
			const find = (name: string) => items.find((el) => el.querySelector('.setting-item-name')?.textContent === name)!;
			const statusSelect = find('Status').querySelector<HTMLSelectElement>('select')!;
			const state = {
				control: find('Control').querySelector<HTMLSelectElement>('select')!.value,
				evidence: find('Evidence').querySelector<HTMLInputElement>('input')!.value,
				status: statusSelect.value,
				reviewer: find('Reviewer').querySelector<HTMLInputElement>('input')!.value,
				expiry: find('Expiry date').querySelector<HTMLInputElement>('input')!.value,
				button: Array.from(document.querySelectorAll('.modal-container button')).find((b) => b.classList.contains('mod-cta'))?.textContent ?? '',
			};
			statusSelect.value = 'approved';
			statusSelect.dispatchEvent(new Event('change'));
			return state;
		});
		expect(prefilled).toEqual({
			control: 'Frameworks/Harbor-Beacon/HB-02.md',
			evidence: 'Evidence/Access review SOP.md',
			status: 'proposed',
			reviewer: 'Morgan Diaz',
			expiry: '2027-06-30',
			button: 'Update link',
		});

		await browser.execute(() => {
			const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('.modal-container button'))
				.find((b) => b.textContent === 'Update link')!;
			btn.click();
		});
		await browser.waitUntil(() => browser.execute(() => !document.querySelector('.modal-container')), { timeout: 20_000 });
		await browser.waitUntil(() => browser.executeObsidian(({ app }, p) => {
			const fm = app.metadataCache.getCache(p)?.frontmatter;
			return fm?.status === 'approved' && fm?.reviewed_against?.review_cid === 'sha256-' + '2'.repeat(64);
		}, proposedLinkPath), { timeout: 20_000, timeoutMsg: 'Approved link did not record baseline' });

		// Switch to Reading view and capture light + dark screenshots of the approved link note.
		await browser.executeObsidian(async ({ app }, p) => {
			await app.workspace.getLeaf(false).openFile(app.vault.getFileByPath(p)!, { state: { mode: 'preview' }, active: true });
		}, proposedLinkPath);
		await browser.$('.workspace-leaf.mod-active .markdown-preview-view .callout').waitForDisplayed({ timeout: 15_000 });
		await browser.execute(() => {
			document.querySelector('.workspace-leaf.mod-active .markdown-preview-view .callout')?.scrollIntoView({ block: 'center' });
		});

		const rawApproved = await browser.executeObsidian(({ app }, p) => app.vault.adapter.read(p), proposedLinkPath);
		expect(rawApproved).toContain('status: approved');
		expect(rawApproved).toMatch(/^reviewer: "?Morgan Diaz"?$/m);
		expect(rawApproved).toContain('expires_at: 2027-06-30');
		expect(rawApproved).toContain('review_date: 2026-12-30');
		expect(rawApproved).toContain('notes: Sampled quarterly review records.');
		expect(rawApproved).toContain(`review_cid: ${CID_HB02}`);
		expect(rawApproved).toContain('[!note] How coverage is checked');
		expect(rawApproved).not.toContain('[!note] Counted');

		await captureThemes('first-evidence-approved-note');

		// Also create a hand-approved link on HB-01 (no reviewed_against) and verify
		// the coverage report still counts both controls while warning about HB-01 only.
		await browser.executeObsidian(async ({ app }) => {
			await app.vault.create('Evidence/Junctions/HB-01-hand-approved.md', [
				'---',
				'curie: cwk:hb01-hand-approved',
				'kind: junction-note',
				'title: "HB-01 has evidence: Access review SOP"',
				'subject: "[[Frameworks/Harbor-Beacon/HB-01.md|HB-01]]"',
				'subject_curie: "hb:HB-01"',
				'predicate: has_evidence',
				'object: "[[Evidence/Access review SOP.md|Access review SOP]]"',
				'coverage: full',
				'status: approved',
				'tags: [evidence/junction]',
				'_crosswalker:',
				'  spec_version: "https://crosswalker.dev/spec/tier1.schema.json"',
				'  produced_at: "2026-12-30T12:00:00Z"',
				'---',
				'',
				'# Hand-approved link',
				'',
			].join('\n'));
		});
		await browser.waitUntil(() => browser.executeObsidian(({ app }) =>
			app.metadataCache.getCache('Evidence/Junctions/HB-01-hand-approved.md')?.frontmatter?.status === 'approved'),
		{ timeout: 15_000 });

		await browser.executeObsidianCommand('crosswalker:evidence-coverage-report');
		await browser.waitUntil(() => browser.execute(() => {
			const choice = Array.from(document.querySelectorAll<HTMLElement>('.prompt .suggestion-item'))
				.find((el) => el.innerText.startsWith('hb ('));
			choice?.click();
			return !!choice;
		}), { timeout: 20_000, timeoutMsg: 'Coverage chooser did not list hb' });
		const reportPath = 'Reports/Evidence coverage - hb.md';
		await browser.waitUntil(() => browser.executeObsidian(({ app }, p) => app.workspace.getActiveFile()?.path === p, reportPath),
			{ timeout: 20_000, timeoutMsg: 'Coverage report did not open for hb' });
		const reportText = await browser.executeObsidian(({ app }, p) => app.vault.adapter.read(p), reportPath);
		expect(reportText).toContain('| Fully covered | 2 | 100% | 1 |');
		expect(reportText).toContain('1 control relies on approvals Crosswalker cannot check');
		expect(reportText).toContain('HB-01-hand-approved.md');
		expect(reportText).not.toContain(proposedLinkPath);
	});
});
