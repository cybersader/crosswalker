import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  anchorsOf,
  checkLinks,
  slugify,
  toInternalTarget,
} from '../../scripts/check-links.mjs';

test('slugify matches Astro/Starlight/github-slugger rules', () => {
  assert.equal(slugify('Overview: v0.1'), 'overview-v01');
  assert.equal(slugify('§7 Tier 2 sidecar SQL schema (sqlite-wasm projection)'), '7-tier-2-sidecar-sql-schema-sqlite-wasm-projection');
  assert.equal(slugify('MITRE ATT&CK — the gold standard :badge[Best Practice]'), 'mitre-attck--the-gold-standard');
  assert.equal(slugify('What `ParsedData` is (and isn\'t)'), 'what-parseddata-is-and-isnt');
  assert.equal(slugify('Preserve `snake_case` and _emphasis_ and **bold**'), 'preserve-snake_case-and-emphasis-and-bold');
  assert.equal(slugify('The two kinds of link <span id="edge-models"></span>'), 'the-two-kinds-of-link');
  assert.equal(slugify('Link to [OSCAL](https://example.com) spec'), 'link-to-oscal-spec');
});

test('anchorsOf tracks duplicate heading suffixes, custom {#id}, HTML ids, and skips code/frontmatter', () => {
  const md = [
    '---',
    'title: Example',
    '# Not a heading',
    '---',
    '',
    '## Overview',
    '### What changed',
    '### What changed',
    '### What changed 1',
    '### What changed',
    '## Custom Section {#my-custom-id}',
    '## Inline Anchor <span id="legacy-anchor"></span>',
    '<div id="box-1"></div>',
    "<svg><symbol id='icon-a'/></svg>",
    'Inline `<span id="not-real"></span>` should be ignored.',
    '```md',
    '## Heading Inside Fence',
    '<div id="fence-id"></div>',
    '```',
  ].join('\n');

  const anchors = anchorsOf(md);
  assert.ok(anchors.has('_top'));
  assert.ok(anchors.has('overview'));
  assert.ok(anchors.has('what-changed'));
  assert.ok(anchors.has('what-changed-1'));
  assert.ok(anchors.has('what-changed-1-1'));
  assert.ok(anchors.has('what-changed-2'));
  assert.ok(anchors.has('my-custom-id'));
  assert.ok(!anchors.has('custom-section'));
  assert.ok(anchors.has('inline-anchor'));
  assert.ok(anchors.has('legacy-anchor'));
  assert.ok(anchors.has('box-1'));
  assert.ok(anchors.has('icon-a'));
  assert.ok(!anchors.has('not-real'));
  assert.ok(!anchors.has('heading-inside-fence'));
  assert.ok(!anchors.has('fence-id'));
  assert.ok(!anchors.has('not-a-heading'));

  const rootAnchors = anchorsOf('## Quick start\n', { includeStarlightTop: false });
  assert.ok(rootAnchors.has('quick-start'));
  assert.ok(!rootAnchors.has('_top'));
});

test('toInternalTarget separates route and fragment and ignores external URLs', () => {
  assert.deepEqual(
    toInternalTarget('/crosswalker/concepts/problem/?x=1#why-it-matters'),
    { route: '/concepts/problem', fragment: 'why-it-matters' },
  );
  assert.deepEqual(
    toInternalTarget('https://crosswalker.io/agent-context/spec/#4-recipe'),
    { route: '/agent-context/spec', fragment: '4-recipe' },
  );
  assert.deepEqual(
    toInternalTarget('https://cybersader.github.io/crosswalker/guide/#intro'),
    { route: '/guide', fragment: 'intro' },
  );
  assert.equal(toInternalTarget('https://github.com/cybersader/crosswalker#readme'), null);
  assert.equal(toInternalTarget('https://example.com/page#frag'), null);
  assert.equal(toInternalTarget('mailto:test@example.com'), null);
});

test('checkLinks validates cross-page, same-page, and root-file fragments while ignoring external URLs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cw-check-links-'));
  const docsDir = join(dir, 'docs/src/content/docs/concepts');
  mkdirSync(docsDir, { recursive: true });

  writeFileSync(
    join(docsDir, 'target.mdx'),
    [
      '---',
      'title: Target',
      '---',
      '## First Heading',
      '### Repeated',
      '### Repeated',
      '## Renamed {#explicit-anchor}',
      '<span id="html-anchor"></span>',
    ].join('\n'),
  );

  writeFileSync(
    join(docsDir, 'source.mdx'),
    [
      '---',
      'title: Source',
      '---',
      '## Local Section',
      '- [valid heading](/concepts/target/#first-heading)',
      '- [valid duplicate](/crosswalker/concepts/target/#repeated-1)',
      '- [valid custom id](https://crosswalker.io/concepts/target/#explicit-anchor)',
      '- [valid html id](/concepts/target/#html-anchor)',
      '- [valid top](/concepts/target/#_top)',
      '- [valid same-page](#local-section)',
      '- [external with frag](https://example.com/nowhere#does-not-matter)',
      '- [generated blog with frag](/blog/#anything)',
      '- [broken cross-page anchor](/concepts/target/#missing-heading)',
      '- [broken same-page anchor](#does-not-exist)',
      '- [broken page](/concepts/nonexistent/#whatever)',
    ].join('\n'),
  );

  writeFileSync(
    join(dir, 'README.md'),
    [
      '## Quick start',
      '- [root same-page ok](#quick-start)',
      '- [root cross-page ok](https://crosswalker.io/concepts/target/#first-heading)',
      '- [root external ignored](https://github.com/cybersader/crosswalker/blob/main/CHANGELOG.md#anything)',
      '- [root broken cross-page](https://crosswalker.io/concepts/target/#nope)',
      '- [root broken same-page](#missing-root)',
    ].join('\n'),
  );

  const result = await checkLinks(dir);
  assert.equal(result.pagesCount, 2);
  assert.equal(result.fragmentsChecked, 12);
  assert.deepEqual(
    result.errors.map((e) => ({ file: e.file, target: e.target, reason: e.reason })),
    [
      { file: 'docs/src/content/docs/concepts/source.mdx', target: '/concepts/target/#missing-heading', reason: 'anchor' },
      { file: 'docs/src/content/docs/concepts/source.mdx', target: '#does-not-exist', reason: 'anchor' },
      { file: 'docs/src/content/docs/concepts/source.mdx', target: '/concepts/nonexistent/#whatever', reason: 'page' },
      { file: 'README.md', target: 'https://crosswalker.io/concepts/target/#nope', reason: 'anchor' },
      { file: 'README.md', target: '#missing-root', reason: 'anchor' },
    ],
  );
});
