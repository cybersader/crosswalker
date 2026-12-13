#!/usr/bin/env node
/**
 * Internal documentation link and fragment checker.
 *
 * Every page under docs/src/content/docs/ is routed by its file path, so an
 * internal link — including its `#fragment` anchor — is resolvable purely from
 * the filesystem: no build, no browser, no network. This gate resolves each one
 * and fails on the misses.
 *
 * Why this exists: on 2026-08-28 a sweep found 68 files' worth of links
 * pointing at challenge briefs that had been archived out from under them,
 * across eighteen briefs and months of archiving. Starlight does not validate
 * internal links or anchors, and Astro will happily build and deploy a page
 * full of broken ones, so every miss was a silent 404 or dead jump for anyone
 * who followed it. Nothing in CI could see it: the site built green the entire
 * time.
 *
 * This is deliberately a MECHANICAL check in the sense of the repo's
 * detection-profile rule (root CLAUDE.md § "Why this lives here"): a link
 * either resolves to a file (and, when it carries a `#fragment`, to a heading
 * slug or explicit element id on that file) or it does not. Heading slugs
 * follow github-slugger, which Astro and Starlight use — including `-1`/`-2`
 * duplicate suffixes, `:badge[...]` directive stripping, explicit `{#custom-id}`
 * heading IDs, inline HTML `id="..."` attributes, and Starlight's `_top`.
 *
 * What it checks:
 *   - Markdown links            [text](/crosswalker/...#anchor) and [text](#anchor)
 *   - Reference definitions     [ref]: /crosswalker/...#anchor
 *   - Inline HTML hrefs/srcs    href="/crosswalker/...#anchor"  (the docs use
 *                               hand-written HTML/SVG diagrams extensively)
 *   - All internal spellings: root-absolute `/...`, legacy `/crosswalker/...`,
 *     and site-absolute `https://crosswalker.io/...` / `https://cybersader.github.io/crosswalker/...`
 *
 * What it skips:
 *   - Fenced and inline code (a link inside an example is not a link)
 *   - External URLs (no network calls — this gate stays offline and fast)
 *   - Query strings (stripped before resolution)
 *   - Anchors on generated routes (/blog, /tags) and public assets (no page source)
 *   - Bare `#` with no fragment identifier
 *
 * Usage:
 *   bun run check:links [--repo-root <dir>] [--help]
 *
 * Pass: every internal link resolves to a page file or public asset, and every
 *       `#fragment` resolves to a heading slug or explicit id on the target page.
 * Fail: one or more do not, reported as file:line with the offending target.
 */

import { readFile, readdir } from 'node:fs/promises';
import { resolve, join, relative, extname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

// Shared website normalization recognizes root routes and both legacy prefixes.
import { sitePath } from '../docs/site-urls.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = fileURLToPath(new URL('.', import.meta.url));
const defaultRepoRoot = resolve(__dirname, '..');
const BASE = '';

/**
 * Routes that exist at build time but have no file on disk, because a
 * Starlight plugin generates them. Without these the gate reports false
 * positives on links that work perfectly in production — and a checker that
 * cries wolf is worse than no checker, because the next real breakage gets
 * waved through with the noise.
 *
 * Source of truth is `plugins:` in docs/astro.config.mjs:
 *   - starlightBlog({ prefix: 'blog' })  → /blog (index) and /blog/tags/<tag>
 *   - starlightTagsPlugin()              → /tags and /tags/<tag>
 *
 * Individual blog POSTS are ordinary files under docs/blog/ and still resolve
 * normally, so a typo in a post link is still caught. Only the generated
 * index and tag listings are exempt. If a plugin is added, removed, or
 * re-prefixed, update this list in the same change.
 */
const GENERATED_ROUTE_PREFIXES = [`${BASE}/blog`, `${BASE}/tags`];

export function isGeneratedRoute(route) {
  return GENERATED_ROUTE_PREFIXES.some(
    (prefix) => route === prefix || route.startsWith(`${prefix}/`),
  );
}

const isTTY = process.stdout.isTTY;
const c = {
  reset: isTTY ? '\x1b[0m' : '',
  dim: isTTY ? '\x1b[2m' : '',
  red: isTTY ? '\x1b[31m' : '',
  green: isTTY ? '\x1b[32m' : '',
  cyan: isTTY ? '\x1b[36m' : '',
  bold: isTTY ? '\x1b[1m' : '',
};

const PAGE_EXTS = new Set(['.md', '.mdx']);

/**
 * Repo-root files that link INTO the docs site and are read by people or
 * agents who cannot see a 404 coming. README is the public front door on
 * GitHub; the CLAUDE.md pair is the first thing an agent reads and routes
 * nearly all of its knowledge-base navigation through site URLs. A rotted
 * link here misdirects exactly the reader with the least context.
 */
export const ROOT_FILES = ['README.md', 'ROADMAP.md', 'CLAUDE.md', '.claude/CLAUDE.md', 'CHANGELOG.md'];

const HELP = `check-links: every internal docs link resolves to a page, and every #fragment to a heading or id.

Usage: node scripts/check-links.mjs [--repo-root <dir>] [--help]

Scans docs/src/content/docs/**/*.md(x) plus ${ROOT_FILES.join(', ')}.
Exit 0 when every internal link and fragment resolves, 1 otherwise.`;

/** Recursively collect files, skipping `.ck/` snapshot dirs and dotfiles. */
async function walk(dir, out = []) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, out);
    else out.push(full);
  }
  return out;
}

