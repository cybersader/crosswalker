/**
 * Crosswalker Settings Data
 *
 * Defines the structure of plugin settings and defaults.
 */

import { SavedConfig } from '../types/config';
import type { DebugLevel } from '../utils/debug';
import type { Enrichment } from '../import/mapping/types';
import type { StackDefinition, StackRunRecord } from '../import/stack/stack-persistence';
import type { RecipeRunRecord } from '../import/recipe-runs';
import type { MappingForm } from '../generation/import-set-block';

/**
 * Every setting on the settings page must be read by the feature it describes;
 * `tests/settings-are-read.test.ts` enforces that. Keys earlier versions stored
 * and this one no longer has stay in `data.json` untouched: `loadSettings`
 * merges the stored object as is, and nothing reads them.
 */
export interface CrosswalkerSettings {
	/** Exact graph color occurrences last emitted, stored alongside existing settings. */
	graphColorOwnership?: import('../graph/graph-colors').GraphColorOwnership;
	/** Readable legacy field only; query text is no longer ownership proof. */
	graphColorManagedQueries?: string[];
	// ==========================================================================
	// General / Output
	// ==========================================================================
	defaultOutputPath: string;

	// ==========================================================================
	// Connections — vault-wide defaults for the six enrichment knobs
	// (spec/recipe.schema.json target.enrichment). A settings section (§
	// Connections) so every import doesn't start over from a preset's
	// hardcoded values or the adaptive parent_note detection alone.
	//
	// Precedence (highest to lowest): a recognized built-in configuration >
	// the user's resumed draft or saved mapping > these vault defaults > the
	// active preset's own defaults > adaptive detection (folder-notes-style
	// plugin presence). Only keys actually SET here participate — an empty
	// `{}` (the default) means "defer entirely to the preset."
	// ==========================================================================
	defaultEnrichment: Enrichment;

	// ==========================================================================
	// Config Matching & Suggestions
	// ==========================================================================
	enableConfigSuggestions: boolean;           // Show "Use saved config?" prompts
	configMatchThreshold: number;               // Minimum score (0-100) to suggest a config
	enablePatternDetection: boolean;            // Count matching value shapes when scoring a saved config
	/**
	 * Skip the recognized-source card straight to the review screen when a
	 * bundled recipe scores a 100% (exact) match (settings § Suggestions).
	 * Review stays mandatory either way — this only removes the extra click
	 * past the trust card, never a jump straight to generate. Below 100 the
	 * card always shows regardless of this setting.
	 */
	autoApplyExactMatch: boolean;

	// ==========================================================================
	// Wizard Behavior
	// ==========================================================================
	// Display only: none of these may change what an import or a refresh writes.
	showColumnStatistics: boolean;              // Show unique counts and types beside each column in Step 2
	showSampleValues: boolean;                  // Show sample cell values beside each column in Step 2
	sampleValueCount: number;                   // How many samples to show (1-10)
	showProgressNotices: boolean;               // Pop up row and column counts when the wizard reads a file
	enableShapeWorkbench: boolean;              // Beta: shape-first mapping workbench in Step 2 (spec 2026-07-05)

	// ==========================================================================
	// Tier 2 sidecar (v0.1.5)
	// ==========================================================================
	enableTier2Projection: boolean;             // Auto-project Tier 1 → Tier 2 on vault load
	tier2SidecarPath: string;                   // Vault-relative path; default '.crosswalker.sqlite'
	evidenceReportFolder: string;               // Folder for generated coverage reports; default 'Reports'
	evidenceJunctionFolder: string;             // Folder for evidence link notes; default 'Evidence/Junctions'

	// ==========================================================================
	// Debug (Phase 3.5 — wide-event NDJSON logger)
	// ==========================================================================
	enableDebugLog: boolean;                    // Master toggle; writes NDJSON events to crosswalker-debug.log
	verboseLogging: boolean;                    // When true, trace-level events are emitted; otherwise only error/warn/info. Kept for back-compat; logLevel is the preferred control.
	debugLogCategoryFilters: Record<string, boolean>;  // Per-category opt-out. Key = category name (e.g. "generation", "wizard"); value=false suppresses. Default empty (all categories emit).
	debugLogLevel: DebugLevel;                  // Back-compat alias kept in sync with logLevel.
	logLevel: DebugLevel;                       // Minimum severity written to the rotating log file ('error' | 'warn' | 'info' | 'trace'); default 'info'.

