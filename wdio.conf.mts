import 'wdio-obsidian-service';
import type { Options } from '@wdio/types';
import { SevereServiceError } from 'webdriverio';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'path';
import { killOrphanedTestProcesses } from './tests/e2e/helpers/process-hygiene';

/**
 * WebdriverIO + wdio-obsidian-service config.
 *
 * Drives real Obsidian against `tests/e2e/seed-vault/` with the Crosswalker
 * plugin loaded. Spec discovery: `tests/e2e/**\/*.spec.ts`.
 *
 * Workflow:
 *   1. `onPrepare` kills orphaned obsidian/chromedriver/esbuild processes left
 *      by a prior crashed run, then builds the plugin distribution with
 *      one retry for the esbuild-service `goroutine`/deadlock flake.
 *   2. wdio-obsidian-service copies the immutable seed into a temporary sandbox,
 *      then installs the complete three-file plugin distribution (`main.js`,
 *      `manifest.json`, and the minified `styles.css`) exactly as released,
 *      from the staged `dist/` directory (`plugins: [PLUGIN_DIR]`), into that copy.
 *   3. Each spec runs against the isolated sandbox; the tracked seed is never
 *      mutated by a test run.
 *
 * Verify locally: `bun run e2e`
 *
 * Docs: https://github.com/jesse-r-s-hines/wdio-obsidian-service
 */

const REPO_ROOT = path.resolve('.');
// The staged install directory the production build writes (scripts/production-assets.mjs RELEASE_DIR).
const PLUGIN_DIR = path.join(REPO_ROOT, 'dist');
const BUNDLE = path.join(PLUGIN_DIR, 'main.js');
const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

// WDIO logs worker `before` errors and continues. Re-throw in Mocha itself
// so a missing check or stale sandbox also stops the suite before its tests.
let bundleFailure: Error | undefined = new Error('Installed plugin bundle was not checked.');
const rootHooks = {
	beforeAll() {
		if (bundleFailure) throw bundleFailure;
	},
};

/**
 * Purpose-built E2E seed: small deterministic state, zero duplicate canonical
 * identities, no accumulated generated outputs, and no Tier 2 sidecar. Copying
 * the development vault caused 42 of 52 triaged failures through unrelated
 * identity collisions, metadata-indexing races, and renderer timeouts.
 */
const E2E_SEED_VAULT = path.resolve('./tests/e2e/seed-vault');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Per worker process (one Obsidian session); see the `beforeSuite` hook below.
let settingsPopoutDisabled = false;

/** Build the plugin, retrying once if the esbuild-service deadlock flake
 *  signature ("goroutine ... deadlock" — a Go-runtime panic from esbuild's
 *  persistent build service) shows up in the output. On retry, first kills
 *  any esbuild-service process left orphaned by the failed attempt. */
