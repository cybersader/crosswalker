import { plural } from './utils/plural';
import { Plugin, Notice, Modal, ButtonComponent, TFile, TFolder, MarkdownView, Platform, apiVersion, type WorkspaceLeaf } from 'obsidian';
import { CrosswalkerSettings, DEFAULT_SETTINGS } from './settings/settings-data';
import { outputRootPath, evidenceJunctionFolder, evidenceReportFolder, tier2SidecarPath } from './settings/folder-settings';
import {
	isImportableExtension,
	formatOntologyStatusLabel,
	checkFirstRun,
} from './ui/entry-points';
import { CrosswalkerSettingTab } from './settings/settings-tab';
import { ImportWizardModal } from './import/import-wizard';
import { RECIPE_REGISTRY } from './import/recipe-registry';
import { SssomImportModal } from './import/sssom-import-modal';
import { importSssom, type SssomImportOptions } from './import/sssom-importer';
import { StackSetupModal } from './import/stack/stack-modal';
import { announceInterruptedConversions, finishInterruptedConversions } from './import/stack/mapping-conversion-ui';
import { countUnindexedMarkdownFiles, settleVaultIndex, waitForVaultIndexed } from './generation/import-set';
import { normalizeStacks, normalizeStackRuns } from './import/stack/stack-persistence';
import { normalizeRecipeRuns } from './import/recipe-runs';
import { carrySettings, emptySettingsCarry, withCarriedSettings, type SettingsCarry } from './settings/settings-carry';
import { MAPPING_FORMS } from './generation/import-set-block';
import { VaultSourceScanModal } from './import/vault-source-scan-modal';
import {
	ExportFolderPickerModal,
	exportFolderAsSssomTsv,
	releaseRecordLine,
	exportFolderAsCsv,
	csvExportNotice,
	exportSiblingPath,
	runFolderTypedTableExport,
} from './export';
import { createExportRecorder, recordExportSource, writeExportFileWithExecutionRecord, type ExportSource } from './export/execution-recording';
import { utf8EncodeBytes } from './audit/contracts';
import {
	AuditEventEmitter,
	createObsidianVaultExecutionAdapter,
	VaultAuditEventSink,
	VaultExecutionStore,
	type ExecutionRecordingOptions,
} from './audit/execution';
import { PackageInspectorModal, RunHistoryModal } from './audit/ui';
import { ConfigBrowserModal } from './config/config-browser-modal';
import { RecipeLibraryModal, obsidianRecipeLibraryFiles } from './import/recipe-library-modal';
import { explainSkippedNotes, NO_MAPPING_FILES_WRITTEN } from './export/mapping-skip-reasons';
import { exportFolderAsOscal } from './export/oscal-mapping-collection';
import { OscalRefusal } from './export/oscal-catalog-binding';
import { VaultImportFilePicker } from './ui/vault-file-picker';
import { buildCrosswalkerPivotViewFactory } from './views/crosswalker-pivot-view';
import {
	registerCrosswalkerBasesView,
	isBasesPluginAvailable,
	type CrosswalkerBasesViewOption,
} from './views/bases-api';
import { writeReferenceBaseFiles } from './views/reference-base-files';
import { CrosswalkerWorkspaceView, VIEW_TYPE_CROSSWALKER_WORKSPACE } from './views/workspace-view';
import { FrameworkCountTracker, type FrameworkCountVaultAccess } from './discovery/installed-frameworks';
import { colorGraphByFramework } from './graph/graph-color-command';
import { GraphConfigModal } from './graph/graph-config-modal';
import { ConnectionsModal } from './graph/connections-modal';
import { MappingReviewView, VIEW_TYPE_MAPPING_REVIEW } from './views/mapping-review-view';
import { MappingTablePickerModal } from './views/mapping-table-picker';
import { DebugLog, type DebugLevel } from './utils/debug';
import { DraftStore } from './import/draft-store';
import { RecipePickerModal } from './views/recipe-picker-modal';
import { applyQueryToNote } from './views/apply-query-to-note';
import { regenerateAll, refreshNotice, migrationNotice } from './views/regenerate-query-views';
import { readQueryFrontmatter } from './views/query-frontmatter-io';
import { validateRecipe as validateRecipeFn, validateTier1Frontmatter } from './validation/validator';
import { render } from './render';
import { legacyConfigToRecipe } from './generation/legacy-recipe-shim';
import { mergeFrontmatter, computeManagedKeys } from './generation/frontmatter-merge';
import { buildProvenance } from './generation/provenance';
import { generateNotes, generateFromRecipe } from './generation/generation-engine';
import { openSidecar, clearSidecar, shutdownSidecarHost, lastSidecarInfo, searchIndexStatusLine, type SidecarHandle, type SidecarRecoveryEvent } from './tier2/sidecar';
import { copyTextWithFallback } from './utils/clipboard';
import { buildEvidenceViewFactory } from './views/control-evidence-view';
import { runEvidenceReportCommand } from './views/evidence-report-command';
import { runHousekeepingRebaselineCommand } from './views/rebaseline-housekeeping';
import { EvidenceLinkModal, isEvidenceLinkFrontmatter } from './views/evidence-link-modal';
import { projectFromTier1, type ProjectionResult } from './tier2/projector';
import { projectionErrorDiagnostics, projectionErrorNotice, waitForTier2StartupReadiness } from './tier2/startup-readiness';
import {
	getConceptsByOntology,
	crosswalkBetween,
	closureFromConcept,
	precomputeClosureForOntologyPair,
	type ConceptRow,
	type MappingRow,
	type ClosureEntry,
} from './tier2/queries';

/** True inside Obsidian's Electron desktop app (not a browser-hosted build). */
function runningInElectron(): boolean {
	const versions = (globalThis as { process?: { versions?: Record<string, unknown> } }).process?.versions;
	if (versions && typeof versions.electron === 'string') return true;
	return typeof navigator !== 'undefined' && /\bElectron\//.test(navigator.userAgent ?? '');
}

/** A result that says what the file leaves out needs space between its lines, and time to read. */
function showExportResult(text: string, duration?: number): void {
	const long = text.split('\n').length > 2 || text.length > 300;
	new Notice(long ? text.replace(/\n/g, '\n\n') : text, long ? 20000 : duration);
}

/** Short platform label for the diagnostics bundle (no device-identifying detail). */
export function diagnosticsPlatformLabel(): string {
	if (Platform.isMobileApp) {
		if (Platform.isIosApp) return 'mobile-ios';
		if (Platform.isAndroidApp) return 'mobile-android';
		return 'mobile';
	}
	// W9 (2026-10-03). Neither the mobile app nor Electron: a browser-hosted
	// Obsidian. Reporting "desktop" there sent bug reports down the wrong path.
	if (!runningInElectron()) return 'browser';
	if (Platform.isMacOS) return 'desktop-mac';
	if (Platform.isWin) return 'desktop-win';
	if (Platform.isLinux) return 'desktop-linux';
	return 'desktop';
}

/**
 * Notice for a background index update that failed. Plain cause and action;
 * the raw error stays in the troubleshooting log.
 */
function tier2RecoveryFailureNotice(willRetry: boolean): string {
	return willRetry
		? 'Crosswalker could not finish updating its fast query index. Your notes remain available. It will try again in a few minutes. If this keeps happening, reload Obsidian.'
		: 'Crosswalker could not finish updating its fast query index after several tries. Your notes remain available. Reload Obsidian. '
			+ 'If it fails again, run "Developer tools: copy troubleshooting details to clipboard" and include the result in a bug report.';
}

/** One armed recovery: its `resolved` subscription and its two timers. */
interface Tier2RecoveryTrigger {
	ref: unknown;
	quiet: ReturnType<typeof setTimeout> | null;
	poll: ReturnType<typeof setTimeout> | null;
}

/**
 * How many times automatic startup projection waits for indexing and reruns
 * before it stops. Each wait has no deadline of its own; this only bounds
 * reruns when notes keep arriving while a pass runs.
 */
const MAX_STARTUP_PROJECTION_DEFERRALS = 5;
/** Quiet time after the last `resolved` event before a recovery pass runs. */
const TIER2_RECOVERY_QUIET_MS = 3_000;
/**
 * Fallback recovery check interval. Runs on its own schedule, never reset by
 * `resolved` events, so a steady stream of events cannot starve recovery.
 */
const TIER2_RECOVERY_POLL_MS = 60_000;
/** Consecutive failed recovery passes after which recovery stops. */
const MAX_TIER2_RECOVERY_FAILURES = 3;
/** Delay before re-arming after the first failed recovery pass; doubles after each. */
const TIER2_RECOVERY_RETRY_BASE_MS = 30_000;

/**
 * Crosswalker - Import structured ontologies into Obsidian
 *
 * Core capabilities:
 * 1. Import structured data (ontologies, taxonomies, frameworks) from CSV/XLSX/JSON
 * 2. Generate hierarchical folder structures with markdown notes
 * 3. Map columns to frontmatter properties with configurable transformations
 * 4. Create WikiLinks for crosswalks between nodes
 * 5. Enable typed links with metadata (Phase 2)
 */
export default class CrosswalkerPlugin extends Plugin {
	// Assigned in onload(), before anything reads them.
	settings!: CrosswalkerSettings;
	/**
	 * List entries this build cannot read, and the stored form of those it can,
	 * held out of `settings` so runtime never sees them and every save writes
	 * them back (settings-carry.ts).
	 */
	private settingsCarry: SettingsCarry = emptySettingsCarry();
	debug!: DebugLog;
	draftStore!: DraftStore;
	/**
	 * Bundled import presets, exposed so the E2E harness can cross-check the
	 * preset guide's rendered count against the registry it was built from.
	 */
	public readonly recipeRegistry = RECIPE_REGISTRY;

	/**
	 * Status bar "installed ontologies" indicator (discoverability entry
	 * point 3). Held so the count can be refreshed on layout-ready and on
	 * vault structure changes without re-adding the element.
	 */
	private ontologyStatusBarEl: HTMLElement | null = null;
	/** Coalesce bulk create/rename/delete events into one identity scan. */
	private ontologyStatusRefreshTimer: number | null = null;
	/** Prevent a slower stale scan from repainting after a newer one. */
	private ontologyStatusRefreshToken = 0;
	/** Incremental status-bar framework counter (avoids whole-vault scan on every autosave). */
	private readonly ontologyStatusTracker = new FrameworkCountTracker();

	// Validator + render + generation-module handles attached to the plugin
	// instance so E2E tests + future command implementations can call them
	// via the plugin reference. Underlying implementations are pure module
	// exports.
	//
	// validateRecipe wraps the module export. The `recipeSchemaStyle` setting
	// was removed (settings-redesign report, 2026-07-11) — both discriminator
	// styles validated identically, so style 'A' is now hardcoded.
	validateRecipe = (recipe: unknown) => validateRecipeFn(recipe, 'A');
	validateTier1Frontmatter = validateTier1Frontmatter;
	render = render;
	legacyConfigToRecipe = legacyConfigToRecipe;
	mergeFrontmatter = mergeFrontmatter;
	computeManagedKeys = computeManagedKeys;
	buildProvenance = buildProvenance;

	/**
	 * runImport — exposed for E2E tests to invoke a full generation pass
	 * against a known parsedData + config. Wraps the public `generateNotes`
	 * export with the plugin's app + debug instances.
	 */
	runImport = async (parsedData: any, config: any, options: any) => {
		return generateNotes(this.app, parsedData, config, {
			...options,
			tier2: { runProjection: this.runProjection, precomputeClosure: this.precomputeClosure },
		}, this.debug);
	};

	/**
	 * runImportFromRecipe — v0.1.4 native Ch 22 recipe entry. Bypasses the
	 * v0.1.0 column-role legacy logic and runs render() against the recipe
	 * directly. Used by junction-note + crosswalk-edge recipes (and any
	 * concept recipe authored natively without the wizard).
	 */
	runImportFromRecipe = async (parsedData: any, recipe: any, options: any) => {
		return generateFromRecipe(this.app, parsedData, recipe, {
			...options,
			tier2: { runProjection: this.runProjection, precomputeClosure: this.precomputeClosure },
		}, this.debug);
	};

	/** E2E handle for the actual SSSOM importer, without duplicating its TSV parser or recipe in tests. */
	runSssomImportForE2E = async (tsv: string, options: SssomImportOptions) =>
		importSssom(this.app, tsv, this.runProjection, this.precomputeClosure, options, this.debug);

