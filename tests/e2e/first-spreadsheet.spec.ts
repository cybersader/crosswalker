import { browser } from '@wdio/globals';
import { expect } from 'expect';
import * as XLSX from 'xlsx';
import { createQuery, removeFixtures } from './helpers/acceptance-vault';
import { captureThemes } from './helpers/capture-themes';
import { generate, next, readSource, show, WIZARD, wizardText } from './helpers/own-list-journey';
import { closeImportWizard, openImportWizard } from './helpers/wizard-modal';
import { requireFrontmatterIndexed } from './helpers/vault-readiness';

const rows = [['Control ID', 'Control Name', 'Family'], ['1', 'Gate', 'Doors'], ['2', 'Latch', ''], ['3', 'Bell', 'Alarms'], ['4', 'Sensor', '']];

async function pickWorkbook() {
	const book = XLSX.utils.book_new();
	const sheet = XLSX.utils.aoa_to_sheet([['Building checks'], ['Facilities department'], [], ...rows]);
	sheet['!merges'] = ['A1:C1', 'C5:C6', 'C7:C8'].map(XLSX.utils.decode_range);
	XLSX.utils.book_append_sheet(book, sheet, 'Checks');
	const bytes = XLSX.write(book, { type: 'base64', bookType: 'xlsx' }) as string;
	expect(await openImportWizard()).toMatchObject({ opened: true });
	await browser.execute((bytes, wizard) => {
		const input = document.querySelector<HTMLInputElement>(`${wizard} input[type=file]`)!;
		const files = new DataTransfer();
		files.items.add(new File([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))], 'building.xlsx'));
		input.files = files.files;
		input.dispatchEvent(new Event('change'));
	}, bytes, WIZARD);
	await browser.waitUntil(async () => (await wizardText()).includes('Header row'));
	await acceptHeader('excel');
}

async function acceptHeader(format: string) {
	await next('Row 4 has column names: Control ID, Control Name, Family.');
	await show('.crosswalker-header-choice', `first-${format}-header`);
	await browser.$(`${WIZARD} .crosswalker-header-choice button`).click();
	await browser.waitUntil(async () => (await wizardText()).includes('Recognize each control by'));
}