async function buildPluginWithRetry(): Promise<void> {
	const { execSync } = await import('child_process');
	const attempt = (): { ok: boolean; output: string } => {
		try {
			const output = execSync('bun run build', { encoding: 'utf8', stdio: ['inherit', 'pipe', 'pipe'], timeout: 5 * 60_000 });
			process.stdout.write(output);
			return { ok: true, output };
		} catch (err: any) {
			const output = `${err.stdout ?? ''}${err.stderr ?? ''}${err.message ?? ''}`;
			process.stdout.write(output);
			return { ok: false, output };
		}
	};

	console.log('Building the staged plugin distribution for the isolated E2E vault…');
	let result = attempt();
	if (!result.ok && /goroutine|deadlock/i.test(result.output)) {
		console.warn('[wdio.onPrepare] detected esbuild-service deadlock signature in build output — killing orphaned esbuild processes and retrying build once');
		const killed = killOrphanedTestProcesses(REPO_ROOT);
		console.warn(`[wdio.onPrepare] killed ${killed.length} orphaned process(es) before retry: ${killed.map((p) => `pid=${p.pid}`).join(', ') || '(none found)'}`);
		await sleep(1000);
		result = attempt();
	}
	if (!result.ok) {
		throw new SevereServiceError('Plugin build failed (after retry, if attempted). See build output above.');
	}
}
export const config: Options.Testrunner = {
  runner: 'local',
  framework: 'mocha',

  specs: ['./tests/e2e/**/*.spec.ts'],

  // first-run.spec.ts and first-run-stack.spec.ts own their own vault fixture
  // and their own config (wdio.first-run.conf.mts, vault tests/e2e/first-run-vault/).
  // Their entire purpose is to observe what someone sees with NOTHING set up,
  // so running them against this seeded vault tests the opposite of what they
  // are for -- and they fail, because the seed already contains frameworks
  // they assert are absent.
  // Run them with: bun run e2e:first-run
  exclude: ['./tests/e2e/first-run.spec.ts', './tests/e2e/first-run-stack.spec.ts'],

  // One Obsidian instance at a time keeps the test vault deterministic
  maxInstances: 1,

  capabilities: [{
    browserName: 'obsidian',
    browserVersion: 'latest',
    'wdio:obsidianOptions': {
      installerVersion: 'earliest', // matches manifest.json minAppVersion
      vault: E2E_SEED_VAULT,
      // obsidian-launcher copies the seed first, then installs the staged
      // production files (the released bytes) into the sandbox's plugin directory.
      plugins: [PLUGIN_DIR],
    },
  }],

  services: ['obsidian'],
  reporters: ['obsidian'],

  // Where wdio-obsidian-service caches downloaded Obsidian builds
  cacheDir: path.resolve('.obsidian-cache'),

  mochaOpts: {
    ui: 'bdd',
    rootHooks,
    timeout: 60000,
  },

  logLevel: 'warn',

  onPrepare: async function () {
    delete process.env.CROSSWALKER_E2E_SHA256;
    try {
      rmSync(BUNDLE, { force: true });
    } catch (error) {
      throw new SevereServiceError(`Could not clear the previous plugin build: ${String(error)}`);
    }
    // (a) process hygiene — kill orphaned obsidian/chromedriver/esbuild
    // processes from a previous crashed/force-killed run before we start.
    const orphans = killOrphanedTestProcesses(REPO_ROOT);
    if (orphans.length > 0) {
      console.warn(`[wdio.onPrepare] killed ${orphans.length} orphaned process(es) from a prior run:`);
      for (const o of orphans) {
        console.warn(`  pid=${o.pid} ppid=${o.ppid} cmd=${o.cmd.slice(0, 160)}`);
      }
    }

    // (b) build the plugin, with one retry on the esbuild deadlock flake.
    // The immutable seed needs no source-vault cleanup.
    try {
      await buildPluginWithRetry();
      process.env.CROSSWALKER_E2E_SHA256 = digest(BUNDLE);
      console.log(`[wdio.onPrepare] Fresh plugin SHA-256: ${process.env.CROSSWALKER_E2E_SHA256}`);
    } catch (error) {
      if (error instanceof SevereServiceError) throw error;
      throw new SevereServiceError(`Could not build and fingerprint the plugin: ${String(error)}`);
    }
  },

  before: function (_caps, _specs, session) {
    // beforeSession has already installed the plugin and set openVault. Do not
    // wait for executeObsidian, which is registered concurrently with this hook.
    try {
      const options = session.requestedCapabilities['wdio:obsidianOptions'] as { openVault?: string };
      const expected = process.env.CROSSWALKER_E2E_SHA256;
      if (!options?.openVault || !expected) throw new Error('Missing sandbox vault or fresh build fingerprint.');
      const actual = digest(path.join(options.openVault, '.obsidian', 'plugins', 'crosswalker', 'main.js'));
      if (actual !== expected) throw new Error(`Plugin bundle mismatch: built ${expected}, installed ${actual}.`);
      console.log(`[wdio.before] Installed plugin SHA-256: ${actual}`);
      bundleFailure = undefined;
    } catch (error) {
      bundleFailure = new SevereServiceError(`Cannot confirm the installed plugin: ${String(error)}`);
      throw bundleFailure;
    }
  },

  // Obsidian 1.13 added "Open settings in a window" and defaults the
  // `settingsPopoutWindow` vault config to true, which moves the settings modal
  // into a second Electron window the WebDriver session cannot see: the driver's
  // window never contains `.modal.mod-settings`, so every screenshot shows a bare
  // vault even though `openTabById()` succeeded against the detached tree. Force
  // the in-window modal once per session, before any spec opens settings. The
  // sandbox vault is a throwaway copy, so this is left set for the whole run.
  //
  // This must be `beforeSuite`, not `before`: WDIO runs every `before` hook
  // concurrently, and wdio-obsidian-service's own `before` is what installs
  // `browser.executeObsidian`, so a config-level `before` sees it undefined
  // (observed 2026-09-14). `beforeSuite` runs once the service has finished
  // preparing the app. It fires per `describe`, so the flag keeps it to one
  // config write per session.
  beforeSuite: async function () {
    if (settingsPopoutDisabled) return;
    settingsPopoutDisabled = true;
    const popout = await browser.executeObsidian(({ app }) => {
      const vault = app.vault as unknown as {
        getConfig?: (key: string) => unknown;
        setConfig?: (key: string, value: unknown) => void;
      };
      const previous = vault.getConfig?.('settingsPopoutWindow') ?? null;
      vault.setConfig?.('settingsPopoutWindow', false);
      // A popout already on screen would be refocused rather than re-homed.
      // @ts-expect-error -- internal setting API
      app.setting?.close?.();
      return previous;
    });
    console.log('[harness:settings-popout] ' + JSON.stringify({ default: popout, now: false }));
  },

  afterTest: async function (_test: any, _context: any, { error }: any) {
    if (error) {
      mkdirSync('./test-results', { recursive: true });
      const ts = Date.now();
      await browser.saveScreenshot(`./test-results/failure-${ts}.png`);
    }
  },
};