	/**
	 * Build the default bound-vault `ExecutionRecordingOptions` persisting
	 * create-once terminal receipts under `_crosswalker/executions/<id>.json`
	 * plus durable non-stripped NDJSON audit events.
	 */
	createVaultExecutionRecording(traceId?: string): ExecutionRecordingOptions {
		const store = new VaultExecutionStore(createObsidianVaultExecutionAdapter(this.app.vault));
		const auditEvents = new AuditEventEmitter({
			sink: new VaultAuditEventSink(this.app.vault.adapter),
			...(traceId ? { defaultTraceId: traceId } : {}),
		});
		return {
			store,
			auditEvents,
			producer: {
				kind: 'plugin-engine',
				name: 'crosswalker-plugin',
				version: this.manifest?.version ?? '0.1.6',
			},
			...(traceId ? { traceId } : {}),
			receiptDestination: 'vault-executions',
		};
	}

	/**
	 * Persist a terminal `failed` (`outputs: not_reached`) Execution Record
	 * when an export command rejects or throws before writing an output file.
	 */
	async recordFailedVaultExport(
		destinationPath: string,
		code: string,
		error: unknown,
		source?: ExportSource,
	): Promise<void> {
		const message = error instanceof Error ? error.message : String(error);
		try {
			const recording = this.createVaultExecutionRecording(this.debug.currentTraceId());
			const recorder = createExportRecorder(recording, destinationPath, 'active-vault', code !== 'export.oscal.failed');
			if (source) recordExportSource(recorder, source);
			recorder.addError({ code, message, stage: 'export' });
			recorder.markOutputsNotReached(message);
			await recorder.finalize('failed');
		} catch (recErr) {
			this.debug.warn('export', 'failed-export-receipt-error', 'Could not persist failed export receipt', {
				error: recErr instanceof Error ? recErr.message : String(recErr),
			});
		}
	}

	/**
	 * Tier 2 sidecar handle. Lazily opened on first access (or via
	 * runProjection() E2E entry point). Reset to null when clearSidecar
	 * runs — next openTier2() call recreates from canonical Tier 1.
	 */
	tier2Handle: SidecarHandle | null = null;

	/**
	 * The open in progress, shared by every caller that arrives before it
	 * finishes. Opening now crosses to the search index Worker and back, so two
	 * callers at startup (the automatic projection and a command) can both find
	 * no handle yet. Without this they would both open; the Worker holds one
	 * database at a time, so the second would fall back to memory and could be
	 * the handle that stayed cached.
	 */
	private tier2Opening: Promise<SidecarHandle> | null = null;
	/**
	 * True after `openSidecar` (or recovery) created or rebuilt an empty schema
	 * and no full projection has finished filling it yet.
	 */
	private tier2SchemaNeedsProjection = false;

	/**
	 * Lazy open the Tier 2 sidecar. Returns the cached handle if already
	 * open. When the schema was just created or rebuilt, fills it once before
	 * returning so query callers never read an empty index — unless the caller
	 * is `runProjection` (`reprojectOnRebuild: false`), which is about to run
	 * that exact full pass immediately.
	 */
	openTier2 = async (options?: { reprojectOnRebuild?: boolean }): Promise<SidecarHandle> => {
		const reprojectOnRebuild = options?.reprojectOnRebuild !== false;
		if (this.tier2Handle) {
			if (reprojectOnRebuild && this.tier2SchemaNeedsProjection) {
				await this.ensureSchemaRebuiltProjected(this.tier2Handle);
			}
			return this.tier2Handle;
		}
		if (this.tier2Opening) {
			const handle = await this.tier2Opening;
			if (reprojectOnRebuild && this.tier2SchemaNeedsProjection) {
				await this.ensureSchemaRebuiltProjected(handle);
			}
			return handle;
		}
		const opening = (async (): Promise<SidecarHandle> => {
			const opened = await openSidecar(this, this.app, {
				// S10 (2026-09-04). Through the accessor, so the path this opens the
				// query index at is normalized by the SAME function every other
				// path-shaped setting is, and cannot disagree with the path the clear
				// command below hands to the pool.
				sidecarPath: tier2SidecarPath(this.settings),
				onRecovered: (event) => this.handleTier2Recovered(event),
			});
			if (opened.schemaRebuilt) this.tier2SchemaNeedsProjection = true;
			// Cache BEFORE any projection below, so the reprojection path cannot
			// re-enter this function and open a second handle.
			this.tier2Handle = opened;
			return opened;
		})();
		this.tier2Opening = opening;
		let handle: SidecarHandle;
		try {
			handle = await opening;
		} finally {
			if (this.tier2Opening === opening) this.tier2Opening = null;
		}

		if (reprojectOnRebuild && this.tier2SchemaNeedsProjection) {
			await this.ensureSchemaRebuiltProjected(handle);
		}

		return handle;
	};

	/**
	 * Fill a freshly created or version-rebuilt sidecar before returning it to
	 * a caller outside `runProjection`. Shares any full projection already in
	 * flight (and publishes its own in `tier2InFlightProjection`) so concurrent
	 * callers and startup projection never rebuild the index twice.
	 */
	private async ensureSchemaRebuiltProjected(handle: SidecarHandle): Promise<void> {
		while (this.tier2SchemaNeedsProjection) {
			if (this.tier2InFlightProjection) {
				await this.tier2InFlightProjection;
				continue;
			}
			if (this.tier2TeardownInProgress || this.tier2Unloaded) return;
			const run = (async (): Promise<ProjectionResult> => {
				// A schema rebuild empties every derived table. Without an immediate
				// reprojection the sidecar answers queries with zero rows, which is
				// indistinguishable from a vault that genuinely contains nothing --
				// a silent wrong answer, the same failure class as the closure-cache
				// depth bug fixed on 2026-08-20.
				//
				// This runs even when `enableTier2Projection` is off. That setting
				// governs routine auto-projection on vault load, not whether the
				// index may be left knowingly empty while still answering queries.
				this.debug?.info(
					'tier2',
					'schema-rebuild-reprojection',
					'Tier 2 schema was rebuilt; reprojecting so queries are not served from an empty index',
				);
				const result = await projectFromTier1(this.app, handle.db, {
					debug: this.debug,
					projectionMode: 'full',
					shouldAbort: () => this.tier2TeardownInProgress,
				});
				if (!result.aborted) {
					this.tier2SchemaNeedsProjection = false;
					this.tier2RecoveryFailures = 0;
					if ((result.notIndexed ?? 0) === 0) this.disarmTier2ProjectionRecovery();
				}
				return result;
			})();
			this.tier2InFlightMode = 'full';
			this.tier2InFlightProjection = run;
			try {
				const result = await run;
				if (result.aborted) return;
			} finally {
				if (this.tier2InFlightProjection === run) this.tier2InFlightProjection = null;
			}
		}
	}

	private handleTier2Recovered(event: SidecarRecoveryEvent): void {
		this.debug?.warn(
			'tier2',
			event.outcome === 'reopened' ? 'worker-recovered' : 'worker-fallback-memory',
			event.outcome === 'reopened'
				? 'Tier 2 search index worker reopened after mid-session crash'
				: 'Tier 2 search index worker exceeded crash recovery cap; fell back to in-memory sidecar',
			{
				attempts: event.attempts,
				persistent: event.info.persistent,
				schemaRebuilt: event.schemaRebuilt,
				reason: event.reason instanceof Error ? event.reason.message : String(event.reason),
			},
		);
		if (event.schemaRebuilt && !this.tier2TeardownInProgress && !this.tier2Unloaded) {
			this.tier2SchemaNeedsProjection = true;
			void this.runProjection().catch((err) => {
				this.debug?.error('tier2', 'worker-recovery-reprojection-failed', 'Tier 2 reprojection after worker recovery failed', {
					error: err instanceof Error ? err.message : String(err),
				});
			});
		}
	}

	/**
	 * Run a Tier 1 → Tier 2 projection pass over the vault. Walks every
	 * `.md` file, dispatches by `kind`, populates `concepts` /
	 * `mappings` / `junction_notes` tables. Idempotent — re-running on
	 * an unchanged vault produces the same Tier 2 state. Per
	 * [system architecture Layer 3](https://cybersader.github.io/crosswalker/concepts/system-architecture/#layer-3--projection-t1--t2).
	 */
	/**
	 * The projection currently running, if any, so a reset can wait for it to
	 * let go of the database instead of deleting the file out from under it.
	 */
	private tier2InFlightProjection: Promise<ProjectionResult> | null = null;
	private tier2InFlightMode: 'full' | 'coverage' = 'full';
	/**
	 * Set while the sidecar is being torn down. Read by the projector at each
	 * yield point, and checked before a new projection starts.
	 */
	private tier2TeardownInProgress = false;
	/** Permanently set when this plugin instance begins unloading. */
	private tier2Unloaded = false;
	/**
	 * Aborted when this plugin instance unloads. Long-lived waits that a window
	 * or command started (Connections waiting for indexing) listen to it, so
	 * nothing keeps running for an unloaded plugin.
	 */
	readonly lifetimeController = new AbortController();
	get lifetimeSignal(): AbortSignal { return this.lifetimeController.signal; }
	/**
	 * The single armed recovery for an incomplete startup pass, if any. See
	 * `armTier2ProjectionRecovery`.
	 */
	private tier2Recovery: Tier2RecoveryTrigger | null = null;
	/** Pending re-arm after a failed recovery pass. Cleared by disarm. */
	private tier2RecoveryRetryTimer: ReturnType<typeof setTimeout> | null = null;
	/** Consecutive failed recovery passes; reset by any pass that finishes. */
	private tier2RecoveryFailures = 0;
	/** Test seams for the recovery trigger timing. */
	private tier2RecoveryQuietMs = TIER2_RECOVERY_QUIET_MS;
	private tier2RecoveryPollMs = TIER2_RECOVERY_POLL_MS;
	private tier2RecoveryRetryBaseMs = TIER2_RECOVERY_RETRY_BASE_MS;

	private readonly evidenceRefresh = new EventTarget();
	get evidenceViewDeps() {
		return { app: this.app, openTier2: this.openTier2, refreshForReport: () => this.runProjection('coverage') };
	}

	runProjection = async (mode: 'full' | 'coverage' = 'full', options: { fresh?: boolean } = {}): Promise<ProjectionResult> => {
		if (this.tier2TeardownInProgress || this.tier2Unloaded) {
			// A reset is deleting the database right now. Starting here would do
			// up to a full yield-interval of work against a file that is about to
			// disappear, so decline before opening anything.
			return {
				success: true,
				aborted: true,
				counts: { concepts: 0, mappings: 0, junction_notes: 0, ontologies: 0, mapping_tables: 0, skipped: 0, errors: 0 },
				errors: [],
				durationMs: 0,
			};
		}
		// One full pass owns the projection marks at a time. A second pass would
		// initialize and prune through the first pass's marks, so overlapping callers
		// share the already-running result instead of opening another pass.
		if (this.tier2InFlightProjection) {
			if (!options.fresh && this.tier2InFlightMode === mode) return this.tier2InFlightProjection;
			// A snapshot must not inherit a pass that began before the request.
			// Any pass started after this one settles is new enough to share.
			// A report can disclose damaged links. Ordinary index callers cannot,
			// so serialize unlike passes rather than sharing their results.
			try { await this.tier2InFlightProjection; }
			catch (error) { if (!options.fresh) throw error; }
			return this.runProjection(mode);
		}
		const run = (async (): Promise<ProjectionResult> => {
			// This pass IS the full projection for a freshly rebuilt schema, so
			// tell `openTier2` not to run a separate rebuild projection first.
			const handle = await this.openTier2({ reprojectOnRebuild: false });
			const result = await projectFromTier1(this.app, handle.db, {
				debug: this.debug,
				projectionMode: mode,
				shouldAbort: () => this.tier2TeardownInProgress,
			});
			if (!result.aborted) {
				this.tier2SchemaNeedsProjection = false;
			}
			return result;
		})();
		// Published so the reset can await it. Cleared only if still ours, so a
		// slower run cannot wipe a newer one out of the slot.
		this.tier2InFlightMode = mode;
		this.tier2InFlightProjection = run;
		try {
			const result = await run;
			// Recovery bookkeeping lives here so any caller's completed pass counts,
			// not only the recovery trigger's. A finished pass ends the failure
			// streak; a complete one makes armed recovery and a pending retry moot.
			if (!result.aborted) {
				this.tier2RecoveryFailures = 0;
				if ((result.notIndexed ?? 0) === 0) this.disarmTier2ProjectionRecovery();
			}
			return result;
		} finally {
			if (this.tier2InFlightProjection === run) this.tier2InFlightProjection = null;
		}
	};