	// ==========================================================================
	// Audit & Attestation (v0.1.8 — strictly opt-in, Gate 3 D8)
	// ==========================================================================
	/** Opt-in: surface Git commit summary workflow hints for succeeded runs. Off by default. */
	enableGitAuditSummary: boolean;
	/** Opt-in: enable detached Ed25519 package signing workflow. Off by default. */
	enablePackageSigning: boolean;
	/**
	 * Key-source selector for Obsidian and OpenClast. Gate 3 D8: private keys
	 * are per-operation only and NEVER persisted in vault files, settings,
	 * localStorage, or logs.
	 */
	auditSigningKeySource: AuditSigningKeySource;

	// ==========================================================================
	// Draft sessions (Phase 3.6 — wizard auto-save / resume)
	// ==========================================================================
	enableDraftSessions: boolean;               // Auto-save wizard state mid-flow; show resume picker on wizard open
	draftExpiryDays: number;                    // Drafts older than this auto-purge. 0 = never expire.
	maxDrafts: number;                          // Cap on total draft files. Oldest deleted when exceeded. 0 = no cap.

	// ==========================================================================
	// Saved Configurations
	// ==========================================================================
	savedConfigs: SavedConfig[];
	/** Recipe compositions; vault-specific run facts are stored separately. */
	stacks: StackDefinition[];
	stackRuns: StackRunRecord[];
	/** Where each library recipe last ran, one per (recipe, import set). Vault-local; never in the recipe file. */
	recipeRuns: RecipeRunRecord[];
	/** File-write confirmation gate for stack imports; zero confirms every nonempty run. */
	stackConfirmFileThreshold: number;
	/**
	 * Storage form a NEW mapping set is pre-filled with on the stack review and
	 * the crosswalk mapping import. A refresh never reads this: it keeps the
	 * form its set was minted with, because switching forms is a conversion.
	 */
	defaultMappingForm: MappingForm;
	/**
	 * Slice 5. Claim the `.tsv` extension so a mapping table opens in the mapping
	 * review view from the file explorer. Read once at load: Obsidian has no way
	 * to release an extension, so a change applies after a reload. Off lets a
	 * user whose other plugin opens `.tsv` files keep that plugin.
	 */
	openMappingTablesInCrosswalker: boolean;
	/**
	 * Opt-in gate for Obsidian command palette discovery of SSSOM crosswalk
	 * mapping file export (`export-folder-as-crosswalk-mapping-file`). Off by
	 * default; SSSOM import, STRM/CSV export, and CLI `cw export --format sssom`
	 * remain unaffected.
	 */
	enableSssomExport: boolean;
}

export type AuditSigningKeySource = 'disabled' | 'per-operation';

export const DEFAULT_SETTINGS: CrosswalkerSettings = {
	// General / Output
	defaultOutputPath: 'Ontologies',

	// Connections — empty means "defer entirely to the active preset."
	defaultEnrichment: {},

	// Config Matching & Suggestions
	enableConfigSuggestions: true,
	configMatchThreshold: 50,          // Suggest configs scoring 50+
	enablePatternDetection: true,
	autoApplyExactMatch: false,        // Don't auto-apply, let user confirm

	// Wizard Behavior
	showColumnStatistics: true,
	showSampleValues: true,
	sampleValueCount: 3,
	showProgressNotices: true,
	enableShapeWorkbench: false,

	// Tier 2 sidecar (v0.1.5)
	enableTier2Projection: true,
	tier2SidecarPath: '.crosswalker.sqlite',
	evidenceReportFolder: 'Reports',
	evidenceJunctionFolder: 'Evidence/Junctions',

	// Debug (Phase 3.5)
	enableDebugLog: false,
	verboseLogging: false,
	debugLogCategoryFilters: {},
	debugLogLevel: 'info',
	logLevel: 'info',

	// Audit & Attestation (v0.1.8 — strictly opt-in, Gate 3 D8)
	enableGitAuditSummary: false,
	enablePackageSigning: false,
	auditSigningKeySource: 'disabled',

	// Draft sessions (Phase 3.6)
	enableDraftSessions: true,
	draftExpiryDays: 30,
	maxDrafts: 20,

	// Saved configs and stack recipe compositions (run facts kept separately)
	savedConfigs: [],
	stacks: [],
	stackRuns: [],
	recipeRuns: [],
	stackConfirmFileThreshold: 1000,
	defaultMappingForm: 'notes',
	openMappingTablesInCrosswalker: true,
	enableSssomExport: false,
};
