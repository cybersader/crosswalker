/** Real GRC analysis templates against tiny synthetic data in the disposable WDIO vault. */
import { browser } from '@wdio/globals';
import { expect } from 'expect';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { frontmatterToYaml, noteLink } from '../../tools/lib/crosswalk-shared';
import { openVaultFile, readPivot } from './helpers/acceptance-vault';
import { nativeRows, table } from './helpers/flagship-vault';
import { requireFrontmatterIndexed } from './helpers/vault-readiness';

const OUT = path.resolve('test-screenshots');
const coverage = 'GRC analysis/Crosswalk Coverage';
const adoption = 'GRC analysis/Framework adoption';
const templates = {
  heatmap: `${coverage}/4 - CSF function x CRI group (heatmap).base`,
  lookup: `${coverage}/5 - Concept 360 - AC-2 across all crosswalks.base`,
  cis: `${adoption}/1 - CIS safeguards by IG tier.base`,
  scf: `${adoption}/2 - SCF domain browser.base`,
  hub: `${adoption}/3 - SCF hub - adopt once satisfy many.base`,
  index: `${adoption}/Framework adoption.md`,
};
const mappings = '_crosswalker/mappings';
const edge = `${mappings}/nist-csf-to-800-53/cw-nist-csf-2-de-ae-02--nist-800-53-au-6.md`;
const concepts = 'Frameworks/Synthetic';
const cis = 'Frameworks/_licensed/CIS-v8';
const scf = 'Frameworks/_licensed/SCF';

async function seedAnalysis() {
  // The folder names are part of the templates' filters. Never read a licensed import.
  const notes: Record<string, string> = {};
  function note(file: string, fields: Record<string, unknown>, body = '') {
    notes[file] = frontmatterToYaml(fields) + body;
  }
  for (const id of ['AC-2', 'AU-6', 'DE.AE-02']) note(`${concepts}/${id}.md`, { title: id });
  note(`${cis}/A.md`, { safeguard_id: 'A', title: 'Blue station', control: 'Stations', ig1: 'x', asset_class: 'Device', security_function: 'Identify' });
  note(`${cis}/B.md`, { safeguard_id: 'B', title: 'Green station', control: 'Stations', ig1: 'x', asset_class: 'Device', security_function: 'Protect' });
  note(`${cis}/C.md`, { safeguard_id: 'C', title: 'Later tier', control: 'Stations', ig1: '', ig2: 'x' });
  note(`${scf}/LAB-1.md`, { scf_id: 'LAB-1', title: 'Sample badge', domain: 'Laboratory' });
  note(`${scf}/OPS-2.md`, { scf_id: 'OPS-2', title: 'Sample roster', domain: 'Operations' });
  note(`${mappings}/nist-csf-to-cri/detect.md`, { subject_group: 'DE', object_group: 'Alpha' });
  note(`${mappings}/nist-csf-to-cri/protect.md`, { subject_group: 'PR', object_group: 'Beta' });
  note(`${mappings}/scf-to-800-53/badge.md`, {
    source_framework: 'scf', target_framework: 'nist-800-53', subject_group: 'LAB',
    subject_id: 'scf:LAB-1', object_id: 'nist-800-53:AC-2', predicate_id: 'intersects_with',
    subject_note: noteLink(scf, 'LAB-1'), object_note: noteLink(concepts, 'AC-2'), match_confidence: 0.8,
  });
  note(`${mappings}/scf-to-cis/roster.md`, { source_framework: 'scf', target_framework: 'cis', subject_group: 'OPS' });
  note(`${mappings}/800-53-to-csf/sample.md`, {
    source_framework: 'nist-800-53', subject_id: 'nist-800-53:AC-2', object_id: 'nist-csf-2:DE.AE-02',
    subject_note: noteLink(concepts, 'AC-2'), object_note: noteLink(concepts, 'DE.AE-02'),
    predicate_id: 'is_narrower_than', match_confidence: 0.9,
  });
  const from = noteLink(concepts, 'DE.AE-02');
  const to = noteLink(concepts, 'AU-6');
  note(edge, {
    subject_id: 'nist-csf-2:DE.AE-02', object_id: 'nist-800-53:AU-6', predicate_id: 'intersects_with',
    subject_note: from, object_note: to,
  }, `${from} intersects_with ${to}\n`);

  const files = Object.values(templates).map(file => [file, readFileSync(path.join('test-vault', file), 'utf8')]);
  await browser.executeObsidian(async ({ app }, files) => {
    for (const [file, contents] of files) {
      const folder = file.slice(0, file.lastIndexOf('/'));
      if (!app.vault.getFolderByPath(folder)) await app.vault.createFolder(folder);
      await app.vault.create(file, contents);
    }
  }, [...files, ...Object.entries(notes)]);
  const paths = Object.keys(notes);
  await requireFrontmatterIndexed({ pathPrefixes: paths, expectedCount: paths.length });
}