describe('Importing a spreadsheet with grouped controls', function () {
	this.timeout(200_000);
	before(async () => {
		await browser.executeObsidian(({ app }) => {
			// @ts-expect-error internal plugin API
			const settings = app.plugins.plugins.crosswalker.settings;
			settings.enableConfigSuggestions = settings.enableDraftSessions = settings.enableShapeWorkbench = false;
		});
	});
	afterEach(async () => { await closeImportWizard(); });
	after(async () => { await removeFixtures('Frameworks/building', 'Frameworks/warehouse', 'Frameworks/incomplete', 'Frameworks/yard', '_crosswalker/queries/controls-by-family', 'Family checks.md'); });

	it('names the boundary that stops a subcategory repeating into another family', async () => {
		await readSource(['Control ID,Control Name,Family,Sub', '1,Gate,Doors,Locks', '2,Latch,Doors,',
			'3,Bell,Alarms,', '4,Sensor,Alarms,Sirens'].join('\n'), 'sections.csv');
		await browser.execute(wizard => {
			const column = [...document.querySelectorAll(`${wizard} .crosswalker-col-name span`)].find(el => el.textContent === 'Sub');
			const select = column!.closest('tr')!.querySelector('select')!;
			select.value = 'hierarchy';
			select.dispatchEvent(new Event('change'));
		}, WIZARD);
		expect(await wizardText()).toContain('1 row has a blank after a value like “Locks”');
		await browser.$(`${WIZARD} .crosswalker-repeat .checkbox-container`).click();
		expect(await wizardText()).toContain('Each blank uses the value above it, until Family changes.');
		await show('.crosswalker-repeat', 'first-nested-choice');
	});

	for (const name of ['building', 'warehouse']) {
		it(`groups the notes from ${name} by the categories the person saw in preview`, async () => {
			if (name === 'building') {
				await pickWorkbook();
				expect(await wizardText()).toContain('vertically merged');
				await show('.crosswalker-repeat', 'first-excel-merged');
			} else {
				expect(await openImportWizard()).toMatchObject({ opened: true });
				await browser.execute((csv, wizard) => {
					const input = document.querySelector<HTMLInputElement>(`${wizard} input[type=file]`)!;
					const files = new DataTransfer();
					files.items.add(new File([csv], 'warehouse.csv'));
					input.files = files.files;
					input.dispatchEvent(new Event('change'));
				}, 'Warehouse checks\nPrepared in May\n\n' + rows.map(row => row.join(',')).join('\n'), WIZARD);
				await acceptHeader('csv');
				expect(await wizardText()).toContain('2 rows have a blank after a value like “Doors”');
				await show('.crosswalker-repeat', 'first-csv-choice');
				await browser.$(`${WIZARD} .crosswalker-repeat .checkbox-container`).click();
				expect(await wizardText()).toContain('Each blank uses the value above it');
			}
			const example = await browser.execute(wizard => {
				const cell = [...document.querySelectorAll<HTMLElement>(`${wizard} .crosswalker-vault-preview`)]
					.find(el => el.textContent?.includes('family: Doors'));
				cell?.scrollIntoView({ block: 'center' });
				return cell?.innerText;
			}, WIZARD);
			expect(example).toContain('Doors/, family: Doors');
			await captureThemes(`first-${name}-properties`);
			await next('Preview output');
			expect(await wizardText()).toContain('All 4 previewed rows match');
			await show('.crosswalker-render-banner', `first-${name}-preview`);
			await next('Generate notes');
			await generate();
			const root = `Frameworks/${name}`;
			const paths = ['Doors/Gate', 'Doors/Latch', 'Alarms/Bell', 'Alarms/Sensor'].map(path => `${root}/${path}.md`);
			await requireFrontmatterIndexed({ pathPrefixes: paths, expectedCount: 4, requireKeys: ['_crosswalker'] });
			await closeImportWizard();
			const rule = await browser.executeObsidian(async ({ app }, path) => {
				const file = app.vault.getFileByPath(path)!;
				await app.workspace.getLeaf().openFile(file);
				const fm = app.metadataCache.getFileCache(file)!.frontmatter!;
				return { family: fm.family, fill: fm._crosswalker.import_set.fill_down };
			}, paths[1]);
			expect(rule).toEqual({ family: 'Doors', fill: name === 'building' ? [] : ['Family'] });
			await captureThemes(`first-${name}-result`);
		});

		if (name === 'building') it('finds both controls in Doors with the built-in family filter', async () => {
			await browser.executeObsidian(async ({ app }) => { await app.vault.create('Family checks.md', '# Family checks\n'); });
			await createQuery('Family checks.md', 'Controls by family', 'controls-by-family', 'Doors');
			const selector = '.workspace-leaf.mod-active .bases-view[data-view-type="list"] .bases-list-item';
			await browser.$(selector).waitForDisplayed({ timeout: 10_000 });
			const results = await browser.execute(selector => Array.from(document.querySelectorAll<HTMLElement>(selector), row => row.innerText), selector);
			expect(results).toHaveLength(2);
			expect(results.every(row => row.includes('Doors'))).toBe(true);
			const links = await browser.execute(selector => Array.from(document.querySelectorAll(selector), row => row.querySelector<HTMLElement>('.bases-rendered-value')?.innerText), selector);
			expect([...links].sort()).toEqual(['Gate', 'Latch']);
			await captureThemes('first-family-query');
			await browser.$(`${selector} .bases-rendered-value`).click();
			await browser.waitUntil(async () => (await browser.executeObsidian(({ app }) => app.workspace.getActiveFile()?.path))
				=== `Frameworks/building/Doors/${links[0]}.md`, { timeout: 10_000, timeoutMsg: 'The first result did not open its control note' });
		});
	}

	it('offers a refresh after a rename but leaves the new set selected', async () => {
		const list = (n: number) => Array.from({ length: n }, (_, i) => `Y-${i + 1},Check ${i + 1},${i === 0 ? 'Yard' : i === 14 ? 'Shed' : ''}`).join('\n');
		await readSource(`Control ID,Control Name,Family\n${list(28)}`, 'yard.csv');
		await browser.$(`${WIZARD} .crosswalker-repeat .checkbox-container`).click();
		await next('Preview output');
		await next('Generate notes');
		await generate();
		await requireFrontmatterIndexed({ pathPrefixes: Array.from({ length: 28 }, (_, i) => `Frameworks/yard/${i < 14 ? 'Yard' : 'Shed'}/Check ${i + 1}.md`), expectedCount: 28, requireKeys: ['_crosswalker'] });
		await closeImportWizard();
		await readSource(`Control ID,Control Name,Family\n${list(26)}\nY-51,New gate,\nY-52,New door,`, 'revised.csv');
		await next('Preview output');
		await next('26 of 28 IDs match');
		const review = browser.$(`${WIZARD} .crosswalker-import-set-review`);
		expect(await review.$('select').getValue()).toBe('__new__');
		expect(await review.getText()).not.toContain('none overlap');
		await show('.crosswalker-import-set-review button', 'first-renamed');
		await review.$('button').click();
		await browser.waitUntil(async () => (await wizardText()).includes('Recognizing each control by: Control ID'));
		await browser.$(`${WIZARD} .crosswalker-import-set-review button`).click();
		await browser.waitUntil(async () => (await wizardText()).includes('26 of 28 IDs match'));
		expect(await browser.$(`${WIZARD} .crosswalker-import-set-review select`).getValue()).toBe('__new__');
	});

	it('marks an incomplete import in the workspace after preview names the refused row', async () => {
		await readSource('Control ID,Control Name\n1,Open gate\n2,Lock gate\n3,Lock gate', 'incomplete.csv');
		await next('Preview output');
		expect(await wizardText()).toContain('1 row will not become a note');
		await next('Generate notes');
		await generate();
		await browser.waitUntil(async () => (await wizardText()).includes('Generation results'), { timeout: 30_000 });
		await closeImportWizard();
		await browser.executeObsidianCommand('crosswalker:open-crosswalker-workspace');
		const warning = browser.$('.crosswalker-incomplete');
		await warning.waitForDisplayed({ timeout: 20_000 });
		expect(await warning.getText()).toContain('Refresh this framework again');
		await browser.execute(() => document.querySelector('.crosswalker-incomplete')?.scrollIntoView({ block: 'center' }));
		await captureThemes('first-incomplete');
	});
});