/**
 * The route a page file is published at. Mirrors Astro content-collection
 * routing: path minus extension, with `index` collapsing to its directory.
 * Verified safe for this repo because no page sets a `slug:` override and no
 * filename contains uppercase (both asserted before this gate was written).
 */
export function routeForPage(docsRoot, absPath) {
  const rel = relative(docsRoot, absPath).split(/[\\/]/).join('/');
  let withoutExt = rel.slice(0, rel.length - extname(rel).length);
  if (basename(withoutExt) === 'index') {
    withoutExt = withoutExt.slice(0, Math.max(0, withoutExt.length - 'index'.length - 1));
  }
  return withoutExt ? `${BASE}/${withoutExt}` : '/';
}

/**
 * Blank out fenced code blocks and inline code spans, preserving line numbers
 * so reported positions stay accurate. A link inside a code sample documents
 * syntax; it is not a link the reader can follow.
 */
export function stripCode(source) {
  const lines = source.split('\n');
  let inFence = false;
  return lines.map((line) => {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      return '';
    }
    if (inFence) return '';
    return line.replace(/`[^`]*`/g, '');
  });
}

/** Every link target on a line, as {target, line}. */
export function extractLinks(lines) {
  const found = [];
  const patterns = [
    /\]\(\s*([^)\s]+)/g,          // [text](target) — stops at space so titles are excluded
    /^\s*\[[^\]]+\]:\s*(\S+)/g,   // [ref]: target
    /(?:href|src)\s*=\s*"([^"]+)"/g,      // <a href="target">
    /(?:href|src)\s*=\s*'([^']+)'/g,
  ];
  lines.forEach((line, i) => {
    for (const re of patterns) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(line)) !== null) found.push({ target: m[1], line: i + 1 });
    }
  });
  return found;
}

/**
 * Normalize a raw link into `{ route, fragment }` when it targets the docs
 * site, or `null` when it is external or otherwise out of scope.
 */
export function toInternalTarget(raw) {
  const target = sitePath(raw.trim());
  if (!target.startsWith('/') || target.startsWith('//')) return null;
  const hashAt = target.indexOf('#');
  let fragment = hashAt >= 0 ? target.slice(hashAt + 1) : '';
  let route = (hashAt >= 0 ? target.slice(0, hashAt) : target).split('?')[0];
  if (route.length > 1 && route.endsWith('/')) route = route.slice(0, -1);
  try {
    route = decodeURIComponent(route);
  } catch {
    /* leave as-is; a malformed escape will simply fail to resolve */
  }
  try {
    fragment = decodeURIComponent(fragment);
  } catch {
    /* leave as-is */
  }
  return { route, fragment };
}

/** Just the route part of an internal link, or null. */
export function toInternalRoute(raw) {
  const parsed = toInternalTarget(raw);
  return parsed === null ? null : parsed.route;
}

/**
 * Compute a heading slug matching Astro, Starlight, and github-slugger:
 * strip inline HTML tags, Starlight heading-badge directives, and Markdown
 * emphasis/link/code wrappers so we slugify rendered text; then lowercase,
 * keep Unicode letters/marks/numbers/connector-punctuation/space/hyphen, and
 * turn each space into a hyphen.
 */
export function slugify(headingText) {
  const text = headingText
    .replace(/<[^>]+>/g, '')                                // inline HTML tags
    .replace(/:[a-z][\w-]*\[[^\]]*\](\{[^}]*\})?/gi, '')    // :badge[...] directives render outside heading text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')              // links and images: keep visible text
    .replace(/`([^`]*)`/g, '$1')                            // inline code: keep literal text
    .replace(/\*\*([^*]+)\*\*/g, '$1')                      // **strong**
    .replace(/\*([^*]+)\*/g, '$1')                          // *emphasis*
    .replace(/~~([^~]+)~~/g, '$1')                          // ~~strikethrough~~
    .replace(/(^|\s)(?<!\\)_+([^_\s][^_]*?)_+(?=\s|$|[.,:;!?)])/g, '$1$2') // _emphasis_ (keep snake_case)
    .replace(/\\([_-])/g, '$1')                             // unescape \_ and \-
    .trim();
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{Nd}\p{Nl}\p{Pc} -]/gu, '')
    .replace(/ /g, '-');
}