async function openPath(file: string) {
  await openVaultFile(file);
  const active = await browser.executeObsidian(async ({ app, obsidian }) => {
    const markdown = app.workspace.getActiveViewOfType(obsidian.MarkdownView);
    if (markdown) await markdown.setState({ ...markdown.getState(), mode: 'preview' }, { history: false });
    return app.workspace.getActiveFile()?.path;
  });
  expect(active).toBe(file);
}

const preview = '.workspace-leaf.mod-active .markdown-preview-view';

describe('Visual — GRC analysis suite', function () {
  before(async () => {
    mkdirSync(OUT, { recursive: true });
    await seedAnalysis();
    // Keep the first-run notice out of the screenshots, without dismissing errors.
    await browser.execute(() => {
      for (const notice of document.querySelectorAll<HTMLElement>('.notice')) {
        if (notice.innerText.startsWith('Crosswalker is ready.')) notice.click();
      }
    });
  });

  it('4 — CSF × CRI triangle heatmap', async () => {
    await openPath(templates.heatmap);
    expect(await readPivot()).toEqual({ columns: ['Alpha', 'Beta'], rows: [['DE', '1', null], ['PR', null, '1']] });
    expect(await browser.$$('.workspace-leaf.mod-active .crosswalker-pivot-cell-heatmap:not(.crosswalker-pivot-cell-empty)')).toHaveLength(2);
    await browser.saveScreenshot(path.join(OUT, 'grc-4-csf-cri-heatmap.png'));
  });

  it('5 — AC-2 concept-360 lookup with click-through links', async () => {
    await openPath(templates.lookup);
    expect(await nativeRows(2, ['subject_note', 'predicate_id', 'object_note'])).toEqual([
      ['AC-2', 'is_narrower_than', 'DE.AE-02'], ['LAB-1', 'intersects_with', 'AC-2'],
    ]);
    const links = `${table} .bases-table-cell .internal-link:not(.is-unresolved)`;
    const targets = await browser.execute(selector => Array.from(document.querySelectorAll(selector),
      link => link.getAttribute('data-href')), links);
    expect(targets).toEqual([`${concepts}/AC-2`, `${concepts}/DE.AE-02`, `${scf}/LAB-1`, `${concepts}/AC-2`]);
    await browser.saveScreenshot(path.join(OUT, 'grc-5-concept-360.png'));
    await browser.$(`${links}[data-href="${concepts}/AC-2"]`).click();
    await browser.waitUntil(() => browser.executeObsidian(({ app }, target) => app.workspace.getActiveFile()?.path === target,
      `${concepts}/AC-2.md`), { timeoutMsg: 'AC-2 link did not open its concept note' });
  });

  it('CIS safeguards by IG tier', async () => {
    await openPath(templates.cis);
    expect(await nativeRows(2, ['safeguard_id', 'title'])).toEqual([['A', 'Blue station'], ['B', 'Green station']]);
    await browser.saveScreenshot(path.join(OUT, 'grc-cis-ig-tiers.png'));
  });

  it('SCF domain browser', async () => {
    await openPath(templates.scf);
    expect(await nativeRows(2, ['scf_id', 'title'])).toEqual([['LAB-1', 'Sample badge'], ['OPS-2', 'Sample roster']]);
    const domains = await browser.execute(selector => Array.from(document.querySelectorAll(selector),
      group => group.textContent), `${table} .bases-group-value`);
    expect(domains).toEqual(['Laboratory', 'Operations']);
    await browser.saveScreenshot(path.join(OUT, 'grc-scf-domains.png'));
  });

  it('SCF hub matrix — adopt once satisfy many', async () => {
    await openPath(templates.hub);
    expect(await readPivot()).toEqual({ columns: ['cis', 'nist-800-53'], rows: [['LAB', null, '1'], ['OPS', '1', null]] });
    await browser.saveScreenshot(path.join(OUT, 'grc-scf-hub-matrix.png'));
  });

  it('Framework adoption index note with embedded views', async () => {
    await openPath(templates.index);
    for (const [file, selector, result] of [
      [templates.cis, '.bases-table-cell', 'Blue station'],
      [templates.scf, '.bases-table-cell', 'Sample badge'],
      [templates.hub, '.crosswalker-pivot-col-header', 'nist-800-53'],
    ]) {
      const embed = `${preview} .internal-embed[src="${path.basename(file)}"]`;
      await browser.$(embed).waitForExist();
      await browser.execute(sel => document.querySelector(sel)!.scrollIntoView({ block: 'center' }), embed);
      await browser.waitUntil(() => browser.execute((sel, text) => Array.from(document.querySelectorAll<HTMLElement>(sel))
        .some(el => el.innerText === text && el.checkVisibility()), `${embed} ${selector}`, result),
      { timeoutMsg: `No ${result} in ${file}` });
    }
    await browser.saveScreenshot(path.join(OUT, 'grc-framework-adoption-index.png'));
  });

  it('edge note body renders live wikilinks', async () => {
    await openPath(edge);
    for (const id of ['DE.AE-02', 'AU-6']) {
      await browser.$(`${preview} p a.internal-link:not(.is-unresolved)[data-href="${concepts}/${id}"]`).waitForDisplayed();
    }
    await browser.saveScreenshot(path.join(OUT, 'grc-edge-note-wikilinks.png'));
  });
});