	/**
	 * v0.1.5 Phase 3 query API — typed SQL helpers for the v0.1.6 Bases
	 * query layer + v0.1.7 exporters. Per
	 * [system architecture Layer 4](https://cybersader.github.io/crosswalker/concepts/system-architecture/#layer-4--query-t1--t2--user).
	 */
	queryConcepts = async (ontologyId: string): Promise<ConceptRow[]> => {
		const handle = await this.openTier2();
		return getConceptsByOntology(handle.db, ontologyId);
	};

	queryCrosswalk = async (
		subjectOntology: string,
		objectOntology: string,
		predicateId?: string,
	): Promise<MappingRow[]> => {
		const handle = await this.openTier2();
		return crosswalkBetween(handle.db, subjectOntology, objectOntology, predicateId);
	};

	queryClosure = async (
		startCurie: string,
		predicateId?: string,
		maxDepth?: number,
	): Promise<ClosureEntry[]> => {
		const handle = await this.openTier2();
		return closureFromConcept(handle.db, startCurie, predicateId, maxDepth);
	};

	/**
	 * v0.1.6 Phase 2 (per Ch 35): eagerly precompute closure for an
	 * imported ontology pair after SSSOM import. Idempotent. Returns the
	 * count of cached (subject, target) pairs after precompute.
	 */
	precomputeClosure = async (
		sourceOntology: string,
		targetOntology: string,
		predicateId?: string,
	): Promise<number> => {
		const handle = await this.openTier2();
		return precomputeClosureForOntologyPair(handle.db, sourceOntology, targetOntology, predicateId);
	};