/**
 * Every anchor a Markdown/MDX document exposes:
 *   - Heading slugs with github-slugger duplicate disambiguation (`-1`, `-2`, …)
 *   - Explicit `{#custom-id}` heading suffixes
 *   - Inline HTML/SVG `id="..."` and `id='...'` attributes (outside code spans)
 *   - Starlight's built-in `_top` anchor (for docs pages)
 */
export function anchorsOf(source, { includeStarlightTop = true } = {}) {
  const anchors = new Set(includeStarlightTop ? ['_top'] : []);
  const occurrences = Object.create(null);
  let inFence = false;
  let inFrontmatter = false;

  const uniqueSlug = (base) => {
    let result = base;
    while (Object.prototype.hasOwnProperty.call(occurrences, result)) {
      occurrences[base] += 1;
      result = `${base}-${occurrences[base]}`;
    }
    occurrences[result] = 0;
    return result;
  };

  source.split('\n').forEach((line, i) => {
    if (i === 0 && line.trim() === '---') {
      inFrontmatter = true;
      return;
    }
    if (inFrontmatter) {
      if (line.trim() === '---') inFrontmatter = false;
      return;
    }
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      return;
    }
    if (inFence) return;

    const heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      const custom = /\s*\{#([^}\s]+)\}\s*$/.exec(heading[1]);
      if (custom) {
        anchors.add(custom[1]);
      } else {
        const base = slugify(heading[1]);
        if (base) anchors.add(uniqueSlug(base));
      }
    }

    const lineWithoutInlineCode = line.replace(/`[^`]*`/g, '');
    const idRe = /<[A-Za-z][\w:-]*\b[^>]*?\sid\s*=\s*(?:"([^"]+)"|'([^']+)')/g;
    let m;
    while ((m = idRe.exec(lineWithoutInlineCode)) !== null) {
      anchors.add(m[1] ?? m[2]);
    }
  });

  return anchors;
}

/**
 * Scan all docs pages and root Markdown files under `repoRoot` and return
 * link + fragment verification counts and errors.
 */
export async function checkLinks(repoRoot = defaultRepoRoot) {
  const docsRoot = resolve(repoRoot, 'docs/src/content/docs');
  const publicRoot = resolve(repoRoot, 'docs/public');

  const allFiles = await walk(docsRoot);
  const pages = allFiles.filter((f) => PAGE_EXTS.has(extname(f)));
  const pageByRoute = new Map(pages.map((p) => [routeForPage(docsRoot, p), p]));

  // Public assets are served at BASE/<name>, so a link may legitimately point
  // at one even though it is not a page.
  const assets = new Set();
  for (const f of await walk(publicRoot)) {
    assets.add(`${BASE}/${relative(publicRoot, f).split(/[\\/]/).join('/')}`);
  }

  const anchorCache = new Map();
  const anchorsForFile = async (file, includeStarlightTop) => {
    const cacheKey = `${includeStarlightTop ? 'doc' : 'root'}:${file}`;
    if (!anchorCache.has(cacheKey)) {
      let src = '';
      try {
        src = await readFile(file, 'utf8');
      } catch {
        /* unreadable: no anchors */
      }
      anchorCache.set(cacheKey, anchorsOf(src, { includeStarlightTop }));
    }
    return anchorCache.get(cacheKey);
  };

  const errors = [];
  let checked = 0;
  let fragmentsChecked = 0;

  const scan = async (file, isPage) => {
    let source;
    try {
      source = await readFile(file, 'utf8');
    } catch {
      return; // an optional root file that does not exist is not a failure
    }
    const lines = stripCode(source);
    const relFile = relative(repoRoot, file).split(/[\\/]/).join('/');

    for (const { target, line } of extractLinks(lines)) {
      const trimmed = target.trim();

      if (trimmed.startsWith('#')) {
        let frag = trimmed.slice(1);
        if (!frag) continue;
        try {
          frag = decodeURIComponent(frag);
        } catch {
          /* leave as-is */
        }
        checked += 1;
        fragmentsChecked += 1;
        const anchors = await anchorsForFile(file, isPage);
        if (!anchors.has(frag)) {
          errors.push({ file: relFile, line, target: trimmed, reason: 'anchor' });
        }
        continue;
      }

      const parsed = toInternalTarget(trimmed);
      if (parsed === null) continue;
      checked += 1;

      if (isGeneratedRoute(parsed.route) || assets.has(parsed.route)) continue;

      const targetFile = pageByRoute.get(parsed.route);
      if (!targetFile) {
        errors.push({ file: relFile, line, target: trimmed, reason: 'page' });
        continue;
      }

      if (parsed.fragment) {
        fragmentsChecked += 1;
        const anchors = await anchorsForFile(targetFile, true);
        if (!anchors.has(parsed.fragment)) {
          errors.push({ file: relFile, line, target: trimmed, reason: 'anchor' });
        }
      }
    }
  };

  for (const file of pages) await scan(file, true);
  for (const rootFile of ROOT_FILES) await scan(resolve(repoRoot, rootFile), false);

  return {
    docsRoot,
    checked,
    fragmentsChecked,
    pagesCount: pages.length,
    rootFilesCount: ROOT_FILES.length,
    errors,
  };
}

function parseArgs(argv) {
  const out = { repoRoot: defaultRepoRoot, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') out.help = true;
    else if (arg === '--repo-root') out.repoRoot = resolve(argv[++i]);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    process.exit(0);
  }

  const result = await checkLinks(args.repoRoot);
  console.log(`\n  ${c.bold}Internal doc links${c.reset} ${c.dim}${relative(args.repoRoot, result.docsRoot)}${c.reset}\n`);

  if (result.errors.length > 0) {
    console.log(`  ${c.bold}${c.red}Broken internal links:${c.reset}\n`);
    // Group by file so a page with many misses reads as one problem.
    const byFile = new Map();
    for (const e of result.errors) {
      if (!byFile.has(e.file)) byFile.set(e.file, []);
      byFile.get(e.file).push(e);
    }
    for (const [file, list] of byFile) {
      console.log(`  ${c.red}×${c.reset} ${c.bold}${file}${c.reset}`);
      for (const e of list) {
        const detail = e.reason === 'anchor' ? '  (no such heading or id on target page)' : '';
        console.log(`      ${c.dim}line ${e.line}${c.reset}  ${c.cyan}${e.target}${c.reset}${c.dim}${detail}${c.reset}`);
      }
      console.log('');
    }
    console.log(
      `  ${c.dim}A link resolves when a page file exists at that path and, for a #fragment,\n`
      + `  when the target page has a heading with that slug or an element with that id.\n`
      + `  If the target moved (archived briefs are the usual cause) or a heading was\n`
      + `  renamed, update the link; if it never existed, the link is a typo.${c.reset}\n`,
    );
  }

  const pass = result.checked - result.errors.length;
  const passLabel = `${c.green}✓ ${pass} passed${c.reset}`;
  const failLabel = result.errors.length > 0 ? `   ${c.red}× ${result.errors.length} broken${c.reset}` : '';
  console.log(
    `  ${passLabel}${failLabel} ${c.dim}(${result.checked} internal links, `
    + `${result.fragmentsChecked} fragments across `
    + `${result.pagesCount} pages + ${result.rootFilesCount} root files)${c.reset}\n`,
  );

  process.exit(result.errors.length > 0 ? 1 : 0);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === __filename;
if (isMain) {
  await main().catch((err) => {
    console.error(`\n  ${c.red}Fatal:${c.reset} ${err.message}\n`);
    process.exit(1);
  });
}