	async onload() {
		await this.loadSettings();

		// Initialize debug logging (Phase 3.5 — wide-event NDJSON logger)
		this.debug = new DebugLog(
			this.app,
			this.settings.enableDebugLog,
			this.settings.verboseLogging,
			this.settings.debugLogCategoryFilters,
			this.settings.logLevel ?? this.settings.debugLogLevel,
		);

		// Initialize draft store (Phase 3.6 — wizard auto-save / resume).
		// Constructed unconditionally so commands always have a handle; gated
		// by enableDraftSessions at the wizard hook sites.
		this.draftStore = new DraftStore(this.app, this.debug, {
			draftExpiryDays: this.settings.draftExpiryDays,
			maxDrafts: this.settings.maxDrafts,
		});

		// Spec validators compile on first use (src/validation/validator.ts), not here,
		// so loading the plugin does not pay for schemas no command has needed yet.

		// Register the main import command
		this.addCommand({
			id: 'import-structured-data',
			name: 'Start here: import structured data',
			callback: () => {
				new ImportWizardModal(this.app, this).open();
			}
		});

		this.addCommand({
			id: 'set-up-framework-stack',
			name: 'Set up a framework stack',
			callback: () => new StackSetupModal(this.app, this).open(),
		});

		// Slice 4 of the mapping table form: finish every mapping set conversion
		// an interruption (Obsidian closed mid-job) left behind.
		this.addCommand({
			id: 'finish-mapping-conversions',
			name: 'Finish interrupted mapping conversions',
			callback: () => { void finishInterruptedConversions(this.app, this); },
		});

		// Graph view: each framework as its own colored tree, mapping and
		// evidence notes in their own colors. Merges into the user's graph
		// settings; never replaces them.
		this.addCommand({
			id: 'color-graph-by-framework',
			name: 'Color the graph by framework',
			callback: () => { void colorGraphByFramework(this.app, this); },
		});
		this.addCommand({
			id: 'explore-framework-connections',
			name: 'Explore framework connections',
			callback: () => { new ConnectionsModal(this.app, this).open(); },
		});
		this.addCommand({
			id: 'unmapped-framework-entries',
			name: 'Unmapped framework entries',
			callback: async () => {
				const { UnmappedFrameworkModal } = await import('./views/unmapped-framework-modal');
				new UnmappedFrameworkModal(this.app).open();
			},
		});
		this.addCommand({
			id: 'configure-framework-graph',
			name: 'Configure framework graph',
			callback: () => { new GraphConfigModal(this.app, this).open(); },
		});

		this.addCommand({
			id: 'find-vault-sources',
			name: 'Start here: find framework sources in this vault',
			callback: () => {
				new VaultSourceScanModal(this.app, this).open();
			},
		});

		// v0.1.6 Phase 2: SSSOM TSV import (per Ch 35)
		this.addCommand({
			id: 'import-sssom',
			name: 'Import and export: import crosswalk mapping file',
			callback: () => {
				new SssomImportModal(this.app, this).open();
			},
		});

		// v0.1.7 Track 3 slice 2: typed mapping table import. Same modal, same
		// destination, form and refresh choices; the table is converted by the
		// adapter in strm-importer.ts, and a release file beside it is read.
		this.addCommand({
			id: 'import-typed-mapping-table',
			name: 'Import and export: import a typed mapping table',
			callback: () => {
				new SssomImportModal(this.app, this, 'typed-table').open();
			},
		});

		// v0.1.6 Phase 4.6: recipe picker — create a new query (Layout B+).
		// Canonical state lives at _crosswalker/queries/<slug>/{index.md,view.base};
		// the host note (current editor) receives only an `![[<slug>/view.base]]`
		// embed at cursor. To edit an existing query, open its index.md directly
		// and re-run "Maintenance: refresh saved query views" or use "Maintenance:
		// update saved queries to the current layout" if you have legacy Phase 4.5 frontmatter on host notes.
		this.addCommand({
			id: 'insert-query-into-note',
			name: 'Explore data: create a query in the current note',
			editorCallback: (editor, ctx) => {
				const file = ctx.file;
				if (!file) {
					new Notice('Open a Markdown note before running this command.', 5000);
					return;
				}
				const traceId = this.debug.newTraceId();
				void this.debug.withTrace(traceId, async () => {
					// Phase 4.6: check for legacy v1 host-note frontmatter — prompt migration first
					const cache = this.app.metadataCache.getFileCache(file);
					if (cache?.frontmatter?.crosswalker_query) {
						const sv = (cache.frontmatter.crosswalker_query as { schema_version?: number }).schema_version;
						if (sv === 1) {
							new Notice(
								'This note has legacy (Phase 4.5) Crosswalker frontmatter. ' +
								'Run "Maintenance: update saved queries to the current layout" first to move it into _crosswalker/queries/.',
								8000,
							);
							this.debug.info('view', 'picker-blocked-on-legacy', 'Picker blocked — legacy v1 frontmatter on host note', { host: file.path });
							return;
						}
					}
					this.debug.info('view', 'picker-open', 'Recipe picker opened (Layout B+ CREATE flow)');
					new RecipePickerModal(this.app, this, (result) => {
						void (async () => {
							if (result.action === 'cancel') {
								this.debug.info('view', 'picker-cancelled', 'Recipe picker cancelled');
								return;
							}
							const applyResult = await applyQueryToNote({
								app: this.app,
								file,
								editor,
								source: result.source,
								recipeId: result.recipeId,
								recipeName: result.recipeName,
								shape: result.shape,
								params: result.params,
								collisionMode: 'auto-suffix', // TODO Phase 4.7: refuse-and-prompt modal for picker entry point
								debug: this.debug,
							});
							if (applyResult.ok) {
								new Notice(applyResult.warning ?? `Created query: ${applyResult.slug}`, applyResult.warning ? 10000 : 4000);
							} else {
								new Notice(applyResult.error, 10000);
							}
						})();
					}, null).open();
				});
			},
		});

		// v0.1.6 Phase 4.6: one-shot migration of legacy Phase 4.5 host-note
		// frontmatter to Layout B+ per-query folders. Idempotent.
		this.addCommand({
			id: 'migrate-query-layout',
			name: 'Maintenance: update saved queries to the current layout',
			callback: async () => {
				const traceId = this.debug.newTraceId();
				await this.debug.withTrace(traceId, async () => {
					const { migrateQueriesToFolderLayout } = await import('./views/migrate-query-layout');
					const { loadAllRecipes } = await import('./views/recipe-loader');
					// `recipeSchemaStyle` setting removed (settings-redesign report, 2026-07-11); style 'A' hardcoded.
					const loadResult = await loadAllRecipes(this.app, 'A', this.debug);
					const result = await migrateQueriesToFolderLayout({
						app: this.app,
						debug: this.debug,
						recipes: loadResult.recipes,
					});
					new Notice(migrationNotice(result), 8000);
				});
			},
		});

		// v0.1.6 Phase 4.7: Embed an existing query at the cursor — lightweight
		// picker over `_crosswalker/queries/<slug>/`. Per the 3-command split,
		// embedding is CHEAP (just inserts `![[<slug>/view.base]]`); no scan.
		this.addCommand({
			id: 'embed-existing-query',
			name: 'Explore data: embed a saved query in the current note',
			editorCallback: async (editor, ctx) => {
				const file = ctx.file;
				if (!file) {
					new Notice('Open a Markdown note before running this command.', 5000);
					return;
				}
				const traceId = this.debug.newTraceId();
				await this.debug.withTrace(traceId, async () => {
					const { EmbedExistingQueryModal } = await import('./views/embed-existing-query-modal');
					const { insertEmbedAtCursor, embedFailureMessage } = await import('./views/insert-base-block');
					new EmbedExistingQueryModal(this.app, (result) => {
						if (result.action === 'cancel') {
							this.debug.info('view', 'embed-picker-cancelled', 'Embed picker cancelled');
							return;
						}
						const insertResult = insertEmbedAtCursor(editor, result.viewFile);
						if (insertResult.ok) {
							this.debug.info('view', 'embed-inserted', `Embed inserted at cursor`, { slug: result.slug, host: file.path, position: insertResult.reason });
							new Notice(`Embedded "${result.slug}" at cursor.`, 4000);
						} else {
							this.debug.warn('view', 'embed-insert-failed', `Could not insert embed`, { reason: insertResult.reason });
							new Notice(embedFailureMessage(result.slug, insertResult.reason), 6000);
						}
					}).open();
				});
			},
		});

		// v0.1.6 Phase 4.7: Browse all queries — discovery surface with
		// per-row actions (Open canonical / Embed here / Delete folder).
		this.addCommand({
			id: 'browse-queries',
			name: 'Explore data: browse saved queries',
			callback: async () => {
				const traceId = this.debug.newTraceId();
				await this.debug.withTrace(traceId, async () => {
					const { BrowseQueriesModal } = await import('./views/browse-queries-modal');
					const { insertEmbedAtCursor, embedFailureMessage } = await import('./views/insert-base-block');
					const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
					const editor = activeView?.editor ?? null;
					const activeFile = activeView?.file ?? null;
					new BrowseQueriesModal(this.app, {
						editor,
						activeFile,
						insertEmbed: async (slug, viewFile) => {
							if (!editor) return;
							const r = insertEmbedAtCursor(editor, viewFile);
							if (r.ok) {
								this.debug.info('view', 'embed-inserted', `Embed inserted at cursor (from Browse)`, { slug, host: activeFile?.path, position: r.reason });
								new Notice(`Embedded "${slug}" at cursor.`, 4000);
							} else {
								this.debug.warn('view', 'embed-insert-failed', `Could not embed from Browse`, { reason: r.reason });
								new Notice(embedFailureMessage(slug, r.reason), 6000);
							}
						},
					}).open();
				});
			},
		});

		// Like the other developer commands, this is available in production.
		this.addCommand({
			id: 'import-bundled-fixture',
			name: 'Developer tools: import bundled test data',
			callback: async () => {
				const traceId = this.debug.newTraceId();
				await this.debug.withTrace(traceId, async () => {
					const { BUNDLED_FIXTURES } = await import('./views/bundled-fixtures');
					const { importSssom, SSSOM_CURIE_PREFIX } = await import('./import/sssom-importer');
					// AM-18. The one implementation of "which new set", imported here
					// rather than re-decided, so this command cannot be the fourth copy.
					const { newSetSchemeFor } = await import('./generation/import-set');
					const { candidateCrosswalkCuries } = await import('./generation/generation-engine');
					const { parseSssomTsv } = await import('./import/sssom-parser');

					// Pick a fixture via a small AskUserQuestion-style modal
					const picked = await new Promise<string | null>((resolve) => {
						const modal = new Modal(this.app);
						modal.contentEl.createEl('h2', { text: 'Import bundled test data' });
						modal.contentEl.createEl('p', {
							text: 'Test a pivot table with invented frameworks. Each import creates a new set under _crosswalker/mappings/.',
							cls: 'crosswalker-modal-subtitle',
						});
						for (const fx of BUNDLED_FIXTURES) {
							const row = modal.contentEl.createDiv({ cls: 'crosswalker-fixture-row' });
							row.createEl('div', { text: fx.displayName, cls: 'crosswalker-fixture-title' });
							row.createEl('div', {
								text: fx.mappingForm === 'table'
									? `1 mapping table with ${plural(fx.rowCount, 'row')}`
									: plural(fx.rowCount, 'mapping note'),
								cls: 'crosswalker-fixture-meta',
							});
							new ButtonComponent(row).setButtonText('Import').setCta().onClick(() => {
								modal.close();
								resolve(fx.id);
							});
						}
						const footer = modal.contentEl.createDiv({ cls: 'crosswalker-modal-footer' });
						new ButtonComponent(footer).setButtonText('Cancel').onClick(() => {
							modal.close();
							resolve(null);
						});
						modal.open();
					});

					if (!picked) return;
					const fx = BUNDLED_FIXTURES.find((f) => f.id === picked)!;

					// AM-24 (2026-08-31). The qualification rule now refuses to answer
					// from a half-read vault, and a refusal must reach the person who
					// asked. Resolved BEFORE the "Importing..." notice, and caught here:
					// left inline in the options object below, the throw would escape the
					// command callback as an unhandled rejection, and the only symptom
					// would be a command that did nothing at all.
					let importSet: 'new' | 'new-set-qualified';
					try {
						// AM-18 (2026-08-31). WHICH new set is a question this route used
						// to skip: the bare literal `new` always mints endpoint-v1, so
						// loading a fixture into a vault that already held that ontology
						// pair produced a set whose curie space was already occupied, and
						// AM-12 then correctly refused every single row ("0 junction
						// notes, N errors"). Not damage, but exactly the routine collision
						// AM-13 exists to eliminate. One shared rule answers it here as
						// everywhere else.
						importSet = await newSetSchemeFor(this.app, SSSOM_CURIE_PREFIX, candidateCrosswalkCuries(parseSssomTsv(fx.tsv).rows));
					} catch (err) {
						new Notice(err instanceof Error ? err.message : String(err), 10000);
						return;
					}

					new Notice(`Importing ${fx.displayName}...`, 3000);

					const result = await importSssom(
						this.app,
						fx.tsv,
						null, // no projection callback
						null, // no closure callback
						{
							// AM-9. This developer command has no ownership control on it
							// at all, so it says the only safe thing there is to say: a new
							// set. It used to pass nothing, and the engine read that as
							// "refresh whichever crosswalk already sits in this mapping
							// folder", which meant loading a bundled fixture could replace
							// a real crosswalk a user had imported into the same pair.
							//
							// Resolved above, through the one shared qualification rule.
							importSet,
							mappingForm: fx.mappingForm,
							// Nothing exists under a freshly minted set, so this only rules
							// out rewriting a note the run does not own.
							overwriteMode: 'skip',
							executionRecording: {
								...this.createVaultExecutionRecording(traceId),
								sourceLabel: fx.id,
								sourceBytes: utf8EncodeBytes(fx.tsv),
								sourceFormat: 'sssom-tsv',
							},
						},
						this.debug,
					);
					// AM-8 (via the pass-8 adversarial's secondary observations). There is
					// no entry point exempt from saying WHY a row was refused: a bare
					// count tells a reader that something went wrong and nothing about
					// what to do. `created` is a list of paths, so its LENGTH is the
					// count -- interpolating the array printed the paths where a number
					// belonged.
					const createdCount = (result.generation?.created?.length ?? 0) + (result.generation?.updated?.length ?? 0);
					const errors = result.generation?.errors ?? [];
					const conflicts = result.generation?.conflicts ?? [];
					const skipReason = result.skipped ? ` (skipped: ${result.skipped})` : '';
					const output = result.mappingForm === 'table'
						? (result.tablePath ? `1 mapping table with ${plural(result.rowsWritten ?? 0, 'row')}` : 'No table written')
						: plural(createdCount, 'mapping note');
					const refused = errors.length > 0 ? `, ${plural(errors.length, 'row')} refused` : '';
					const unchanged = conflicts.length > 0 ? `, ${plural(conflicts.length, 'note')} left unchanged` : '';
					const detail = errors.length > 0
						? `\n${errors.slice(0, 3).map((error) => error.message).join('\n')}`
							+ (errors.length > 3 ? `\nAnd ${errors.length - 3} more.` : '')
						: '';
					new Notice(
						`"${fx.displayName}": ${output}${refused}${unchanged}${skipReason}.${detail}`,
						errors.length > 0 ? 15000 : 6000,
					);
				});
			},
		});

		// Rapid-test loop (dev): clear an ad-hoc test import in one click without
		// touching the curated corpus / fixtures / views. The CLI twin is
		// `bun run reset` (scripts/reset-test-vault.mjs) — same protected list.
		this.addCommand({
			id: 'reset-imported-notes',
			name: 'Developer tools: delete a test import',
			callback: async () => {
				const { scanGeneratedImports, deleteImportedNotes } = await import('./views/reset-imports');
				const groups = await scanGeneratedImports(this.app);
				const deletable = groups.filter((g) => !g.protected);
				const totalDeletable = deletable.reduce((n, g) => n + g.count, 0);

				const modal = new Modal(this.app);
				modal.titleEl.setText('Reset imported notes');
				const c = modal.contentEl;
				if (groups.length === 0) {
					c.createEl('p', { text: 'No Crosswalker-generated notes found.', cls: 'crosswalker-modal-subtitle' });
				} else {
					c.createEl('p', {
						text: 'Delete an ad-hoc test import. The curated corpus, fixtures, and views are listed but protected.',
						cls: 'crosswalker-modal-subtitle',
					});
					for (const g of deletable) {
						const row = c.createDiv({ cls: 'crosswalker-fixture-row' });
						const txt = row.createDiv();
						txt.createEl('div', { text: `${g.folder}/`, cls: 'crosswalker-fixture-title' });
						txt.createEl('div', { text: `${g.count} generated notes`, cls: 'crosswalker-fixture-meta' });
						new ButtonComponent(row).setButtonText('Delete').setWarning().onClick(async () => {
							modal.close();
							const n = await deleteImportedNotes(this.app, g.paths);
							new Notice(`Deleted ${n} notes from ${g.folder}/`);
						});
					}
					if (deletable.length === 0) {
						c.createEl('p', { text: 'No deletable test imports. Every generated note is curated corpus.', cls: 'crosswalker-fixture-meta' });
					}
					for (const g of groups.filter((x) => x.protected)) {
						const row = c.createDiv({ cls: 'crosswalker-fixture-row crosswalker-fixture-protected' });
						const txt = row.createDiv();
						txt.createEl('div', { text: `${g.folder}/ (protected corpus)`, cls: 'crosswalker-fixture-title' });
						txt.createEl('div', { text: `${plural(g.count, 'note')} kept`, cls: 'crosswalker-fixture-meta' });
					}
					const footer = c.createDiv({ cls: 'crosswalker-modal-footer' });
					if (totalDeletable > 0) {
						new ButtonComponent(footer)
							.setButtonText(`Delete all ${totalDeletable} test notes`)
							.setWarning()
							.onClick(async () => {
								modal.close();
								const n = await deleteImportedNotes(this.app, deletable.flatMap((g) => g.paths));
								new Notice(`Deleted ${n} test notes. Curated corpus untouched.`);
							});
					}
					new ButtonComponent(footer).setButtonText('Cancel').onClick(() => modal.close());
				}
				modal.open();
			},
		});

		// v0.1.6 Phase 6.3: run the Layer A primitive benchmark suite.
		// No vault data needed — synthesizes data at varying scales (100/1k/10k
		// rows), times each primitive (array + streaming variants), emits NDJSON
		// `perf` events into the debug log. Useful for spotting regressions +
		// understanding scale characteristics.
		this.addCommand({
			id: 'benchmark-primitives',
			name: 'Developer tools: run a performance check',
			callback: async () => {
				const traceId = this.debug.newTraceId();
				await this.debug.withTrace(traceId, async () => {
					const { runBenchmark, formatBenchmarkSummary } = await import('./views/benchmark-primitives');
					new Notice('Running primitives benchmark (this takes a few seconds)...', 3000);
					// Yield once so the Notice renders before we block on CPU
					await new Promise((r) => setTimeout(r, 50));
					const summary = runBenchmark({ debug: this.debug });
					const formatted = formatBenchmarkSummary(summary);
					this.debug.info('perf', 'benchmark-summary', `Benchmark complete`, {
						totalDurationMs: summary.totalDurationMs,
						scales: summary.scales,
						resultCount: summary.results.length,
					});
					const outcome = await copyTextWithFallback(this.app, formatted, 'Benchmark summary');
					new Notice(
						`Benchmark complete in ${summary.totalDurationMs.toFixed(0)}ms. ` +
						`${summary.results.length} timings logged to crosswalker-debug.log. ` +
						(outcome === 'copied' ? 'Summary copied to clipboard.' : 'Summary opened for you to copy.'),
						8000,
					);
				});
			},
		});

		this.addCommand({
			id: 'materialize-query',
			name: 'Explore data: save a snapshot of the current query',
			callback: async () => {
				const { EmbedExistingQueryModal } = await import('./views/embed-existing-query-modal');
				const { materializeQuery } = await import('./views/materialize');
				new EmbedExistingQueryModal(this.app, async result => {
					if (result.action === 'cancel') return;
					const saved = await materializeQuery(this.app, result.slug, async () => ({
						...this.evidenceViewDeps, refreshForReport: () => this.runProjection('coverage', { fresh: true }),
					}), { queryId: result.queryId });
					if ('error' in saved) {
						const modal = new Modal(this.app);
						modal.setTitle('Snapshot not saved');
						modal.contentEl.createEl('p', { text: saved.error });
						new ButtonComponent(modal.contentEl).setButtonText('Close').onClick(() => modal.close());
						modal.open();
						return;
					}
					try { await this.app.workspace.getLeaf(false).openFile(saved.file, { state: { mode: 'preview' }, active: true }); }
					catch { new Notice(`The snapshot was saved but could not open. Open ${saved.file.path} in the file explorer.`, 10000); }
				}, true).open();
			},
		});

		// v0.1.6 Phase 4.5: explicit refresh — re-scan all notes with
		// `crosswalker_query:` frontmatter and regenerate their .base files from
		// the (possibly hand-edited) frontmatter. Idempotent — skips notes
		// whose .base content already matches.
		this.addCommand({
			id: 'refresh-query-views',
			name: 'Maintenance: refresh saved query views',
			callback: async () => {
				const traceId = this.debug.newTraceId();
				await this.debug.withTrace(traceId, async () => {
					const result = await regenerateAll(this.app, this.debug);
					this.evidenceRefresh.dispatchEvent(new Event('refresh'));
					new Notice(refreshNotice(result), result.errors.length ? 12000 : 5000);
				});
			},
		});

		// Saved import recipe library (browse, export, duplicate, rename, delete).
		this.addCommand({
			id: 'browse-import-recipes',
			name: 'Browse import recipes',
			callback: () => this.openRecipeLibrary(),
		});

		// Register config browser command
		this.addCommand({
			id: 'browse-saved-configs',
			name: 'Import setup: browse saved configurations',
			callback: () => {
				new ConfigBrowserModal(this.app, this, 'browse').open();
			}
		});

		// Create one evidence link. Exists because the only prior ways to make
		// one were bulk import and hand-writing frontmatter, and the published
		// example had subject and object inverted, which yields links that look
		// correct and never count. Asking for "the control" and "the evidence"
		// makes the load-bearing direction impossible to enter backwards.
		this.addCommand({
			id: 'link-evidence-to-control',
			name: 'Evidence: link evidence to a control',
			callback: () => {
				// Pre-select the control when run from an open control note.
				//
				// AM-46 (2026-09-02). The PATH is handed over, not a resolved
				// candidate. This used to resolve it here against a cache-only read
				// of the whole vault, so a control Obsidian had not indexed yet
				// resolved to nothing and the window silently selected a DIFFERENT
				// control (the first in its list) for the reviewer's evidence. The
				// window resolves the path against its one fail-closed scan instead,
				// and a note it cannot read is a refusal by name rather than a
				// substitution. Cache lag is not absence.
				const active = this.app.workspace.getActiveFile();
				new EvidenceLinkModal({
					app: this.app,
					// AM-57 (2026-09-04). Through the accessor, so the folder composed into
					// the junction's vault path is normalized once here rather than by each
					// site that composes with it, and never not at all.
					folder: evidenceJunctionFolder(this.settings),
					initialControlPath: active?.path,
				}).open();
			},
		});

		// Evidence coverage report. The gap question cannot be answered by a
		// Bases view (a filter selects among notes that exist, and a control
		// with no evidence has no note to select), so this command renders it
		// from the query index into a note the user can keep and share.
		this.addCommand({
			id: 'evidence-coverage-report',
			name: 'Evidence: create coverage report',
			callback: async () => {
				await runEvidenceReportCommand({
					app: this.app,
					openTier2: this.openTier2,
					refreshForReport: () => this.runProjection('coverage'),
					// AM-57. Same accessor discipline as the junction folder above.
					reportFolder: evidenceReportFolder(this.settings),
				});
			},
		});

		// Housekeeping changes can be acknowledged without pretending the control
		// wording or scope was re-reviewed. Selection + confirmation are both
		// mandatory; status and reviewer facts are never touched.
		this.addCommand({
			id: 'record-selected-housekeeping-baseline',
			name: 'Maintenance: record selected housekeeping changes as baseline',
			callback: async () => {
				const view = this.app.workspace.getActiveViewOfType(MarkdownView);
				await runHousekeepingRebaselineCommand({
					app: this.app,
					openTier2: this.openTier2,
					selection: view?.editor.getSelection() ?? '',
				});
			},
		});

		// v0.1.5: Tier 2 sidecar — clear command
		this.addCommand({
			id: 'clear-tier-2-sidecar',
			name: 'Maintenance: reset search data',
			callback: async () => { await this.resetSearchData(); },
		});

		// v0.1.6 Phase 3.5: debug log commands — open / export / clear
		this.addCommand({
			id: 'open-debug-log',
			name: 'Developer tools: open troubleshooting log',
			callback: async () => {
				const path = this.debug.getLogPath();
				const file = this.app.vault.getAbstractFileByPath(path);
				if (file instanceof TFile) {
					await this.app.workspace.getLeaf(true).openFile(file);
				} else {
					new Notice(`Debug log not found at vault root (${path}). Enable debug logging in settings and trigger any action to generate one.`);
				}
			},
		});

		this.addCommand({
			id: 'export-debug-log',
			name: 'Developer tools: copy troubleshooting log to clipboard',
			callback: async () => {
				const content = await this.debug.readForExport();
				if (!content) {
					new Notice('Debug log is empty or unreadable.');
					return;
				}
				const outcome = await copyTextWithFallback(this.app, content, 'Troubleshooting log');
				if (outcome === 'copied') {
					new Notice(`Copied ${Math.round(content.length / 1024)} KB to clipboard (likely tokens redacted).`);
				}
			},
		});

		this.addCommand({
			id: 'copy-diagnostics',
			name: 'Developer tools: copy troubleshooting details to clipboard',
			callback: async () => {
				const bundle = this.debug.assembleDiagnostics({
					pluginVersion: this.manifest.version,
					obsidianVersion: apiVersion,
					platform: diagnosticsPlatformLabel(),
					searchIndex: searchIndexStatusLine(this.tier2Handle?.info() ?? lastSidecarInfo()),
					settings: this.settings as unknown as Record<string, unknown>,
				});
				const outcome = await copyTextWithFallback(this.app, bundle, 'Troubleshooting details');
				if (outcome === 'copied') {
					new Notice(`Copied diagnostics (${Math.round(bundle.length / 1024)} KB) to clipboard. Redacted: no vault paths, file names, or cell values.`);
				}
			},
		});

		this.addCommand({
			id: 'copy-redacted-log-slice',
			name: 'Copy redacted log slice for bug report',
			callback: async () => {
				const slice = await this.debug.readRedactedSlice();
				if (!slice) {
					new Notice('No recent log events are available to copy.');
					return;
				}
				const outcome = await copyTextWithFallback(this.app, slice, 'Redacted log slice');
				if (outcome === 'copied') {
					new Notice('Copied redacted log slice to clipboard (paths, usernames, emails, and secrets scrubbed).');
				}
			},
		});

		this.addCommand({
			id: 'browse-run-history',
			name: 'Browse run history',
			callback: () => {
				new RunHistoryModal(this.app, undefined, {
					enableGitAuditSummary: this.settings.enableGitAuditSummary === true,
				}).open();
			},
		});

		this.addCommand({
			id: 'inspect-verify-package',
			name: 'Inspect and verify package',
			callback: () => {
				new PackageInspectorModal(this.app, 'inspect', {
					enablePackageSigning:
						this.settings.enablePackageSigning === true
						&& this.settings.auditSigningKeySource === 'per-operation',
				}).open();
			},
		});

		this.addCommand({
			id: 'create-package-snapshot',
			name: 'Create package or audit snapshot',
			callback: () => {
				new PackageInspectorModal(this.app, 'create', {
					enablePackageSigning:
						this.settings.enablePackageSigning === true
						&& this.settings.auditSigningKeySource === 'per-operation',
				}).open();
			},
		});

		this.addCommand({
			id: 'clear-debug-log',
			name: 'Developer tools: clear troubleshooting log',
			callback: async () => {
				await this.debug.clear();
				new Notice('Debug log cleared.');
			},
		});

		// v0.1.6 Phase 3.6: draft session commands. The wizard's Step 1 now
		// always shows a 'Drafts from previous sessions' section, so this
		// command just opens the wizard. The user picks Resume from Step 1.
		this.addCommand({
			id: 'resume-draft-import',
			name: 'Import setup: resume a draft import',
			callback: () => {
				new ImportWizardModal(this.app, this).open();
			},
		});

		this.addCommand({
			id: 'clear-all-drafts',
			name: 'Maintenance: clear all import drafts',
			callback: async () => {
				const count = await this.draftStore.clearAll();
				new Notice(`Cleared ${count} draft import${count === 1 ? '' : 's'}.`);
			},
		});

		this.addCommand({
			id: 'purge-expired-drafts',
			name: 'Maintenance: remove expired import drafts',
			callback: async () => {
				const count = await this.draftStore.purgeExpired();
				new Notice(`Purged ${count} expired draft import${count === 1 ? '' : 's'}.`);
			},
		});

		// v0.1.7 Phase 1: crosswalk mapping file export (SSSOM-flavored TSV
		// under the hood — "crosswalk mapping file" is the ui-lexicon term;
		// no SSSOM/STRM/OSCAL vocabulary in user-facing strings). Opt-in via
		// Settings → Advanced (`enableSssomExport`, default false): hidden
		// from the command palette and refused on direct invocation until
		// enabled. SSSOM import, STRM/CSV export, and CLI `cw export --format
		// sssom` stay unaffected.
		this.addCommand({
			id: 'export-folder-as-crosswalk-mapping-file',
			name: 'Import and export: export folder as a crosswalk mapping file',
			checkCallback: (checking: boolean) => {
				if (!this.settings.enableSssomExport) return false;
				if (checking) return true;
				new ExportFolderPickerModal(this.app, (folder) => {
					void (async () => {
						const destPath = exportSiblingPath(folder, 'tsv');
						let result: Awaited<ReturnType<typeof exportFolderAsSssomTsv>>;
						try {
							result = await exportFolderAsSssomTsv(this.app, folder.path);
						} catch (error) {
							await this.recordFailedVaultExport(destPath, 'export.sssom.failed', error);
							// The exporter's refusals (coexisting releases, an unreadable
							// release record) already name the cause and the action.
							const message = error instanceof Error ? error.message : `Could not export "${folder.path}". Check that its mapping notes are readable, then try again.`;
							new Notice(`${message} ${NO_MAPPING_FILES_WRITTEN}`, 10000);
							return;
						}
						const reasons = result.skipReasons;
						if (result.rowCount === 0) {
							const details = reasons.length ? [`No mappings could be exported from "${folder.path}".`, ...reasons] : [`No crosswalk mappings found under "${folder.path}".`];
							await this.recordFailedVaultExport(destPath, 'export.sssom.failed', details.join('\n'), result);
							new Notice([...details, NO_MAPPING_FILES_WRITTEN].join('\n'), 10000);
							return;
						}
						await writeExportFileWithExecutionRecord({
							app: this.app,
							destinationPath: destPath,
							content: result.tsv,
							source: result,
							outputKind: 'sssom-tsv',
							recording: this.createVaultExecutionRecording(this.debug.currentTraceId()),
						});
						const noticeLines = [
							`Exported ${result.rowCount} mapping${result.rowCount === 1 ? '' : 's'} to ${destPath}` +
								(result.skipped.length > 0
									? ` (${result.skipped.length} note${result.skipped.length === 1 ? '' : 's'} skipped)`
									: '') +
								'.',
							releaseRecordLine(result.release_record, result.recordedCount === undefined ? undefined : { exported: result.rowCount, recorded: result.recordedCount }),
							...(result.leftOut ?? reasons),
							...result.warnings,
						];
						showExportResult(noticeLines.join('\n'), 8000);
					})();
				}).open();
				return true;
			},
		});

		this.addCommand({
			id: 'export-oscal-mapping-collection',
			name: 'Import and export: export a control mapping collection',
			callback: () => {
				new ExportFolderPickerModal(this.app, folder => {
					new VaultImportFilePicker(this.app, file => {
						const destination = exportSiblingPath(folder, 'oscal.json');
						void (async () => {
							let result: Awaited<ReturnType<typeof exportFolderAsOscal>> | undefined;
							try {
								result = await exportFolderAsOscal(this.app, folder.path, file.path);
								await writeExportFileWithExecutionRecord({
									app: this.app,
									destinationPath: destination,
									content: result.json,
									source: result,
									overwriteExisting: false,
									outputKind: 'oscal-json',
									recording: this.createVaultExecutionRecording(this.debug.currentTraceId()),
								});
								showExportResult([`Exported ${plural(result.rowCount, 'control mapping')} to ${destination}.`, ...result.leftOut].join('\n'));
							} catch (error: unknown) {
								if (!result) await this.recordFailedVaultExport(destination, 'export.oscal.failed', error);
								new Notice(error instanceof OscalRefusal ? error.message : `Could not export the collection. Check that the release is readable and that ${destination} is writable and does not already exist.`, 10000);
							}
						})();
					}, 'export-bindings').open();
				}).open();
			},
		});

		this.addCommand({
			id: 'export-folder-as-typed-mapping-table',
			name: 'Import and export: export folder as a typed mapping table',
			callback: () => {
				new ExportFolderPickerModal(this.app, (folder) => {
					void runFolderTypedTableExport({
						app: this.app,
						folder,
						executionRecording: this.createVaultExecutionRecording(this.debug.currentTraceId()),
					})
						.then((outcome) => {
							showExportResult(
								outcome.releaseMessage ? `${outcome.message}\n${outcome.releaseMessage}` : outcome.message,
								outcome.status === 'failed' || outcome.release_record === 'recorded-partial' ? 8000 : 6000,
							);
						})
						.catch(() => {
							new Notice('Could not finish the export; check the destination file before trying again.', 8000);
						});
				}).open();
			},
		});

		this.addCommand({
			id: 'export-folder-as-csv',
			name: 'Import and export: export folder as CSV',
			callback: () => {
				new ExportFolderPickerModal(this.app, (folder) => {
					void (async () => {
						const destPath = exportSiblingPath(folder, 'csv');
						let result: Awaited<ReturnType<typeof exportFolderAsCsv>>;
						try {
							result = await exportFolderAsCsv(this.app, folder.path, {
								library: obsidianRecipeLibraryFiles(this.app),
							});
						} catch (error) {
							await this.recordFailedVaultExport(destPath, 'export.csv.failed', error);
							new Notice(error instanceof Error ? error.message : `Could not export "${folder.path}" as CSV.`, 10000);
							return;
						}
						if (!result.rowCount) await this.recordFailedVaultExport(destPath, 'export.csv.failed', 'No concepts could be exported.', result);
						if (result.rowCount === 0 && result.mappingCount) {
							new Notice(`"${folder.path}" holds ${result.mappingCount} mapping${result.mappingCount === 1 ? '' : 's'} and no framework notes, so there is nothing to export as CSV. To export mappings, run Export folder as a crosswalk mapping file.`, 10000);
							return;
						}
						if (result.rowCount === 0) {
							const reasons = explainSkippedNotes(result.skipped);
							new Notice(reasons.length
								? [`Nothing to export from "${folder.path}" as CSV. No file was written.`, ...reasons].join('\n')
								: `No notes found under "${folder.path}". Nothing exported.`, reasons.length ? 15000 : 6000);
							return;
						}
						await writeExportFileWithExecutionRecord({
							app: this.app,
							destinationPath: destPath,
							content: result.csv,
							source: result,
							outputKind: 'csv',
							recording: this.createVaultExecutionRecording(this.debug.currentTraceId()),
						});
						const notice = csvExportNotice({ ...result, skippedCount: result.skipped.length, skipReasons: explainSkippedNotes(result.skipped) }, destPath);
						// A notice that names omitted columns or fallbacks needs time to read.
						new Notice(notice, notice.includes('\n') ? 15000 : 6000);
					})();
				}).open();
			},
		});

		// Register settings tab
		this.addSettingTab(new CrosswalkerSettingTab(this.app, this));

		// Shape-first wizard spec §7n: dedicated workspace tab hosting the
		// import experience outside the modal (Kanban/Excalidraw/Bases precedent).
		this.registerView(
			VIEW_TYPE_CROSSWALKER_WORKSPACE,
			(leaf) => new CrosswalkerWorkspaceView(leaf, this),
		);
		// Ribbon tooltips carry no plugin context (unlike palette commands,
		// which Obsidian prefixes with the plugin name), so this one names it.
		this.addRibbonIcon('network', 'Open Crosswalker workspace', () => {
			void this.activateWorkspaceView();
		});
		// Slice 5 of the mapping table form: the mapping review view.
		this.registerView(
			VIEW_TYPE_MAPPING_REVIEW,
			(leaf) => new MappingReviewView(leaf, this),
		);
		if (this.settings.openMappingTablesInCrosswalker) {
			// Obsidian claims extensions, not suffixes, so this claims every .tsv;
			// the view shows any other .tsv read-only. A second claimant throws, and
			// that must not stop the plugin from loading.
			try {
				this.registerExtensions(['tsv'], VIEW_TYPE_MAPPING_REVIEW);
			} catch (error) {
				this.debug?.warn('view', 'register-tsv-failed', 'Could not claim the .tsv extension for the mapping review', {
					error: error instanceof Error ? error.message : String(error),
				});
				new Notice('Crosswalker could not open .tsv files from the file explorer because another plugin already opens them. Use Review a mapping table from the command palette, or turn off Open mapping tables in Crosswalker under Advanced settings.', 12000);
			}
		}
		this.addCommand({
			id: 'review-mapping-table',
			name: 'Review a mapping table',
			callback: () => {
				new MappingTablePickerModal(this.app, (file) => { void this.openMappingReview(file.path); }).openOrExplain();
			},
		});
		this.addCommand({
			id: 'open-crosswalker-workspace',
			name: 'Start here: open workspace',
			callback: () => {
				void this.activateWorkspaceView();
			},
		});

		// Discoverability entry point 1+2: the file-explorer right-click menu
		// and a file's "more options" (⋯) menu both fire the same workspace
		// 'file-menu' event (Obsidian dispatches it from both surfaces), so one
		// handler covers both without registering a dedicated view type for
		// CSV/XLSX/JSON files.
		this.registerEvent(
			this.app.workspace.on('file-menu', (menu, file) => {
				if (!(file instanceof TFile)) return;
				if (file.extension === 'md' && isEvidenceLinkFrontmatter(this.app.metadataCache.getFileCache(file)?.frontmatter)) {
					menu.addItem((item) => {
						item
							.setTitle('Review or update evidence link')
							.setIcon('link')
							.onClick(() => {
								new EvidenceLinkModal({
									app: this.app,
									folder: evidenceJunctionFolder(this.settings),
									initialControlPath: file.path,
								}).open();
							});
					});
					return;
				}
				if (!isImportableExtension(file.extension)) return;
				menu.addItem((item) => {
					item
						.setTitle('Import into vault with Crosswalker')
						.setIcon('import')
						.onClick(() => {
							// Prefer the workspace view (the primary import surface,
							// spec §7n) with the clicked file already selected;
							// fall back to the modal if the view isn't available.
							void (async () => {
								const leaf = await this.activateWorkspaceView();
								const view = leaf.view;
								if (view instanceof CrosswalkerWorkspaceView) {
									view.startImportWithFile(file);
								} else {
									new ImportWizardModal(this.app, this, { prefillFile: file }).open();
								}
							})();
						});
				});
			}),
		);

		this.registerEvent(
			this.app.workspace.on('editor-menu', (menu, _editor, info) => {
				const file = info.file;
				if (!(file instanceof TFile) || file.extension !== 'md') return;
				if (!isEvidenceLinkFrontmatter(this.app.metadataCache.getFileCache(file)?.frontmatter)) return;
				menu.addItem((item) => {
					item
						.setTitle('Review or update evidence link')
						.setIcon('link')
						.onClick(() => {
							new EvidenceLinkModal({
								app: this.app,
								folder: evidenceJunctionFolder(this.settings),
								initialControlPath: file.path,
							}).open();
						});
				});
			}),
		);

		// Discoverability entry point 3: subtle status bar indicator showing
		// how many frameworks are recognized from note identity anywhere in the
		// vault. Click opens the workspace tab. It starts at "indexing": before
		// the metadata cache resolves, no count is known, and an unknown count is
		// never shown as zero.
		this.ontologyStatusBarEl = this.addStatusBarItem();
		this.ontologyStatusBarEl.addClass('crosswalker-status-bar-item');
		this.ontologyStatusBarEl.addClass('mod-clickable');
		this.ontologyStatusBarEl.setAttr('aria-label', 'Open the Crosswalker workspace');
		this.ontologyStatusBarEl.setText(formatOntologyStatusLabel('indexing'));
		this.ontologyStatusBarEl.addEventListener('click', () => {
			void this.activateWorkspaceView();
		});
		// Recompute from metadata cache and vault events incrementally from the
		// changed path(s) rather than scanning every note in the vault on each
		// autosave. A null cache entry still reports "indexing", never zero.
		this.registerEvent(this.app.metadataCache.on('resolved', () => {
			if (this.ontologyStatusTracker.noteResolved()) this.scheduleOntologyStatusBarRefresh();
		}));
		this.registerEvent(this.app.metadataCache.on('changed', (file) => {
			if (this.ontologyStatusTracker.notePathChanged(file.path)) this.scheduleOntologyStatusBarRefresh();
		}));
		this.registerEvent(this.app.metadataCache.on('deleted', (file) => {
			if (this.ontologyStatusTracker.notePathDeleted(file.path, false)) this.scheduleOntologyStatusBarRefresh();
		}));
		this.registerEvent(this.app.vault.on('delete', (file) => {
			if (this.ontologyStatusTracker.notePathDeleted(file.path, !(file instanceof TFile))) {
				this.scheduleOntologyStatusBarRefresh();
			}
		}));
		this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
			if (this.ontologyStatusTracker.notePathRenamed(file.path, oldPath, !(file instanceof TFile))) {
				this.scheduleOntologyStatusBarRefresh();
			}
		}));

		// v0.1.6 Phase 3: register the crosswalkerPivot custom Bases view
		// (per Settled #2 + Ch 30). Public API path; Obsidian 1.10.0+ required.
		// Bases-disabled fallback Notice surfaces if the user has the Bases
		// internal plugin disabled.
		this.registerCrosswalkerPivotView();
		registerCrosswalkerBasesView(this, 'crosswalker-evidence', {
			name: 'Evidence for a control', icon: 'list-checks',
			factory: buildEvidenceViewFactory(this.evidenceViewDeps, this.evidenceRefresh),
		});
		const familyView = registerCrosswalkerBasesView(this, 'crosswalker-mappings', {
			name: 'Mappings to a family', icon: 'list-tree', factory: buildCrosswalkerPivotViewFactory(this, 'families'),
		});
		if (!familyView.success) this.debug?.warn('view', 'register-family-view', 'Could not register the family mapping table.', { reason: familyView.reason });

		// v0.1.5 Phase 4: auto-trigger Tier 2 projection on vault load.
		// `onLayoutReady` means the workspace is initialized, not that every
		// Markdown file has reached a projector-safe metadata-cache state. The
		// startup path therefore applies its own bounded readiness barrier before
		// opening the reporting database. Projection remains lazy and silent, with
		// every event retained in the diagnostics ring even when file logging is
		// disabled.
		this.app.workspace.onLayoutReady(() => {
			void this.autoProjectOnLayoutReady();
			// v0.1.6 Phase 3: ship reference .base files on first run
			// (idempotent — never overwrites user edits).
			void writeReferenceBaseFiles(this.app, this.debug);
			// Update unchanged generated .base files when a built-in template
			// changes (or recreate missing ones), without overwriting manual
			// edits to view.base. Explicit Maintenance: refresh saved query
			// views rebuilds all saved views from index.md.
			void regenerateAll(this.app, this.debug, { onlyUnchanged: true });
			// Discoverability entry point 3: attach vault `create` after layout
			// is ready (so Obsidian's initial load burst does not fire once per
			// existing file), then take one exact whole-vault baseline.
			this.registerEvent(this.app.vault.on('create', (file) => {
				if (this.ontologyStatusTracker.notePathCreated(file.path, !(file instanceof TFile))) {
					this.scheduleOntologyStatusBarRefresh();
				}
			}));
			this.ontologyStatusTracker.invalidate();
			this.scheduleOntologyStatusBarRefresh(0);
			void this.announceInterruptedConversionsOnLoad();
		});

		// Discoverability entry point 4: first-run / post-update notice. Fires
		// once on a fresh install and once per version change, never twice for
		// the same version. `lastSeenVersion` is persisted in plugin data
		// alongside settings (loadSettings/saveSettings already merge the full
		// data.json blob onto `this.settings`), without adding a field to
		// settings-data.ts.
		this.maybeShowFirstRunNotice();

		this.debug.info('lifecycle', 'loaded', 'Crosswalker plugin loaded', { version: this.manifest.version });
	}

	/**
	 * Slice 4 of the mapping table form. An interrupted conversion is the normal
	 * case for a long job, so every load looks for conversion markers once the
	 * index settles and posts a persistent notice with a Finish button for each.
	 * Failure mode prevented: a half-converted set nothing ever offers to finish.
	 */
	private async announceInterruptedConversionsOnLoad(): Promise<void> {
		try {
			await settleVaultIndex(this.app, 30_000);
			await announceInterruptedConversions(this.app, this);
		} catch (error) {
			this.debug.warn('mappings', 'conversion-check-failed', 'Could not check for interrupted mapping conversions', {
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	/** Coalesce metadata cache event bursts before reading note identity. */
	private scheduleOntologyStatusBarRefresh(delayMs = 250): void {
		if (this.ontologyStatusRefreshTimer !== null) window.clearTimeout(this.ontologyStatusRefreshTimer);
		this.ontologyStatusRefreshTimer = window.setTimeout(() => {
			this.ontologyStatusRefreshTimer = null;
			void this.refreshOntologyStatusBar();
		}, delayMs);
	}

	private frameworkCountAccess(): FrameworkCountVaultAccess<TFile> {
		return {
			getMarkdownFiles: () => this.app.vault.getMarkdownFiles(),
			getMarkdownFileByPath: (path) => {
				const file = this.app.vault.getAbstractFileByPath(path);
				return file instanceof TFile && file.name.toLowerCase().endsWith('.md') ? file : null;
			},
			getFileCache: (file) => this.app.metadataCache.getFileCache(file),
		};
	}

	/**
	 * Repaint the status bar using the same identity rules as whole-vault
	 * discovery, updated incrementally from changed paths. Frameworks count
	 * wherever their notes live while ordinary hand-authored notes stay
	 * outside Crosswalker's installed set. While any note is still unindexed
	 * the bar reads "indexing"; the next `changed` or `resolved` event repaints it.
	 */
	private async refreshOntologyStatusBar(): Promise<void> {
		if (!this.ontologyStatusBarEl) return;
		const token = ++this.ontologyStatusRefreshToken;
		const result = this.ontologyStatusTracker.flush(this.frameworkCountAccess());
		if (token !== this.ontologyStatusRefreshToken || !this.ontologyStatusBarEl) return;
		const label = formatOntologyStatusLabel(result.state === 'indexing' ? 'indexing' : result.count);
		if (this.ontologyStatusBarEl.textContent !== label) {
			this.ontologyStatusBarEl.setText(label);
		}
	}

	/**
	 * Discoverability entry point 4: a one-time, humble Notice (no modal
	 * takeover) pointing new/updated users at the workspace tab. Gate state
	 * (`lastSeenVersion`) is stored in plugin data directly rather than as a
	 * typed settings field — see settings-data.ts ownership boundary.
	 */
	private maybeShowFirstRunNotice(): void {
		const currentVersion = this.manifest.version;
		const settingsWithGate = this.settings as CrosswalkerSettings & { lastSeenVersion?: string };
		const check = checkFirstRun(settingsWithGate.lastSeenVersion ?? null, currentVersion);
		if (!check.shouldShow) return;

		settingsWithGate.lastSeenVersion = currentVersion;
		void this.saveSettings();

		// noticeEl (not the newer messageEl) is used for manifest.json's
		// declared minAppVersion (1.0.0) compatibility — messageEl only
		// exists since Obsidian 1.8.7.
		const notice = new Notice('', 12000);
		notice.noticeEl.createEl('div', { text: 'Crosswalker is ready.' });
		const link = notice.noticeEl.createEl('a', {
			text: 'Open the Crosswalker workspace to get started',
			href: '#',
		});
		// Inline minimal styling (no styles.css touch — see delivery report):
		// a bare <a> in a Notice inherits no link styling from Obsidian core.
		link.style.textDecoration = 'underline';
		link.style.cursor = 'pointer';
		link.addEventListener('click', (evt) => {
			evt.preventDefault();
			notice.hide();
			void this.activateWorkspaceView();
		});
	}

	/**
	 * Auto-projection on vault load. Per v0.1 schema spec §7 recovery
	 * property + Ch 24 §2: "if .crosswalker.sqlite is missing, corrupted,
	 * or stale, the projector rebuilds it from canonical Tier 1 on next
	 * vault load." This is the entry point that makes that property real.
	 *
	 * Settings-toggleable via `enableTier2Projection` (default true).
	 * Yields control to the UI thread between batches via the projector's
	 * cooperative-yield mechanism so the workspace stays responsive.
	 */
	private async autoProjectOnLayoutReady(): Promise<void> {
		if (!this.settings.enableTier2Projection) {
			this.debug?.info('tier2', 'auto-projection-disabled', 'Tier 2 auto-projection disabled in settings');
			return;
		}
		// Phase 3.5c: thread a trace_id through the auto-projection flow so all
		// downstream tier2 events correlate via `grep trace_id` in the log.
		const traceId = this.debug.newTraceId();
		await this.debug.withTrace(traceId, async () => {
			try {
				this.debug.info('tier2', 'auto-projection-start', 'Tier 2 auto-projection: starting');
				const shouldCancel = () => !this.settings.enableTier2Projection
					|| this.tier2TeardownInProgress
					|| this.tier2Unloaded;
				const cancelledBeforeAccess = (readiness: unknown) => {
					this.debug.info('tier2', 'auto-projection-cancelled', 'Tier 2 auto-projection cancelled before database access', {
						readiness,
					});
				};
				let readiness = await waitForTier2StartupReadiness(this.app, shouldCancel);
				if (readiness.cancelled || shouldCancel()) {
					cancelledBeforeAccess(readiness);
					return;
				}
				// Cache lag is not absence. Notes Obsidian has not indexed yet would
				// make the strict full pass incomplete, so on a large vault the
				// deadline defers the pass until indexing finishes instead of
				// running it early. Only notes whose properties are present but
				// unreadable (malformed YAML) still go to the strict pass, which
				// reports them by name.
				let deferrals = 0;
				let unindexed = readiness.timedOut ? countUnindexedMarkdownFiles(this.app) : 0;
				if (readiness.timedOut && readiness.pending > 0 && unindexed === 0) {
					this.debug.warn('tier2', 'auto-projection-readiness-timeout', 'Tier 2 startup readiness deadline reached; running the strict projector', {
						pending: readiness.pending,
						checks: readiness.checks,
						elapsedMs: readiness.elapsedMs,
						timedOut: true,
					});
				}
				let result: ProjectionResult | null = null;
				while (true) {
					if (unindexed > 0) {
						if (deferrals >= MAX_STARTUP_PROJECTION_DEFERRALS) {
							// Notes keep arriving while passes run. Stop rerunning back to
							// back, but never abandon recovery: an incomplete pass prunes
							// nothing, so rows for deleted notes would otherwise persist.
							this.debug.warn('tier2', 'auto-projection-recovery-armed', 'Tier 2 auto-projection will rerun once indexing is quiet', {
								deferrals,
								unindexed,
							});
							this.armTier2ProjectionRecovery();
							break;
						}
						deferrals += 1;
						this.debug.info('tier2', 'auto-projection-deferred', 'Tier 2 auto-projection deferred until vault indexing finishes', {
							unindexed,
							deferrals,
							readiness,
						});
						const indexed = await waitForVaultIndexed(this.app, { shouldCancel });
						if (indexed.cancelled || shouldCancel()) {
							cancelledBeforeAccess(readiness);
							return;
						}
						// The cache now has an entry per note; give parsed properties the
						// same short settle window a normal startup gets.
						readiness = await waitForTier2StartupReadiness(this.app, shouldCancel);
						if (readiness.cancelled || shouldCancel()) {
							cancelledBeforeAccess(readiness);
							return;
						}
					}
					result = await this.runProjection();
					// Notes created or reindexed during the pass: wait again, then rerun.
					unindexed = !result.aborted && (result.notIndexed ?? 0) > 0
						? Math.max(1, countUnindexedMarkdownFiles(this.app))
						: 0;
					if (unindexed === 0) break;
				}
				if (!result) return;
				const errorDiagnostics = projectionErrorDiagnostics(result.errors);
				this.debug.info('tier2', 'auto-projection-complete', 'Tier 2 auto-projection: complete', {
					success: result.success,
					// An aborted pass is a success that saw only part of the vault.
					// Recorded so a short run with low counts is not later read as
					// evidence that the vault is nearly empty.
					aborted: result.aborted === true,
					counts: result.counts,
					durationMs: result.durationMs,
					readiness,
					deferrals,
					notIndexed: result.notIndexed ?? 0,
					...errorDiagnostics,
				});
				if (!result.aborted && !result.success && result.errors.length > 0) {
					new Notice(projectionErrorNotice(result.errors), 9000);
				}
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				this.debug.error('tier2', 'auto-projection-failed', 'Tier 2 auto-projection failed', { error: msg });
				// Non-fatal — Tier 1 vault is still functional. Surface a notice
				// so the user knows queries against Tier 2 may not return fresh
				// results, but don't block the plugin lifecycle.
				new Notice(
					'Crosswalker reporting database did not start. Your notes remain available. Reload Obsidian. '
					+ 'If it fails again, run "Developer tools: copy troubleshooting details to clipboard" '
					+ 'and include the result in a bug report.',
					10000,
				);
			}
		});
	}

	/**
	 * "Maintenance: reset search data". Signals teardown, waits for any running
	 * pass, closes and deletes the fast query index, and reports what happened.
	 */
	async resetSearchData(): Promise<void> {
		// Signal before anything else, then wait. A projection holds the
		// database across many cooperative yields, so without this the
		// reset could close and delete the file mid-run and the projector
		// would resume against a dead handle -- surfacing an error next to
		// the reset's own success notice, for a user who did nothing
		// wrong. Signalling without waiting would only narrow the window;
		// awaiting closes it. The wait is bounded by one yield interval.
		this.tier2TeardownInProgress = true;
		// Teardown begins: no armed recovery may start a pass against the
		// database being deleted.
		this.disarmTier2ProjectionRecovery();
		try {
			if (this.tier2InFlightProjection) {
				// Its failure, if any, belongs to whoever started it.
				await this.tier2InFlightProjection.catch(() => undefined);
			}
			// Close and drop the handle BEFORE deleting. Unlinking a file
			// that still has an open sahpool access handle is undefined
			// behavior, and a surviving handle would keep answering queries
			// out of the rows the user just asked us to destroy.
			if (this.tier2Handle) {
				const closed = await this.tier2Handle.close();
				this.tier2Handle = null;
				this.tier2SchemaNeedsProjection = false;
				if (!closed) {
					// Deleting a pool file whose access handle is still
					// open recycles that handle under a live file. Stop
					// here: a confusing error beats silent corruption.
					throw new Error('the query index could not be closed, so it was not cleared. Reload Obsidian and try again.');
				}
			}
			// S10. The same accessor the open path reads. A clear that keys the
			// pool differently from the open finds no files, deletes nothing, and
			// reports the index as already empty.
			const result = await clearSidecar(this, tier2SidecarPath(this.settings));
			// clearSidecar throws when it cannot verify the file is gone, so
			// reaching here means the reset actually happened. Each outcome
			// gets its own wording: announcing a deletion that did not occur
			// is the bug this command shipped with.
			if (!result.hadPersistentStore) {
				new Notice('Fast query index was held in memory only. It has been discarded and rebuilds automatically.');
			} else if (result.removed.length === 0) {
				new Notice('Fast query index was already empty. There was nothing to clear.');
			} else {
				new Notice('Fast query index cleared. It rebuilds automatically.');
			}
			this.debug?.info('tier2', 'clear-ok', 'Tier 2 sidecar cleared', {
				hadPersistentStore: result.hadPersistentStore,
				removed: result.removed,
			});
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			new Notice(`Failed to clear the fast query index: ${msg}`);
			this.debug?.error('tier2', 'clear-failed', 'Tier 2 sidecar clear failed', { error: msg });
		} finally {
			// Must run on every path. Leaving this set would make the
			// plugin refuse to project for the rest of the session, and
			// the index would silently never rebuild.
			this.tier2TeardownInProgress = false;
		}
	}

	/**
	 * Arm one recovery trigger for an incomplete automatic pass. Each metadata
	 * cache `resolved` event restarts a quiet timer; when it expires (or the slow
	 * poll fires on a host without the event) and every note is indexed, the
	 * trigger disarms itself and runs one full pass. A pass that is still
	 * incomplete arms it again, so recovery is never abandoned. Only one trigger
	 * exists at a time; unload, teardown or turning automatic projection off
	 * disarms it.
	 */
	private armTier2ProjectionRecovery(): void {
		if (this.tier2Recovery || this.tier2RecoveryCancelled()) return;
		const recovery: Tier2RecoveryTrigger = { ref: null, quiet: null, poll: null };
		this.tier2Recovery = recovery;
		const live = () => this.tier2Recovery === recovery;
		// Shared by both timers. The identity check is the single-run guard: the
		// first timer to find the vault indexed disarms, so the other cannot run.
		const fire = () => {
			if (!live()) return;
			if (this.tier2RecoveryCancelled()) { this.disarmTier2ProjectionRecovery(); return; }
			if (countUnindexedMarkdownFiles(this.app) > 0) return;
			this.disarmTier2ProjectionRecovery();
			void this.runTier2RecoveryPass();
		};
		// Fallback poll: its own fixed schedule, never reset by events.
		const poll = () => {
			recovery.poll = null;
			fire();
			if (live()) recovery.poll = setTimeout(poll, this.tier2RecoveryPollMs);
		};
		recovery.poll = setTimeout(poll, this.tier2RecoveryPollMs);
		const on = this.app.metadataCache?.on?.bind(this.app.metadataCache);
		if (on) {
			recovery.ref = on('resolved', () => {
				if (!live()) return;
				if (this.tier2RecoveryCancelled()) { this.disarmTier2ProjectionRecovery(); return; }
				if (recovery.quiet !== null) clearTimeout(recovery.quiet);
				recovery.quiet = setTimeout(() => { recovery.quiet = null; fire(); }, this.tier2RecoveryQuietMs);
			});
		}
	}

	private tier2RecoveryCancelled(): boolean {
		return !this.settings.enableTier2Projection || this.tier2TeardownInProgress || this.tier2Unloaded;
	}

	/** Remove the armed trigger, its listener and every recovery timer, including a pending retry. */
	private disarmTier2ProjectionRecovery(): void {
		if (this.tier2RecoveryRetryTimer !== null) {
			clearTimeout(this.tier2RecoveryRetryTimer);
			this.tier2RecoveryRetryTimer = null;
		}
		const recovery = this.tier2Recovery;
		if (!recovery) return;
		this.tier2Recovery = null;
		if (recovery.quiet !== null) clearTimeout(recovery.quiet);
		if (recovery.poll !== null) clearTimeout(recovery.poll);
		if (recovery.ref) {
			try { this.app.metadataCache?.offref?.(recovery.ref as never); } catch { /* optional host cleanup */ }
		}
	}

	private async runTier2RecoveryPass(): Promise<void> {
		if (this.tier2RecoveryCancelled()) return;
		await this.debug.withTrace(this.debug.newTraceId(), async () => {
			try {
				const result = await this.runProjection();
				this.tier2RecoveryFailures = 0;
				const incomplete = !result.aborted && (result.notIndexed ?? 0) > 0;
				this.debug.info('tier2', 'auto-projection-recovery-complete', 'Tier 2 recovery pass: complete', {
					success: result.success,
					aborted: result.aborted === true,
					counts: result.counts,
					notIndexed: result.notIndexed ?? 0,
					...projectionErrorDiagnostics(result.errors),
				});
				if (incomplete) this.armTier2ProjectionRecovery();
				else if (!result.aborted && !result.success && result.errors.length > 0) {
					new Notice(projectionErrorNotice(result.errors), 9000);
				}
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				this.tier2RecoveryFailures += 1;
				const failures = this.tier2RecoveryFailures;
				const retry = failures < MAX_TIER2_RECOVERY_FAILURES && !this.tier2RecoveryCancelled();
				this.debug.error('tier2', 'auto-projection-recovery-failed', 'Tier 2 recovery pass failed', { error: msg, failures, retry });
				new Notice(tier2RecoveryFailureNotice(retry), 10000);
				if (retry) {
					// Backed off, never an immediate loop; disarm clears it.
					const delay = this.tier2RecoveryRetryBaseMs * 2 ** (failures - 1);
					if (this.tier2RecoveryRetryTimer !== null) clearTimeout(this.tier2RecoveryRetryTimer);
					this.tier2RecoveryRetryTimer = setTimeout(() => {
						this.tier2RecoveryRetryTimer = null;
						this.armTier2ProjectionRecovery();
					}, delay);
				}
			}
		});
	}

	/**
	 * Redraw the installed stacks panel in every open Crosswalker workspace tab.
	 * The panel's own buttons redraw it through their callbacks; this covers work
	 * that finishes elsewhere, such as a mapping set conversion resumed from the
	 * startup notice or the "finish interrupted mapping conversions" command.
	 */
	refreshInstalledStacksPanels(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_CROSSWALKER_WORKSPACE)) {
			if (leaf.view instanceof CrosswalkerWorkspaceView) leaf.view.refreshInstalledStacks();
		}
	}

	/**
	 * Open the Crosswalker workspace tab, reusing an existing leaf if one is
	 * already open (per the shape-first wizard spec §7n). Returns the leaf so
	 * callers (e.g. the file-menu entry point) can reach the mounted view.
	 */
	private async activateWorkspaceView(): Promise<WorkspaceLeaf> {
		const { workspace } = this.app;
		const existing = workspace.getLeavesOfType(VIEW_TYPE_CROSSWALKER_WORKSPACE);
		if (existing.length > 0) {
			workspace.revealLeaf(existing[0]);
			return existing[0];
		}
		const leaf = workspace.getLeaf('tab');
		await leaf.setViewState({ type: VIEW_TYPE_CROSSWALKER_WORKSPACE, active: true });
		workspace.revealLeaf(leaf);
		return leaf;
	}

	/**
	 * Open the mapping review view for one table, reusing a tab that already
	 * shows it. Failure mode prevented: two tabs on one table, each saving its
	 * own edits, which the store would reconcile but the reviewer could not follow.
	 */
	async openMappingReview(path: string): Promise<WorkspaceLeaf> {
		const { workspace } = this.app;
		for (const leaf of workspace.getLeavesOfType(VIEW_TYPE_MAPPING_REVIEW)) {
			if (leaf.view instanceof MappingReviewView && leaf.view.getPath() === path) {
				await workspace.revealLeaf(leaf);
				return leaf;
			}
		}
		const leaf = workspace.getLeaf('tab');
		await leaf.setViewState({ type: VIEW_TYPE_MAPPING_REVIEW, state: { path }, active: true });
		await workspace.revealLeaf(leaf);
		return leaf;
	}

	/**
	 * Re-project one mapping table into the query index after a review save
	 * (projector `pathFilter` = that path, a partial pass, so nothing else is
	 * pruned). Waits for a full pass already running instead of racing it.
	 * Skipped while the index is being torn down, and when automatic projection
	 * is off and the index is not open, so a review never opens it on its own.
	 */
	projectMappingTable = async (path: string): Promise<void> => {
		if (this.tier2TeardownInProgress || this.tier2Unloaded) return;
		if (!this.settings.enableTier2Projection && !this.tier2Handle) return;
		if (this.tier2InFlightProjection) await this.tier2InFlightProjection.catch(() => undefined);
		const handle = await this.openTier2();
		const result = await projectFromTier1(this.app, handle.db, {
			debug: this.debug,
			projectionMode: 'partial',
			pathFilter: (candidate) => candidate === path,
			shouldAbort: () => this.tier2TeardownInProgress,
		});
		if (!result.success) {
			throw new Error(result.errors[0]?.message ?? `Could not update the query index for ${path}.`);
		}
	};

	/**
	 * Open the saved import recipe library. "Use for import" asks for the
	 * source file, then opens the wizard with that recipe chosen. "Run again"
	 * refreshes a set the recipe already ran into.
	 */
	openRecipeLibrary(): void {
		new RecipeLibraryModal(this.app, {
			mode: 'browse',
			outputRoot: outputRootPath(this.settings),
			onUse: (id) => {
				new VaultImportFilePicker(this.app, (file) => {
					new ImportWizardModal(this.app, this, { prefillFile: file, presetLibraryRecipeId: id }).open();
				}).open();
			},
			runs: {
				get: () => this.settings.recipeRuns,
				save: async (runs) => {
					this.settings.recipeRuns = runs;
					await this.saveSettings();
				},
			},
			// Run again opens the wizard at Step 1 so the user can pick the file
			// from the vault or from disk; the set and write policy are prefilled.
			onRunAgain: (run, recipeName, set) => {
				new ImportWizardModal(this.app, this, { runAgain: { run, recipeName, set } }).open();
			},
		}).open();
	}

	onunload() {
		// Cancel startup waiters and ask any active projector to stop at its next
		// cooperative yield before this instance closes its database handle.
		this.tier2Unloaded = true;
		this.tier2TeardownInProgress = true;
		this.disarmTier2ProjectionRecovery();
		this.lifetimeController.abort();
		// Deliberately does NOT detachLeavesOfType(VIEW_TYPE_CROSSWALKER_WORKSPACE):
		// the official plugin guidelines say "Don't detach leaves in onunload" —
		// Obsidian reinitializes open leaves in place on plugin update/reload.
		if (this.ontologyStatusRefreshTimer !== null) window.clearTimeout(this.ontologyStatusRefreshTimer);
		// W6. The close is queued first; the Worker is then terminated after its
		// acknowledgement or a 500 ms grace, whichever comes first. Not awaited:
		// unload is synchronous.
		void this.tier2Handle?.close();
		void shutdownSidecarHost();
		this.debug?.info('lifecycle', 'unloaded', 'Crosswalker plugin unloaded');
	}

	/**
	 * v0.1.6 Phase 3: register the crosswalkerPivot custom Bases view per
	 * Settled #2 + Ch 30. Uses the Obsidian 1.10.0+ public registerBasesView
	 * API. If Bases is disabled or the API is unavailable, surfaces a Notice
	 * with a hint to enable Bases in Settings → Core plugins.
	 *
	 * Idempotent: re-registering the same viewId is treated as success by
	 * the api wrapper (per the TaskNotes-precedent error-handling pattern).
	 */
	private registerCrosswalkerPivotView(): void {
		const factory = buildCrosswalkerPivotViewFactory(this);
		const options: () => CrosswalkerBasesViewOption[] = () => [
			{
				type: 'property',
				key: 'rowsBy',
				displayName: 'Rows by',
				placeholder: 'e.g. subject_id, control_id, framework',
				filter: (prop) => prop.startsWith('note.') || !prop.includes('.'),
			},
			{
				type: 'property',
				key: 'colsBy',
				displayName: 'Cols by',
				placeholder: 'e.g. object_id, target_framework',
				filter: (prop) => prop.startsWith('note.') || !prop.includes('.'),
			},
			{
				type: 'dropdown',
				key: 'cellOp',
				displayName: 'Cell aggregation',
				options: ['count', 'count_distinct', 'sum', 'avg', 'min', 'max', 'first', 'last'],
				default: 'count',
			},
			{
				type: 'property',
				key: 'cellOf',
				displayName: 'Cell value (for non-count ops)',
				placeholder: 'e.g. match_confidence',
				filter: (prop) => prop.startsWith('note.') || !prop.includes('.'),
			},
			{
				type: 'dropdown',
				key: 'empty',
				displayName: 'Empty cells',
				options: ['gap', 'blank', 'zero'],
				default: 'gap',
			},
			{
				type: 'toggle',
				key: 'heatmap',
				displayName: 'Heatmap shading',
				default: false,
			},
			{
				type: 'dropdown',
				key: 'rowSort',
				displayName: 'Row sort',
				options: ['asc', 'desc', 'none'],
				default: 'asc',
			},
			{
				type: 'dropdown',
				key: 'colSort',
				displayName: 'Col sort',
				options: ['asc', 'desc', 'none'],
				default: 'asc',
			},
		];

		const result = registerCrosswalkerBasesView(this, 'crosswalker-pivot', {
			name: 'Crosswalker pivot',
			icon: 'table',
			factory,
			options,
		});

		if (!result.success) {
			this.debug?.warn('view', 'register-pivot-failed', 'crosswalkerPivot Bases view registration failed', { reason: result.reason });
			if (result.reason === 'no-public-api') {
				new Notice(
					'Crosswalker: pivot view requires Obsidian 1.10.0 or later. Update Obsidian to use the pivot view; other features still work.',
					12000,
				);
			} else if (result.reason === 'bases-disabled') {
				const enabled = isBasesPluginAvailable(this.app);
				new Notice(
					enabled
						? 'Crosswalker: Bases view registration returned false. Try restarting Obsidian. The plugin still works without it.'
						: 'Crosswalker: enable the Bases core plugin (Settings → Core plugins → Bases) to use the pivot view. Other features still work.',
					12000,
				);
			} else if (result.reason === 'error') {
				new Notice(`Crosswalker: pivot view registration error: ${result.error?.message ?? 'unknown'}`);
			}
		}
		// Bind the factory to the Component lifecycle so onunload cleans it up
		// (the factory itself just constructs Component instances; Bases owns
		// their lifecycle. Crosswalker's onunload doesn't need to unregister
		// the view — Obsidian unloads the plugin and tears down everything.)
		void factory;
	}

	async loadSettings() {
		const loaded = (await this.loadData()) as Partial<CrosswalkerSettings> | null | undefined;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, loaded);
		this.settings.stacks = normalizeStacks(this.settings.stacks);
		this.settings.stackRuns = normalizeStackRuns(this.settings.stackRuns, this.settings.stacks);
		this.settings.recipeRuns = normalizeRecipeRuns(this.settings.recipeRuns);
		// Entries a newer build wrote stay on disk across this build's saves.
		this.settingsCarry = carrySettings(loaded, this.settings);
		// A hand-edited or future value must not reach an import as an unknown form.
		if (!(MAPPING_FORMS as readonly string[]).includes(this.settings.defaultMappingForm)) this.settings.defaultMappingForm = 'notes';
		// Keep SSSOM export strictly opt-in even if data.json has a non-boolean value.
		this.settings.enableSssomExport = this.settings.enableSssomExport === true;
		// Keep audit/signing controls strictly opt-in (Gate 3 D8).
		this.settings.enableGitAuditSummary = this.settings.enableGitAuditSummary === true;
		this.settings.enablePackageSigning = this.settings.enablePackageSigning === true;
		this.settings.auditSigningKeySource = this.settings.auditSigningKeySource === 'per-operation' && this.settings.enablePackageSigning
			? 'per-operation'
			: 'disabled';
		// Synchronize logLevel and legacy debugLogLevel (default 'info').
		const validLevels: readonly DebugLevel[] = ['error', 'warn', 'info', 'trace'];
		const resolvedLevel: DebugLevel =
			loaded?.logLevel && validLevels.includes(loaded.logLevel)
				? loaded.logLevel
				: loaded?.debugLogLevel && validLevels.includes(loaded.debugLogLevel)
					? loaded.debugLogLevel
					: 'info';
		this.settings.logLevel = resolvedLevel;
		this.settings.debugLogLevel = resolvedLevel;
	}

	async saveSettings() {
		// Turning automatic indexing off ends any armed recovery right away.
		if (!this.settings.enableTier2Projection) this.disarmTier2ProjectionRecovery();
		const data = withCarriedSettings(this.settings, this.settingsCarry);
		// Snapshot before awaiting I/O. Later saves must not restore superseded records.
		const nextCarry = carrySettings(data, this.settings);
		await this.saveData(data);
		this.settingsCarry = nextCarry;
	}
}
