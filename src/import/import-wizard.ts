import { headerHint } from './parsers/table-peek';
import { folderColumns, groupColumns, newSpreadsheetRule, repeatExample, spreadsheetIdentity, spreadsheetRows } from '../source/spreadsheet';
import { plural } from '../utils/plural';
import { injectiveDeclaredIdLocalPart } from '../generation/curie';
import { columnNamesRow, findIdentityHeader, identityColumnValue, identityColumnProblem, refusedRowLine, type RefusedRow } from '../generation/identity-column';
import { identityColumnChoices, statesIdentityItself, suggestIdentityColumn, type IdentityColumnSuggestion } from './identity-column-choice';
import { suggestTrackingColumns } from './tracking-column-choice';
import { recordableTrackingColumns, trackedHeaders } from '../generation/tracking-columns';
import {
	AFFECTED_CONTROLS_DISPLAY_LIMIT, AFFECTED_CONTROLS_HEADING, affectedGuidance, affectedSummaryText, withdrawnControlsText, withdrawnSummaryText,
	columnsUnclearText, trackingChangeText, unreadLinksText, type ApprovalChanges,
} from '../generation/approval-changes';
import { ColumnPicker } from '../ui/column-picker';
import { App, Modal, Scope, Setting, Notice, normalizePath, setIcon, TFile, TFolder } from 'obsidian';
import CrosswalkerPlugin from '../main';
import { ParsedData, ImportRecipe, ColumnInfo, SavedConfig, HierarchyMapping, isEagerRows, type GenerationConflict } from '../types/config';
import { parseCSVFile, analyzeColumns, shouldUseStreaming, ParseProgress } from './parsers/csv-parser';
import { parseXLSXFile, listXLSXSheets, peekXLSXBytes } from './parsers/xlsx-parser';
import { parseJSONFile, suggestIterators, JsonStructure } from './parsers/json-parser';
import {
	render,
	renderTemplate,
	RenderError,
	summarizeRenderNotes,
	type RenderReport,
	type PreviewRowNotes,
	type Recipe,
} from '../render';
import { legacyConfigToRecipe, IDENTITY_SENTINELS, LEGACY_ONTOLOGY_SENTINEL } from '../generation/legacy-recipe-shim';
import { capConflictLines, conflictCountText, conflictLine } from '../generation/managed-body';
import {
	formatControlLabel,
	LEFT_CONTROLS_DISPLAY_LIMIT,
	leftControlDoubtText,
	leftControlMultipleText,
	leftControlNoneText,
	leftControlReasonText,
	leftControlsIntro,
	leftControlsNotCheckedText,
	leftControlsSummaryText,
	type LeftControlEntry,
	otherLeftSections,
	type OtherLeftNotes,
} from '../generation/left-controls';
import {
	SKIPPED_CHANGES_DISPLAY_LIMIT,
	skippedChangedSummaryText,
	skippedChangeSections,
	skippedChangesNoticeText,
	skippedDetailsOnlySummaryText,
	skippedUncomparableSummaryText,
	type SkippedChanges,
} from '../generation/skipped-changes';
import { shorthandToSourceExpression } from '../source';
import { findMatchingConfigs, ConfigMatch } from '../config/config-manager';
import { ConfigBrowserModal } from '../config/config-browser-modal';
import { VaultImportFilePicker } from '../ui/vault-file-picker';
import { renderPresetGuide } from './import-preset-guide';
import {
	candidateRunIdentities,
	curiePrefixFor,
	candidateSourceRows,
	releaseIdentityPlanningSource,
	resolveRunOntology,
	generateNotes,
	buildConfigFromWizardState,
	resolveWizardPropertyKeys,
	levelPropertyKeys,
	deriveIdSplitTemplates,
	estimateOutput,
	formatYamlKey,
	formatYamlValue,
	slugifyForCurie,
	GenerationOptions
} from '../generation/generation-engine';
import {
	autoDraftName,
	columnConfigsToDict,
	dictToColumnConfigs,
	newDraftId,
	relativeTime,
	resolveDraftSource,
	type WizardDraft,
} from './draft-store';
import { readImportSetRecipe } from './import-set-recipes';
import { recipeStampOf } from '../export/recipe-for-note';
import { defaultPropertyKey } from './property-key';
import { columnDisplay, columnSamples } from './column-display';
import { MappingWorkbench, renderProvenanceBadge, type ColumnDest } from './workbench';
import type { ImportMapping, Enrichment } from './mapping/types';
import type { CrosswalkerImportRecipe } from '../types/generated/recipe';
import type { RecipeDocument, RecipeDocumentOrigin } from './recipe-document';
import { buildShapeMapRecap, deriveDestinationDefault, preferredParentNote, detectWaypointPlugin, type Provenance } from './mapping/view-model';
import { explainRecipeError } from './mapping/diagnostics';
import { computePlan } from './mapping/plan';
import { outputRootPath, normalizeFolderSetting, evidenceJunctionFolder } from '../settings/folder-settings';
import { deriveFacetMemberships } from './mapping/facets';
import {
	recipeChoiceLabel,
	bestRecognizedRecipe,
	findRecognizedRecipes,
	libraryRegistryEntry,
	summarizeRecipeShapes,
	RECIPE_REGISTRY,
	type RecipeMatch,
	type RecipeRegistryEntry,
} from './recipe-registry';
import { libraryRecognitionEntries, listLibrary, loadForImport } from './recipe-library';
import { RecipeLibraryModal, SaveRecipeModal, obsidianRecipeLibraryFiles } from './recipe-library-modal';
import { discoverIdentityClaims, identityOverlappingSets, newSetIdentitySummary, discoverImportSets, newSetSchemeFrom, settleVaultIndex, type DiscoveredImportSet, type ImportSetOption } from '../generation/import-set';
import { suggestWorkbookBinding, type WorkbookSuggestion } from './workbook-suggestion';
import { refreshRecipeProblem } from './stack/stack-model';
import {
	RECIPE_CHANGED_LINE,
	pruneRecipeRuns,
	STALE_SET_MESSAGE,
	STALE_SET_NEXT_HINT,
	STALE_SET_OPTION,
	START_NEW_IMPORT_LABEL,
	chooseFileLine,
	readyToRefreshLine,
	refreshingLine,
	notesPhrase,
	runAgainLeadLine,
	runSetDisplayName,
	normalizeRecipeRuns,
	recipeChangedSinceRun,
	recipeRunDigest,
	sourceRunStatus,
	sourceStatusLine,
	upsertRecipeRun,
	type RecipeRunRecord,
} from './recipe-runs';
import { computeRecipeHash, computeSourceByteDigest } from '../generation/hash';
import { ExecutionRecorder } from '../audit/execution';
import type { ExecutionStatus, ImportSetId } from '../audit/contracts';

/**
 * Curated per-import root for a recognized recipe (spec §7m), or `null` when the
 * registry has nothing more specific than its generic fallback and the
 * destination should be derived from the source file name instead.
 *
 * This used to return the plugin-wide default output path verbatim whenever it
 * was non-empty, which threw the curated folder away AND flattened the import
 * into the shared root. The global default is the PARENT, not the destination:
 * a curated `Frameworks/NIST CSF 2.0` under a global root of `Ontologies`
 * becomes `Ontologies/NIST CSF 2.0`. The curated leading segment is the
 * registry's stand-in for whatever root the user actually configured, so it is
 * replaced rather than nested (which would read `Ontologies/Frameworks/...`).
 *
 * Crosswalk-edge and junction-note recipes are NOT ontology output: their
 * homes sit deliberately outside the ontology root and are never re-parented
 * under it, because that would relocate the mapping and evidence surfaces that
 * read them. A crosswalk-edge home (`_crosswalker/mappings`) is used verbatim.
 * A junction-note home is the user's evidence link folder setting
 * (`evidenceFolder`, already normalized by `evidenceJunctionFolder`), which
 * defaults to the same curated `Evidence/Junctions`. That keeps bulk evidence
 * imports and the single-link command writing to one folder. When no
 * `evidenceFolder` is passed (the CLI has no plugin settings) the curated
 * folder is used verbatim.
 */
export function refreshRootProblem(set: Pick<DiscoveredImportSet, 'root'> | null | undefined): string | null {
	if (!set || set.root) return null;
	return 'Crosswalker cannot tell where this framework lives. Its notes are spread across more than one folder. Import it as a new set, or move its notes into one folder first.';
}

export function recognizedDestination(
	entry: RecipeRegistryEntry,
	globalDefault: string,
	evidenceFolder?: string,
): string | null {
	if (entry.routingKind === 'junction-note' && evidenceFolder !== undefined) return evidenceFolder;
	const suggested = (entry.suggestedFolder ?? '').trim().replace(/^\/+|\/+$/g, '');
	if (!suggested) return null;
	if (entry.routingKind !== 'concept') return suggested;
	const tail = suggested.split('/').filter(Boolean).slice(1);
	// A single-segment suggestion is the registry's generic fallback ("Frameworks"),
	// not a per-import root. Derive from the source file name instead.
	if (tail.length === 0) return null;
	// AM-53, extended (2026-09-04). THROUGH THE ONE NORMALIZATION, for the same
	// reason `deriveDestinationDefault` is: what this composes is shown to the user
	// as the destination they accept, and a second spelling of the normalization made
	// the shown string and the written string differ.
	const root = normalizeFolderSetting(globalDefault ?? '') || 'Frameworks';
	return `${root}/${tail.join('/')}`;
}

/**
 * Where an import lands when the user has not chosen a destination: the curated
 * per-import root if a recognized recipe supplies one, otherwise
 * `<global output path>/<source basename>`. Either way the import gets its OWN
 * root inside the global path, so two unrelated sources never share a folder and
 * cannot be mistaken for each other's import set (owner rule, 2026-07-11).
 */
export function resolveDestinationDefault(
	globalDefault: string,
	sourceFileName: string | null | undefined,
	curated: RecipeRegistryEntry | null | undefined,
	evidenceFolder?: string,
): string {
	const curatedRoot = curated ? recognizedDestination(curated, globalDefault, evidenceFolder) : null;
	return curatedRoot ?? deriveDestinationDefault(globalDefault, sourceFileName);
}

/**
 * The `autoApplyExactMatch` gate (settings § Suggestions, "Skip the
 * recognized-source card on exact matches"): true only when the setting is on
 * AND the match is a perfect (100%) score. Anything below 100 always shows
 * the trust card regardless of the setting — this only decides whether the
 * card itself is skipped straight to the review screen; review stays
 * mandatory either way (never straight to generate). Pure so the gate is
 * unit-testable without mounting the wizard.
 */
export function shouldAutoApplyRecognizedMatch(autoApplyExactMatch: boolean, score: number, entry?: Pick<RecipeRegistryEntry, 'supersededBy'>): boolean {
	return autoApplyExactMatch && score === 100 && !entry?.supersededBy;
}

/** Same-ontology notice only: discovery never chooses a refresh target. */
export function existingFrameworkNotice(entry: Pick<RecipeRegistryEntry, 'id' | 'ontology'>, sets: readonly Pick<DiscoveredImportSet, 'ontology'>[]): string | null {
	return entry.id.endsWith('-linked') && sets.some((set) => set.ontology === entry.ontology)
		? 'This framework is already in your vault. Importing again creates a second set; existing mappings keep pointing at the first one.'
		: null;
}

/**
 * Honest, gated application of a recognized recipe's `recommendedEnrichment`
 * hint (recipe-registry's "CURATED DEFAULTS" doc comment). A hint is only
 * turned on when the recipe's OWN recipe JSON already emits the mechanism the
 * hint depends on: children lists need an existing parent wikilink (a `links`
 * shape) or an implied folder concept, facet hub notes need an existing `also_emit.tags` destination (a
 * `tags` shape) — reusing `summarizeRecipeShapes`'s shape detection so this
 * stays in lockstep with what the recipe can actually back up. Never flips on
 * a Pass 1.5 mechanism the recipe doesn't already feed. Returns undefined when
 * nothing is live (including explicitly declared level hubs), so an inert recipe's regions stay byte-identical.
 */
export function honestEnrichment(entry: RecipeRegistryEntry): Enrichment | undefined {
	const shapes = summarizeRecipeShapes(entry);
	const hint = entry.recommendedEnrichment;
	const impliedLevel = entry.recipe.target.layout?.some((level) => level.mechanism === 'folder' && level.implied_concept);
	const levelHubsLive = hint.levelHubs && entry.recipe.target.enrichment?.level_hubs === 'notes';
	// Folder indexes also supply parents without promoting folder levels to concepts.
	const childrenLive = hint.childrenLists && (shapes.includes('links') || impliedLevel || (levelHubsLive && shapes.includes('folders')));
	const facetLive = hint.facetNotes === 'notes' && shapes.includes('tags');
	if (!childrenLive && !facetLive && !levelHubsLive) return undefined;
	const out: Enrichment = {};
	if (entry.recipe.target.enrichment?.facet_source) out.facet_source = entry.recipe.target.enrichment.facet_source;
	if (childrenLive) out.children_lists = true;
	if (facetLive) out.facet_notes = 'notes';
	if (levelHubsLive) out.level_hubs = 'notes';
	return out;
}

/** A picker comparison label must never become a saved library title. */
export function recipeSaveDefaultName(
	document: Pick<RecipeDocument, 'origin' | 'original'>, entry: Pick<RecipeRegistryEntry, 'label'> | undefined,
	sourceFileName: string | undefined,
): string {
	const title = document.origin === 'fresh' || document.origin === 'legacy'
		? undefined : document.original.metadata?.title ?? entry?.label;
	return title ?? (sourceFileName ?? '').replace(/\.[^.]+$/, '');
}

/**
 * A host provides the DOM surface the import flow renders into and decides
 * what "done" means. The modal host closes the modal; the workspace-view
 * host resets the view back to its launchpad (spec §7n — the flow moves
 * into the workspace tab; the modal remains a thin back-compat wrapper).
 */
export interface PrefillBinding {
	sheet: string | null;
	headerRow: number;
	iterator: string | null;
}

export interface ImportFlowHost {
	/** The element the flow renders into. Read once at construction; the
	 *  flow owns clearing/rebuilding its own children on every re-render. */
	containerEl: HTMLElement;
	/** Called when the flow reaches a terminal "done" action (generation
	 *  success, the results screen's Close button). */
	close: () => void;
	/**
	 * Optional host-level Escape registration. Modal hosts use their Obsidian
	 * Scope so a transient workbench surface can consume Escape before the
	 * modal's own close handler. The callback returns true only when handled.
	 */
	registerEscapeHandler?: (handler: () => boolean) => void;
	/**
	 * When set, every step's nav bar shows a persistent quiet exit button with
	 * this label that calls close(). The view host needs it: without an exit,
	 * the flow takes over the tab with no way back to the workspace home
	 * (found in the owner's first in-tab test). The modal host omits it, since
	 * the modal already has its own close affordance.
	 */
	exitLabel?: string;
}

/**
 * Import Flow — the full multi-step (soon: multi-zone) import experience.
 *
 * Multi-step wizard for importing structured data:
 * Step 1: Select source file
 * Step 2: Configure columns (hierarchy, frontmatter, links)
 * Step 3: Preview output
 * Step 4: Generate
 *
 * Host-agnostic (spec §7n): renders into whatever `ImportFlowHost` provides —
 * a modal's contentEl, or a pane inside the Crosswalker workspace view. See
 * `ImportWizardModal` below for the thin modal wrapper, and
 * `src/views/workspace-view.ts` for the in-view host.
 */
export class ImportFlow {
	app: App;
	plugin: CrosswalkerPlugin;
	host: ImportFlowHost;
	currentStep: number = 1;
	totalSteps: number = 4;
	/** Seed the flow to lead with a specific recognized recipe (the "Import
	 *  again" affordance from the workspace view's installed-ontologies list,
	 *  spec §7n item 3). Consumed once, on the first parsed file. */
	presetRecipeId: string | null = null;
	/** A saved or built-in recipe the user chose by hand (the recipe library's
	 *  "Use for import", or Step 1 "Use a saved recipe"). Applied once a source
	 *  is parsed. A deliberate choice, so it goes straight to review. */
	presetLibraryRecipeId: string | null = null;
	/** Display name of `presetLibraryRecipeId`, for the Step 1 hint line. */
	private presetLibraryRecipeName: string | null = null;
	/** Name of the recipe this session just saved, shown on the footer button
	 *  until the next edit. */
	private savedRecipeName: string | null = null;
	/** Saved recipes as recognition candidates, refreshed before each recognition pass. */
	private libraryRecognition: RecipeRegistryEntry[] = [];
	/** Row selection handed off by the stack; never written into a bundled recipe. */
	presetSourceWhere: string | null = null;
	/** A vault file to pre-select on open (the file-explorer context-menu entry
	 *  point, "Import into vault with Crosswalker"). Consumed once in `onOpen`:
	 *  re-parsed automatically and the flow jumps straight to Step 2. */
	pendingPrefill: TFile | null = null;
	pendingPrefillBinding: PrefillBinding | null = null;
	/**
	 * Run again (recipe library slice 2). The run record the user clicked. The
	 * click IS the import set choice, so it is reapplied whenever a new source
	 * resets the choice, until the user picks another set on review.
	 */
	private runAgain: RecipeRunRecord | null = null;
	private runAgainSetOverridden = false;
	/**
	 * What the Run again click knew, for the Step 1 lead: the recipe's name
	 * (kept apart from `presetLibraryRecipeName`, which is consumed once the
	 * recipe is applied) and the set's readable name and size, so Step 1 names
	 * the set without a vault scan.
	 */
	private runAgainContext: { recipeName: string; setName: string; noteCount?: number } | null = null;
	/**
	 * Run again only: the whole-file byte digest of the file just picked on
	 * Step 1, before any parse. Same function the parsers use, so it equals the
	 * parsed `sourceByteDigest`. Lets Step 1 say "matches" or "changed" at once.
	 */
	private pickedSourceDigest: string | null = null;
	/** Facts of the last successful generation, so "Save as recipe" on the
	 *  results screen can record the run under the new recipe id. */
	private lastRunFacts: Omit<RecipeRunRecord, 'recipeId' | 'recipeDocumentDigest'> | null = null;

	// Wizard state
	sourceFile: File | null = null;
	sourceType: 'csv' | 'xlsx' | 'json' | null = null;
	selectedSheet: string | null = null;
	availableSheets: string[] = [];
	xlsxHeaderRow: number = 0;
	sheetSuggestion: (WorkbookSuggestion & { overridden: boolean }) | null = null;
	jsonIterator: string = '';
	jsonNest: string | null = null;
	jsonWhere: string = '';
	/** Detected structure of a selected JSON file (drives the record picker). */
	jsonStructure: JsonStructure | null = null;
	/** Step-2 column search filter (UX for very wide sources — SCF has 369 columns). */
	columnFilter: string = '';
	/** Step-2: reveal the collapsed default-role tail when a source is very wide. */
	showAllColumns: boolean = false;
	/** Columns whose roles were auto-suggested by heuristics (shown with a ✨ badge). */
	suggestedColumns: Set<string> = new Set();
	smartDefaultsApplied: boolean = false;
	parsedData: ParsedData | null = null;
	columnInfos: ColumnInfo[] = [];
	config: Partial<ImportRecipe> = {};

	// Column configuration state (captured from Step 2)
	columnConfigs: Map<string, { useAs: string; outputKey: string; folderTemplates?: string[] }> = new Map();

	/**
	 * The column a new import of the user's own list recognizes its controls by,
	 * or null for the note name. Suggested after every parse; a choice the user
	 * made is kept for as long as the source still has that column.
	 */
	private identityColumn: string | null = null;
	private identityColumnChosen = false;
	private identitySuggestion: IdentityColumnSuggestion | null = null;

	/** The columns a new import records as tracking details. Suggested and kept the same way. */
	private spreadsheet: ParsedData | null = null;
	private fillDown: string[] = [];
	private repeatBox?: HTMLElement;
	private trackingColumns: string[] = [];
	private trackingColumnsChosen = false;
	private trackingSuggestion: string[] = [];
	private trackingChoiceEl: HTMLElement | null = null;

	/** Shape workbench (beta). Created lazily in Step 2 when the setting is on;
	 *  persists across step navigation. Null in classic column-mapping mode. */
	workbench: MappingWorkbench | null = null;

	/** A persisted workbench mapping awaiting rehydration into a freshly-built
	 *  workbench (draft resume, spec §7i). Consumed once by renderStep2_Workbench,
	 *  then cleared so later rebuilds re-instantiate from detections. */
	private pendingWorkbenchMapping: ImportMapping | null = null;
	/** Canonical preservation authority paired with a resumed workbench mapping. */
	private pendingWorkbenchRecipe: CrosswalkerImportRecipe | null = null;
	private pendingWorkbenchRecipeOrigin: RecipeDocumentOrigin | null = null;
	/** M8: persisted "all columns" destination table awaiting rehydration,
	 *  alongside `pendingWorkbenchMapping` — consumed together, once, by
	 *  `renderStep2_Workbench`. */
	private pendingColumnDests: Record<string, ColumnDest> | null = null;
	/** M8: persisted dismissed evidence-card keys awaiting rehydration,
	 *  alongside `pendingWorkbenchMapping`. */
	private pendingDismissed: string[] | null = null;

	/** A confidently-recognized bundled recipe for this source (spec §7m), or null. */
	private recognizedMatch: RecipeMatch | null = null;
	/** The user chose "Start from scratch" over the recognized-source card this session. */
	private recognizedDismissed: boolean = false;
	/**
	 * A recognized recipe was chosen (Import / Customize), so the workbench drives
	 * generation even when the beta workbench setting is off — the vetted recipe IS
	 * the same recipe/render pipeline, just fronted by trust (spec §7m).
	 */
	private recognizedFastPath: boolean = false;
	/** The recipe-seeded workbench mapping was edited after the recognized seed. */
	private recognizedEdited: boolean = false;

	/** Step-3 destination breadcrumb is in inline-edit mode (spec §7j #2). */
	private destEditing: boolean = false;
	/** The step-2 workbench one-line hint has been dismissed for the session (spec §7j #5). */
	private workbenchHintDismissed: boolean = false;
	/** Import-set choice belongs to one destination; changing the path resets it. */
	private importSetChoice: ImportSetOption | null = null;

	// Output settings (captured from Step 4)
	outputPath: string = '';
	/**
	 * The user CHOSE the destination (typed it), as opposed to the wizard having
	 * filled it in. The per-import root default gates on this recorded intent and
	 * never on `outputPath` being empty: the constructor used to seed `outputPath`
	 * from `settings.defaultOutputPath`, which ships non-empty, so an emptiness
	 * test could never fire and the per-import root rule (owner, 2026-07-11) never
	 * ran once. Emptiness is a property of the value; only a flag records intent.
	 */
	private destinationEdited: boolean = false;
	/**
	 * Curated per-import root from the recognized recipe driving this session
	 * (`recognizedDestination`), or null when nothing was recognized. Held as the
	 * resolved string so a draft can carry it across a resume.
	 */
	private curatedDestination: string | null = null;
	/**
	 * Every import set in the VAULT, discovered once on entering step 3.
	 *
	 * Whole-vault, not destination-scoped, because "which set owns this source"
	 * cannot be asked by naming a destination without assuming the answer — and
	 * because the destination-scoped question answered "the one set that happens
	 * to sit in this folder", which is how a second framework was attributed to
	 * the first. Cached because `currentOutputPath()` reads it and is called ~16
	 * times per render, and because it must stay synchronous.
	 *
	 * AM-10. TRI-STATE, and the third state is not the empty one.
	 *   - a list (possibly empty): discovery ran, and this is what the vault holds
	 *   - null: discovery has not run, or could not run
	 *
	 * Failure mode prevented: `?? []` reading "we have not looked yet" as "there is
	 * nothing there". The review screen then draws no ownership control while the
	 * vault holds three sets, which is a lie the user acts on, and the generation
	 * path proceeds on a picture it never took. Same rule as the metadata cache:
	 * absent-because-pending is never absent-because-none.
	 *
	 * Every reader either awaits `prepareStep3` first or fails closed on null. A
	 * flow constructed with no vault at all is NOT null: `prepareStep3` records an
	 * empty list there, because "there is no vault" is itself a complete answer.
	 */
	private discoveredSets: DiscoveredImportSet[] | null = null;
	/** Discovery threw (malformed provenance somewhere). Shown, not swallowed. */
	private setDiscoveryError: string | null = null;
	/** Obsidian had not finished indexing when step 3 was entered (A-4). */
	private indexingBlocked: string | null = null;
	/**
	 * A-4 / AM-10. The one wording for "the vault has not been read yet", so the
	 * cold-cache refusal and the not-yet-discovered refusal cannot drift into two
	 * different explanations of the same state.
	 */
	private static readonly STILL_INDEXING = 'Obsidian is still indexing your vault. Wait a moment and open the import again.';
	/** Source state step-3 preparation last SETTLED for, so the vault scan runs once. */
	private step3Signature: string | null = null;
	/**
	 * Source state last seen at step-3 entry, kept separately from the settled
	 * marker: a cold-cache refusal clears the settled marker so the next entry
	 * retries, and that retry must not read as "the user picked a different file"
	 * and throw away an ownership choice they already made.
	 */
	private step3SourceSignature: string | null = null;
	private step3InFlight = false;
	overwriteMode: 'skip' | 'replace' | 'error' = 'skip';
	frameworkId: string = '';

	// Parsing state
	isParsing: boolean = false;
	parseProgress: ParseProgress | null = null;
	parseError: string | null = null;

	// Generation state
	isGenerating: boolean = false;
	generationProgress: { current: number; total: number; message: string } | null = null;
	/** Live refs to the Step-4 progress DOM, so onProgress updates in place
	 *  instead of re-rendering the whole modal every batch. */
	progressEls: { pct: HTMLElement; fill: HTMLElement; count: HTMLElement } | null = null;

	// Config matching state
	configMatches: ConfigMatch[] = [];
	appliedConfig: SavedConfig | null = null;
	configWarnings: string[] = [];

	// Draft session state (Phase 3.6). draftId is assigned at first auto-save
	// (or at the start of a resumed session). Persists across re-renders so a
	// single in-progress wizard maps to a single draft file.
	private draftId: string | null = null;
	private draftSaveTimer: ReturnType<typeof setTimeout> | null = null;
	private skipDraftDeleteOnClose: boolean = false;
	// Drafts visible in Step 1's "Drafts from previous sessions" section.
	// Populated on wizard open; refreshed after delete actions.
	private availableDrafts: WizardDraft[] = [];

	constructor(app: App, plugin: CrosswalkerPlugin, host: ImportFlowHost) {
		this.app = app;
		this.plugin = plugin;
		this.host = host;
		// Register once for hosts whose keyboard lifecycle sits above the rendered
		// DOM. The workspace host omits this and uses the workbench-local fallback.
		host.registerEscapeHandler?.(() => this.closeWorkbenchTransient());
		// `outputPath` deliberately stays empty until the user types one. Seeding it
		// from settings here is what made the destination look "chosen" to every
		// downstream check. The effective path comes from `currentOutputPath()`.
	}

	/** Consume Escape only while Step 2 is showing an open workbench surface. */
	private closeWorkbenchTransient(): boolean {
		return this.currentStep === 2 && (this.workbench?.closeTransientUi() ?? false);
	}

	onOpen() {
		// Phase 3.6c (revised 2026-05-15): load any existing drafts upfront so
		// Step 1 can render them as an always-visible section. No stacked
		// modal — drafts surface inline, with an empty state when none exist.
		void this.loadAvailableDrafts().then(async () => {
			await this.consumePendingPrefill();
			this.renderStep();
		});
	}

	/**
	 * Open the flow as "Run again": the recipe preset, the recorded write policy
	 * and source settings prefilled, and the recorded import set chosen. Only the
	 * source file is asked for.
	 */
	startRunAgain(run: RecipeRunRecord, recipeName: string, set?: { name: string; noteCount?: number }): void {
		this.runAgain = run;
		this.runAgainSetOverridden = false;
		this.runAgainContext = { recipeName, setName: set?.name ?? 'the set from the last run', noteCount: set?.noteCount };
		this.presetLibraryRecipeId = run.recipeId;
		this.presetLibraryRecipeName = recipeName;
		this.overwriteMode = run.overwriteMode;
	}

	/**
	 * Leave Run again mode completely: the set choice the click made, the write
	 * policy it prefilled, and the recipe it chose all go, so nothing from the
	 * old run can refresh a set the user did not pick again (chosen, never
	 * guessed). A recipe the run already applied to a parsed file goes too, so
	 * Next starts a fresh import of the same file.
	 */
	private exitRunAgain(): void {
		const applied = this.runAgain !== null && this.workbench?.getRecipeDocument().original.recipe === this.runAgain.recipeId;
		this.runAgain = null;
		this.runAgainSetOverridden = false;
		this.runAgainContext = null;
		this.pickedSourceDigest = null;
		this.importSetChoice = null;
		this.presetLibraryRecipeId = null;
		this.presetLibraryRecipeName = null;
		this.overwriteMode = 'skip';
		if (applied) this.invalidateParse();
	}

	/** A readable name for a discovered set, the same one the library card uses. */
	private setDisplayName(set: DiscoveredImportSet): string {
		return runSetDisplayName(set, outputRootPath(this.plugin.settings));
	}

	/**
	 * Reapply the recorded sheet, header row and record list after a new source
	 * reset them. A sheet the new workbook does not have is dropped, so the
	 * normal sheet suggestion runs instead of a parse that cannot succeed.
	 */
	private applyRunAgainBinding(): void {
		const source = this.runAgain?.source;
		if (!source) return;
		if (this.sourceType === 'csv') this.xlsxHeaderRow = source.headerRow ?? 0;
		if (this.sourceType === 'xlsx' && source.sheet !== undefined
			&& (this.availableSheets.length === 0 || this.availableSheets.includes(source.sheet))) {
			this.selectedSheet = source.sheet;
			this.xlsxHeaderRow = source.headerRow ?? 0;
			this.sheetSuggestion = null;
		}
		if (this.sourceType === 'json' && source.iterator !== undefined) {
			const known = this.jsonStructure?.candidates.map((candidate) => candidate.iterator);
			if (!known || known.includes(source.iterator)) this.jsonIterator = source.iterator;
		}
	}

	/** The run-again set was chosen and a settled discovery no longer finds it. */
	private runAgainSetMissing(): boolean {
		const run = this.runAgain;
		const choice = this.importSetChoice;
		if (!run || !choice || typeof choice === 'string' || choice.id !== run.importSetId) return false;
		if (this.discoveredSets === null) return false; // not asked yet is not missing
		return !this.discoveredSets.some((set) => set.id === run.importSetId);
	}

	/** Refresh promises follow the chosen target, not retained source/recipe history. */
	private runAgainTargetsRecordedSet(): boolean {
		const run = this.runAgain;
		if (!run || this.runAgainSetMissing()) return false;
		const choice = this.importSetChoice;
		if (choice === null) return !this.runAgainSetOverridden;
		return typeof choice !== 'string' && choice.id === run.importSetId;
	}

	/** The current recipe revision, when it is the recipe being run again. */
	private runAgainRecipeChanged(): boolean {
		const run = this.runAgain;
		if (!run || !this.workbench) return false;
		const document = this.workbench.getRecipeDocument();
		if (document.original.recipe !== run.recipeId) return false;
		return recipeChangedSinceRun(run, recipeRunDigest(document.original));
	}

	/**
	 * Run again, Step 1 lead (spec 4.2): which recipe runs into which set and
	 * what happens to its notes, then the request for the file.
	 */
	private renderRunAgainLead(container: HTMLElement): void {
		const run = this.runAgain;
		const context = this.runAgainContext;
		if (!run || !context) return;
		const wrap = container.createDiv({ cls: 'crosswalker-run-again-lead' });
		wrap.createEl('p', {
			text: this.runAgainTargetsRecordedSet()
				? runAgainLeadLine(context.recipeName, context.setName, context.noteCount, this.overwriteMode)
				: `Using recipe "${context.recipeName}". Review your chosen import set before generating notes.`,
			cls: 'crosswalker-run-again-lead-line',
		});
		wrap.createEl('p', { text: chooseFileLine(run), cls: 'setting-item-description' });
	}

	/**
	 * Run again status lines (spec 4.2): once a file is picked, whether its
	 * content changed since the last run. Step 1 draws them inside the file
	 * card; review repeats them. A different file name is never a warning:
	 * identity is the content.
	 */
	private renderRunAgainStatus(container: HTMLElement): void {
		const run = this.runAgain;
		if (!run) return;
		const wrap = container.createDiv({ cls: 'crosswalker-run-again-status' });
		const recipeChanged = this.runAgainRecipeChanged();
		const currentDigest = this.parsedData?.sourceByteDigest ?? this.pickedSourceDigest;
		if (currentDigest) {
			const status = sourceRunStatus(run, currentDigest);
			const line = sourceStatusLine(run, status, this.sourceType === 'xlsx', recipeChanged, this.runAgainSetName(), this.overwriteMode, this.runAgainTargetsRecordedSet());
			if (line) wrap.createEl('p', { text: line, cls: `setting-item-description crosswalker-run-again-${status}` });
		}
		if (recipeChanged) wrap.createEl('p', { text: RECIPE_CHANGED_LINE, cls: 'setting-item-description crosswalker-run-again-recipe-changed' });
		if (!wrap.childElementCount) wrap.remove();
	}

	/** The run-again set's readable name: discovered when known, else what the click knew. */
	private runAgainSetName(): string | null {
		const run = this.runAgain;
		if (!run) return null;
		const set = this.discoveredSets?.find((candidate) => candidate.id === run.importSetId);
		return set ? this.setDisplayName(set) : this.runAgainContext?.setName ?? null;
	}

	/**
	 * Section 3. After a successful generation with a saved or built-in recipe,
	 * remember the run so the library card can offer Run again. Fresh mappings
	 * are remembered too, so "Save as recipe" on the results screen can record
	 * the run under the new recipe. Never throws: a run that wrote notes is not
	 * undone by a settings write that failed.
	 */
	private async recordRecipeRun(importSetId: string | undefined, overwriteMode: RecipeRunRecord['overwriteMode']): Promise<void> {
		this.lastRunFacts = null;
		try {
			if (!importSetId || !this.workbench || !this.parsedData || !this.sourceFile) return;
			const source: RecipeRunRecord['source'] = { name: this.sourceFile.name };
			if (this.parsedData.sourceByteDigest) source.digest = this.parsedData.sourceByteDigest;
			if (this.sourceType === 'csv' && this.xlsxHeaderRow) source.headerRow = this.xlsxHeaderRow;
			if (this.sourceType === 'xlsx' && this.selectedSheet !== null) {
				source.sheet = this.selectedSheet;
				source.headerRow = this.xlsxHeaderRow;
			}
			if (this.sourceType === 'json' && this.jsonIterator) source.iterator = this.jsonIterator;
			const facts = { importSetId, source, overwriteMode, finishedAt: new Date().toISOString(), sourceCopy: 'none' as const };
			this.lastRunFacts = facts;
			const document = this.workbench.getRecipeDocument();
			if (document.origin !== 'user' && document.origin !== 'bundled') return;
			const digest = recipeRunDigest(document.original);
			if (!digest || !document.original.recipe) return;
			await this.saveRecipeRun({ recipeId: document.original.recipe, recipeDocumentDigest: digest, ...facts });
			if (this.runAgain?.recipeId === document.original.recipe) this.runAgain = null;
		} catch (error) {
			this.plugin.debug.warn('wizard', 'recipe-run-record-failed', 'Could not remember this recipe run', { error: String(error) });
		}
	}

	/** Upsert one record and prune records whose set is gone (R3: only from a settled discovery). */
	private async saveRecipeRun(record: RecipeRunRecord): Promise<void> {
		let runs = upsertRecipeRun(normalizeRecipeRuns(this.plugin.settings.recipeRuns), record);
		try {
			if (await settleVaultIndex(this.app) === 0) {
				const live = new Set((await discoverImportSets(this.app, undefined)).map((set) => set.id));
				live.add(record.importSetId); // just written; the index may not show it yet
				runs = pruneRecipeRuns(runs, live);
			}
		} catch {
			// Keep every record when the vault cannot be read: absence is not proven.
		}
		this.plugin.settings.recipeRuns = runs;
		await this.plugin.saveSettings();
	}

	private async consumePendingPrefill(): Promise<void> {
		if (!this.pendingPrefill) return;
		const file = this.pendingPrefill;
		const binding = this.pendingPrefillBinding;
		this.pendingPrefill = null;
		this.pendingPrefillBinding = null;
		const name = file.name.toLowerCase();
		this.sourceType = name.endsWith('.csv') ? 'csv' : name.endsWith('.json') ? 'json' : 'xlsx';
		if (binding) {
			this.selectedSheet = binding.sheet ?? this.selectedSheet;
			this.xlsxHeaderRow = binding.headerRow;
			this.jsonIterator = binding.iterator ?? '';
		}
		const ok = await this.reparseFromVault(file.path, file.name);
		if (ok && this.parsedData?.headerSuggestion) {
			this.renderStep();
			return;
		}
		if (ok && this.presetLibraryRecipeId) {
			await this.applyLibraryPreset();
			return;
		}
		// The file-explorer context menu keeps its established Step-2 shortcut.
		// A scan binding is an offer that must remain visible and editable in Step 1.
		if (ok && binding === null) this.currentStep = 2;
	}

	private async loadAvailableDrafts(): Promise<void> {
		if (!this.plugin.settings.enableDraftSessions) {
			this.availableDrafts = [];
			return;
		}
		try {
			this.availableDrafts = await this.plugin.draftStore.list();
		} catch (err) {
			this.availableDrafts = [];
			this.plugin.debug.warn('drafts', 'list-failed', 'Could not list drafts at wizard open', {
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	/**
	 * Hydrate wizard state from a saved draft (spec §7i).
	 *
	 * When the draft recorded a `sourceFile.vaultPath` and that vault file still
	 * exists, the source is re-read and re-parsed automatically through the normal
	 * Step-1 parse path — `parsedData`/`columnInfos` are restored, detection re-runs
	 * (via the workbench), and the wizard jumps straight to the saved step. Only
	 * when the source was an external OS-picker file (no vault path) or the vault
	 * file is gone do we fall back to bumping the user to Step 1 to re-select it.
	 *
	 * The workbench shape mapping (beta) is rehydrated from `draft.workbenchMapping`
	 * so shape decisions survive the round-trip instead of re-detecting from scratch
	 * — along with the demoted "all columns" table and dismissed-evidence keys
	 * (M8, `draft.workbenchColumnDests`/`workbenchDismissed`).
	 *
	 * B5: also restores `recognizedFastPath`, so a draft saved from the
	 * recognized-recipe fast path resumes back into workbench mode even when
	 * `enableShapeWorkbench` is off (the setting's default) — see
	 * `isWorkbenchMode()`, which additionally treats a restored
	 * `pendingWorkbenchMapping` as authoritative on its own, so this stays
	 * correct even for a pre-B5 draft that never persisted the flag.
	 */
	private async hydrateFromDraft(draft: WizardDraft): Promise<void> {
		this.draftId = draft.id;
		this.currentStep = draft.currentStep;
		this.sourceFile = null;
		this.parsedData = null;
		this.spreadsheet = null;
		this.fillDown = [];
		this.sourceType = draft.sourceType;
		this.jsonNest = draft.jsonNest ?? null;
		this.selectedSheet = draft.selectedSheet;
		this.xlsxHeaderRow = draft.xlsxHeaderRow ?? 0;
		this.sheetSuggestion = null;
		this.columnInfos = draft.columnInfos ?? [];
		this.columnConfigs = dictToColumnConfigs(draft.columnConfigsDict ?? {});
		this.config = draft.config ?? {};
		this.outputPath = draft.outputPath ?? '';
		// Absent on a pre-flag draft hydrates as false, so it re-derives. That is the
		// right default: those drafts recorded a destination that was ALWAYS the bare
		// global root, never a choice, so honouring it would replay the defect.
		this.destinationEdited = draft.destinationEdited ?? false;
		this.curatedDestination = draft.curatedDestination ?? null;
		this.overwriteMode = draft.overwriteMode ?? 'skip';
		this.frameworkId = draft.frameworkId ?? '';
		this.identityColumnChosen = draft.identityColumn !== undefined;
		this.identityColumn = draft.identityColumn ?? null;
		this.fillDown = draft.fillDown ?? [];
		this.trackingColumnsChosen = draft.trackingColumns !== undefined;
		this.trackingColumns = [...(draft.trackingColumns ?? [])];
		// Restored column decisions are authoritative — don't let a re-parse
		// re-run the heuristic smart-defaults over them.
		this.smartDefaultsApplied = true;
		// B5: restore which entry path produced this draft's mapping. Absent on
		// a pre-B5 draft hydrates safely as false.
		this.recognizedFastPath = draft.recognizedFastPath ?? false;
		// Stash the persisted shape mapping (+ M8's columnDests/dismissed) for
		// renderStep2_Workbench to consume.
		this.pendingWorkbenchMapping = draft.workbenchMapping ?? null;
		this.pendingWorkbenchRecipe = draft.workbenchRecipe ?? null;
		this.pendingWorkbenchRecipeOrigin = draft.workbenchRecipeOrigin ?? null;
		this.pendingColumnDests = draft.workbenchColumnDests ?? null;
		this.pendingDismissed = draft.workbenchDismissed ?? null;
		this.workbench = null;

		// Re-attach applied config from settings if still present.
		if (draft.appliedConfigId) {
			const found = this.plugin.settings.savedConfigs.find(c => c.id === draft.appliedConfigId);
			if (found) {
				this.appliedConfig = found;
			} else {
				new Notice(`The applied config from this draft was deleted. You can continue with manual settings or pick a new config.`, 8000);
			}
		}

		// Try to re-read + re-parse the source from the vault automatically.
		if (this.currentStep > 1) {
			const decision = resolveDraftSource(draft, (path) => {
				return this.app.vault.getAbstractFileByPath(path) instanceof TFile;
			});
			if (decision.action === 'reparse') {
				const ok = await this.reparseFromVault(decision.vaultPath, draft.sourceFile?.name ?? 'source');
				if (!ok) {
					new Notice('Could not re-read the source file from the vault. Please re-select it to resume.', 8000);
					this.currentStep = 1;
					this.pendingWorkbenchMapping = null;
					this.pendingWorkbenchRecipe = null;
					this.pendingWorkbenchRecipeOrigin = null;
					this.pendingColumnDests = null;
					this.pendingDismissed = null;
				}
			} else {
				// External OS-picker file (no vault path) or the file is gone.
				new Notice('Source file needs to be re-selected to resume this draft. Your column configuration has been preserved.', 8000);
				this.currentStep = 1;
				this.pendingWorkbenchMapping = null;
				this.pendingWorkbenchRecipe = null;
				this.pendingWorkbenchRecipeOrigin = null;
				this.pendingColumnDests = null;
				this.pendingDismissed = null;
			}
		}

		// AM-10. The third entry into step 3, and the only one that can land
		// straight on step 4 with a live Generate button. Await the vault scan
		// before the caller renders: a draft resumed while Obsidian is still
		// indexing would otherwise draw the Generate screen over an unasked
		// question, and one click writes with nobody having chosen an owner.
		if (this.currentStep >= 3) await this.prepareStep3();

		this.plugin.debug.info('drafts', 'resumed', 'Draft hydrated into wizard', {
			draftId: draft.id,
			step: this.currentStep,
			columnConfigCount: this.columnConfigs.size,
			reparsed: !!this.parsedData,
			seededWorkbench: !!this.pendingWorkbenchMapping,
		});
	}

	private applySheetSuggestion(suggestion: WorkbookSuggestion): void {
		this.selectedSheet = suggestion.sheetName;
		this.xlsxHeaderRow = suggestion.headerRow;
		this.sheetSuggestion = { ...suggestion, overridden: false };
	}

	private updateSheetSuggestionOverride(): void {
		if (!this.sheetSuggestion) return;
		this.sheetSuggestion.overridden = this.selectedSheet !== this.sheetSuggestion.sheetName
			|| this.xlsxHeaderRow !== this.sheetSuggestion.headerRow;
	}

	private chooseWorkbookDefaults(bytes: Uint8Array, fileName: string): void {
		const suggestion = suggestWorkbookBinding(peekXLSXBytes(bytes), fileName, RECIPE_REGISTRY);
		if (suggestion) {
			this.applySheetSuggestion(suggestion);
			return;
		}
		this.selectedSheet = this.availableSheets[0] ?? null;
		this.xlsxHeaderRow = 0;
		this.sheetSuggestion = null;
	}

	/**
	 * Re-read a source file from the vault and run it back through the normal
	 * parse path (spec §7i). Reconstructs a `File` from the vault content so the
	 * existing parsers are reused verbatim. Returns false on any failure so the
	 * caller can fall back to re-selection.
	 */
	private async reparseFromVault(vaultPath: string, name: string): Promise<boolean> {
		try {
			const tfile = this.app.vault.getAbstractFileByPath(vaultPath);
			if (!(tfile instanceof TFile)) return false;
			let file: File;
			if (this.sourceType === 'xlsx') {
				const buf = await this.app.vault.readBinary(tfile);
				file = new File([buf], name);
				this.availableSheets = await listXLSXSheets(file);
				if (this.selectedSheet === null || !this.availableSheets.includes(this.selectedSheet)) {
					this.selectedSheet = null;
					try {
						this.chooseWorkbookDefaults(new Uint8Array(buf), name);
					} catch (error) {
						this.selectedSheet = this.availableSheets[0] ?? null;
						this.xlsxHeaderRow = 0;
						this.sheetSuggestion = null;
						const cause = error instanceof Error ? error.message : String(error);
						new Notice(`Could not read the workbook to suggest a sheet: ${cause}. Pick the sheet and header row by hand.`);
					}
				}
			} else {
				const text = await this.app.vault.read(tfile);
				file = new File([text], name);
				if (this.sourceType === 'json') {
					try {
						this.jsonStructure = suggestIterators(text);
						const known = this.jsonStructure.candidates.map((candidate) => candidate.iterator);
						if (!this.jsonIterator || (this.runAgain?.source.iterator === this.jsonIterator && known.length > 0 && !known.includes(this.jsonIterator))) {
							const best = this.jsonStructure.candidates[0];
							this.jsonIterator = best ? best.iterator : '';
						}
					} catch (error) {
						const cause = error instanceof Error ? error.message : String(error);
						new Notice(`Could not inspect JSON structure: ${cause}. Pick the record list by hand.`);
					}
				}
			}
			this.sourceFile = file;
			return await this.parseSourceFile();
		} catch (err) {
			this.plugin.debug.warn('drafts', 'reparse-failed', 'Could not re-parse source from vault', {
				vaultPath,
				error: err instanceof Error ? err.message : String(err),
			});
			return false;
		}
	}

	/**
	 * Best-effort vault path for the currently-selected source file. The OS file
	 * picker yields a browser `File` with no path, so we match by file name against
	 * the vault; a unique match lets a resumed draft re-read it automatically
	 * (spec §7i). Ambiguous / absent matches record null (external file).
	 */
	private findVaultPathForSource(): string | null {
		if (!this.sourceFile) return null;
		const name = this.sourceFile.name;
		const matches = this.app.vault.getFiles().filter((f) => f.name === name);
		return matches.length === 1 ? matches[0].path : null;
	}

	onClose() {
		// Cancel any pending debounced save so we don't write after the modal
		// is gone. Then flush one final synchronous-style save if there's any
		// substantive state worth persisting (past Step 1 file selection).
		if (this.draftSaveTimer) {
			clearTimeout(this.draftSaveTimer);
			this.draftSaveTimer = null;
		}
		if (
			this.plugin.settings.enableDraftSessions
			&& !this.skipDraftDeleteOnClose
			&& this.shouldPersistDraft()
		) {
			void this.saveDraftNow();
		}

		const contentEl = this.host.containerEl;
		contentEl.empty();
	}

	renderStep() {
		const contentEl = this.host.containerEl;
		contentEl.empty();

		// Sticky nav chrome (spec §7h #1): Back (left) · step indicator (center) ·
		// Next/Generate (right), all together as a fixed bar. Only the middle
		// content region scrolls, so the primary CTA never reads as page output.
		const header = contentEl.createEl('div', { cls: 'crosswalker-wizard-header' });

		const navRow = header.createEl('div', { cls: 'crosswalker-nav-row' });

		const navLeft = navRow.createEl('div', { cls: 'crosswalker-nav-left' });
		if (this.host.exitLabel) {
			const exitBtn = navLeft.createEl('button', {
				text: this.host.exitLabel,
				cls: 'crosswalker-exit-btn',
				attr: { 'aria-label': 'Leave this import and return' },
			});
			exitBtn.addEventListener('click', () => this.host.close());
		}
		if (this.currentStep > 1) {
			const backBtn = navLeft.createEl('button', { text: 'Back', cls: 'crosswalker-back-btn' });
			backBtn.addEventListener('click', () => {
				this.currentStep--;
				this.renderStep();
			});
		} else if (!this.host.exitLabel) {
			navLeft.createEl('div', { cls: 'crosswalker-back-placeholder' });
		}

		navRow.createEl('span', {
			text: `Step ${this.currentStep} of ${this.totalSteps}`,
			cls: 'crosswalker-step-indicator'
		});

		const navRight = navRow.createEl('div', { cls: 'crosswalker-nav-right' });
		this.createPrimaryButton(navRight);

		// AM-10. All four entries (Next from step 2, the recognized-recipe fast
		// path, a draft resume onto step 3 or step 4) now AWAIT `prepareStep3`
		// before they render, so this arm is a backstop for a future fifth entry
		// rather than the mechanism. It stays fire-and-forget on purpose: a render
		// cannot await, and a render that silently proceeded on a null list is
		// exactly what the awaits above exist to prevent. Signature-guarded, so
		// this is one string compare on every render after the first.
		if (this.currentStep >= 3) {
			void this.prepareStep3()
				.then(({ changed }) => { if (changed) this.renderStep(); })
				.catch((error) => {
					this.plugin.debug.error('wizard', 'step3-prepare-failed', 'Could not prepare the review screen', {
						error: error instanceof Error ? error.message : String(error),
					});
				});
		}

		// Content based on step
		const content = contentEl.createEl('div', { cls: 'crosswalker-wizard-content' });

		switch (this.currentStep) {
			case 1:
				this.renderStep1_SelectFile(content);
				break;
			case 2:
				this.renderStep2_ConfigureColumns(content);
				break;
			case 3:
				this.renderStep3_Preview(content);
				break;
			case 4:
				this.renderStep4_Generate(content);
				break;
		}

		// Footer with navigation
		this.renderFooter(contentEl);
	}

	// =========================================================================
	// Step 1: Select Source File
	// =========================================================================

	private resetForNewSource(): void {
		this.appliedConfig = null;
		this.configMatches = [];
		this.configWarnings = [];
		this.recognizedMatch = null;
		this.recognizedDismissed = false;
		this.recognizedFastPath = false;
		this.recognizedEdited = false;
		this.curatedDestination = null;
		this.workbench = null;
		this.parsedData = null;
		this.spreadsheet = null;
		this.fillDown = [];
		this.availableSheets = [];
		this.selectedSheet = null;
		this.xlsxHeaderRow = 0;
		this.sheetSuggestion = null;
		this.columnConfigs = new Map();
		this.suggestedColumns = new Set();
		this.smartDefaultsApplied = false;
		this.identityColumnChosen = false;
		this.trackingColumnsChosen = false;
		this.jsonStructure = null;
		this.jsonIterator = '';
		this.jsonNest = null;
		this.pickedSourceDigest = null;
		this.parseError = null;
	}

	/**
	 * Select an in-vault file as the import source. Resets, re-parses from the
	 * vault, and runs the same post-parse recognition and matching step as the
	 * disk picker (`afterStep1Parse`).
	 */
	private async selectVaultFile(file: TFile): Promise<void> {
		this.resetForNewSource();
		const name = file.name.toLowerCase();
		this.sourceType = name.endsWith('.csv') ? 'csv' : name.endsWith('.json') ? 'json' : 'xlsx';
		this.applyRunAgainBinding();
		const ok = await this.reparseFromVault(file.path, file.name);
		if (!ok) {
			this.renderStep();
			return;
		}
		if (await this.afterStep1Parse()) {
			this.currentStep = 2;
			this.renderStep();
		}
	}

	/**
	 * Shared post-parse routing for Step 1 (used by both the disk picker and the
	 * vault picker): hand-chosen library preset, recipe recognition and
	 * exact-match auto-apply, then saved-configuration matching. Returns true
	 * when the flow should advance directly to Step 2, or false when it already
	 * moved to review or held on Step 1 to show a card or suggestion.
	 */
	private async afterStep1Parse(): Promise<boolean> {
		if (this.parsedData?.headerSuggestion) {
			this.renderStep();
			return false;
		}
		// A recipe the user chose by hand wins over any guess.
		if (this.presetLibraryRecipeId) {
			await this.applyLibraryPreset();
			return false;
		}
		// Recognized-source fast path (spec §7m): a confident vetted-recipe
		// match holds on Step 1 to present the trust card as the lead.
		if (!this.recognizedDismissed) {
			await this.loadLibraryRecognition();
			this.computeRecognizedMatch();
			if (this.recognizedMatch) {
				// Auto-apply gate (settings § Suggestions, "Skip the recognized
				// source card on exact matches"): a 100% match skips the card
				// and lands straight on the review screen with the built-in
				// configuration applied. Review stays mandatory either way —
				// this never jumps straight to generate. Anything below 100
				// always shows the card, regardless of this setting.
				// A saved recipe of yours is only ever offered, never applied silently.
				if (this.recognizedMatch.entry.origin !== 'user'
					&& shouldAutoApplyRecognizedMatch(this.plugin.settings.autoApplyExactMatch, this.recognizedMatch.score, this.recognizedMatch.entry)) {
					this.plugin.debug.info('wizard', 'recognized-auto-applied', `Auto-applied "${this.recognizedMatch.entry.id}" (100% match, card skipped)`, {
						recipeId: this.recognizedMatch.entry.id,
					});
					await this.startRecognizedRecipe(3);
					return false;
				}
				this.renderStep();
				return false;
			}
		}
		// After successful parse, check for matching configs
		// If we have matches and suggestions are enabled, stay on Step 1 to show them
		if (this.plugin.settings.enableConfigSuggestions && !this.appliedConfig) {
			this.findMatchingConfigsForFile();
			if (this.configMatches.length > 0) {
				// Re-render to show config suggestions, don't advance yet
				this.renderStep();
				return false;
			}
		}
		return true;
	}

	/** Refresh saved recipes as recognition candidates. An unreadable library is empty here. */
	private async loadLibraryRecognition(): Promise<void> {
		try {
			this.libraryRecognition = libraryRecognitionEntries(await listLibrary(obsidianRecipeLibraryFiles(this.app)));
		} catch {
			this.libraryRecognition = [];
		}
	}

	/**
	 * Apply a recipe the user chose by hand (library "Use for import" or Step 1
	 * "Use a saved recipe") to the parsed source, then go to review. Returns
	 * false, with an actionable notice, when the recipe is gone.
	 */
	private async applyLibraryPreset(): Promise<boolean> {
		const id = this.presetLibraryRecipeId;
		if (!id || !this.parsedData) return false;
		this.presetLibraryRecipeId = null;
		this.presetLibraryRecipeName = null;
		const found = await loadForImport(obsidianRecipeLibraryFiles(this.app), id);
		if (!found.ok) {
			new Notice(`${found.cause} ${found.action}`, 8000);
			this.renderStep();
			return false;
		}
		const builtIn = found.origin === 'bundled' ? RECIPE_REGISTRY.find((e) => e.id === id) : undefined;
		const entry = builtIn ?? libraryRegistryEntry(found.recipe);
		this.recognizedMatch = { entry, score: 100 };
		this.recognizedDismissed = false;
		this.plugin.debug.info('wizard', 'library-recipe-chosen', `Chosen recipe "${id}"`, { recipeId: id, origin: found.origin });
		await this.startRecognizedRecipe(3);
		return true;
	}

	/** Step 1 "Use a saved recipe": pick from the library, then apply or wait for a source. */
	private openSavedRecipePicker(): void {
		new RecipeLibraryModal(this.app, {
			mode: 'select',
			outputRoot: outputRootPath(this.plugin.settings),
			onUse: (id) => {
				void (async () => {
					const found = await loadForImport(obsidianRecipeLibraryFiles(this.app), id);
					if (!found.ok) {
						new Notice(`${found.cause} ${found.action}`, 8000);
						return;
					}
					// Another recipe is a new import, not a run again of the old one:
					// the old run's set choice must not carry over to it.
					if (this.runAgain && this.runAgain.recipeId !== id) this.exitRunAgain();
					this.presetLibraryRecipeId = id;
					this.presetLibraryRecipeName = found.name;
					if (this.parsedData && !this.isParsing) await this.applyLibraryPreset();
					else this.renderStep();
				})();
			},
		}).open();
	}

	/** Step 3 and results screen "Save as recipe". */
	private openSaveRecipe(): void {
		if (!this.workbench) return;
		const input = this.workbench.patchForSave();
		const doc = input.document;
		new SaveRecipeModal(this.app, input, {
			defaultName: recipeSaveDefaultName(doc, this.recognizedMatch?.entry, this.sourceFile?.name),
			onSaved: (saved) => { void this.afterRecipeSaved(saved); },
		}).open();
	}

	/**
	 * Bind the workbench to the recipe just saved, so a second save in this
	 * session prefills its name and offers `Replace "<name>"` instead of
	 * quietly minting another recipe. The mapping stays exactly as it is.
	 */
	private async afterRecipeSaved(saved: { id: string; name: string }): Promise<void> {
		const workbench = this.workbench;
		if (!workbench) return;
		const found = await loadForImport(obsidianRecipeLibraryFiles(this.app), saved.id);
		if (!found.ok || found.origin !== 'user' || this.workbench !== workbench) return;
		if (!workbench.rebindToSavedRecipe(found.recipe)) return;
		this.savedRecipeName = found.name;
		// Section 3: Save as recipe right after a fresh run records that run
		// under the new recipe, so its card offers Run again into the same set.
		const facts = this.lastRunFacts;
		const digest = recipeRunDigest(found.recipe);
		if (facts && digest) {
			this.lastRunFacts = null;
			try {
				await this.saveRecipeRun({ recipeId: saved.id, recipeDocumentDigest: digest, ...facts });
			} catch (error) {
				this.plugin.debug.warn('wizard', 'recipe-run-record-failed', 'Could not remember this recipe run', { error: String(error) });
			}
		}
		this.plugin.debug.info('wizard', 'recipe-saved-rebind', `Workbench bound to saved recipe "${saved.id}"`, { recipeId: saved.id });
		this.scheduleDraftSave();
		this.setSaveRecipeLabels();
	}

	private saveRecipeLabel(): string {
		return this.savedRecipeName ? `Saved as "${this.savedRecipeName}"` : 'Save as recipe';
	}

	private setSaveRecipeLabels(): void {
		const label = this.saveRecipeLabel();
		this.host.containerEl.querySelectorAll<HTMLButtonElement>('button.crosswalker-save-as-recipe')
			.forEach((button) => button.setText(label));
	}

	/**
	 * Discard everything DERIVED from the current parse, because an input that
	 * decides what the parse produces just changed (sheet, header row, JSON record
	 * list).
	 *
	 * The defect this closes: `validateCurrentStep` case 1 re-parses only when
	 * `parsedData` is null, Back never clears it, and the Step-1 controls only
	 * assigned their field. So editing the header row after Back and clicking Next
	 * silently advanced with the stale Step-1 parse (header row 0, wrong columns,
	 * `__EMPTY*` names, no recognition) — a hole in cache invalidation, reported
	 * from a real CRI Profile v2.2 import.
	 *
	 * What is NOT cleared, deliberately: `sourceFile`, `availableSheets`,
	 * `selectedSheet`, `xlsxHeaderRow`, `sheetSuggestion`, `jsonIterator` (the inputs themselves),
	 * `presetRecipeId`, `appliedConfig`, and the user's `columnConfigs`. Configs
	 * that name a column the new parse does not have are already dropped by both
	 * consumers: Step 2 seeds and renders one row per `columnInfos` entry, and
	 * `buildConfigFromWizardState` iterates the parsed columns and skips any config
	 * without one (generation-engine.ts, `for (const col of parsedColumns)` /
	 * `if (!config) continue;`) — the same reconciliation a resumed draft relies on.
	 *
	 * Back itself is untouched: it should not throw away a valid parse.
	 * Invalidation is keyed to the inputs that make the parse stale.
	 */
	private invalidateParse(): void {
		this.parsedData = null;
		this.spreadsheet = null;
		this.fillDown = [];
		this.columnInfos = [];
		// Recognition is computed from the parsed columns, so all four flags are
		// answers about a parse that no longer exists.
		this.recognizedMatch = null;
		this.recognizedDismissed = false;
		this.recognizedFastPath = false;
		this.recognizedEdited = false;
		// Saved-config matching scores against the parsed fingerprint.
		this.configMatches = [];
		this.configWarnings = [];
		// Role suggestions are per-column heuristics over `columnInfos`; clearing
		// the latch lets them re-run against the columns the next parse yields.
		this.suggestedColumns = new Set();
		this.smartDefaultsApplied = false;
		// The workbench holds `parsedData` + `columnInfos` directly.
		this.workbench = null;
		// The curated per-import root comes from the recognized recipe cleared above.
		this.curatedDestination = null;
		// Update both actions in place: rebuilding Step 1 would steal input focus.
		this.host.containerEl.querySelectorAll<HTMLButtonElement>('button.crosswalker-step-continue')
			.forEach(button => button.setText(this.continuationLabel()));
		this.host.containerEl.querySelectorAll('.crosswalker-recognized-card, .crosswalker-config-suggestion, .crosswalker-header-choice')
			.forEach((element) => element.remove());
	}

	/** Step-1 sheet choice. Assignment plus invalidation, never one without the other. */
	selectSheet(sheet: string): void {
		if (sheet === this.selectedSheet) {
			this.updateSheetSuggestionOverride();
			return;
		}
		this.selectedSheet = sheet;
		this.updateSheetSuggestionOverride();
		this.invalidateParse();
	}

	/** Step-1 header-row choice (0-based). Non-numeric input reads as row 0. */
	setHeaderRow(raw: string | number): void {
		const next = Math.max(0, (typeof raw === 'number' ? raw : parseInt(raw, 10)) || 0);
		if (next === this.xlsxHeaderRow) {
			this.updateSheetSuggestionOverride();
			return;
		}
		this.xlsxHeaderRow = next;
		this.updateSheetSuggestionOverride();
		this.invalidateParse();
	}

	/**
	 * Step-1 JSON record-list choice. Same hole as sheet/header row: the iterator
	 * is what `parseJSONFile` reads, so changing it after a parse makes that parse
	 * stale. (The "keep only matching records" filter is NOT here: it is
	 * `source.where` and runs at generation, so it never changes the parse.)
	 */
	setJsonIterator(iterator: string): void {
		if (iterator === this.jsonIterator) return;
		this.jsonIterator = iterator;
		this.jsonNest = null;
		this.invalidateParse();
	}

	/** Step 1 "Use a saved recipe" row, outside Run again. */
	private renderSavedRecipeRow(savedRow: HTMLElement): void {
		const savedBtn = savedRow.createEl('button', { text: 'Use a saved recipe', cls: 'crosswalker-use-saved-recipe' });
		savedBtn.addEventListener('click', () => this.openSavedRecipePicker());
		if (this.presetLibraryRecipeName) {
			savedRow.createEl('span', {
				cls: 'setting-item-description crosswalker-saved-recipe-pending',
				text: `Using your recipe "${this.presetLibraryRecipeName}". Choose the source file.`,
			});
			const undo = savedRow.createEl('button', {
				text: "Don't use it",
				cls: 'mod-muted crosswalker-saved-recipe-clear',
			});
			undo.addEventListener('click', () => {
				this.presetLibraryRecipeId = null;
				this.presetLibraryRecipeName = null;
				this.renderStep();
			});
		} else {
			savedRow.createEl('span', {
				cls: 'setting-item-description crosswalker-saved-recipe-hint',
				text: 'Start from the shape of a recipe you saved before.',
			});
		}
	}

	renderStep1_SelectFile(container: HTMLElement) {
		container.createEl('h3', { text: this.runAgain ? 'Run again' : 'Select source file' });
		// Run again names the set, what happens to it, and the file it wants
		// instead; two "choose a file" lines in a row read as noise.
		if (!this.runAgain) {
			container.createEl('p', {
				text: 'Choose a file containing your structured data.',
				cls: 'setting-item-description'
			});
		}
		this.renderRunAgainLead(container);

		// Primary: pick from the vault. Obsidian's explorer hides csv/xlsx/json
		// unless "Detect all file extensions" is on, so the vault picker must
		// not depend on the explorer at all.
		const vaultRow = container.createEl('div', { cls: 'crosswalker-vault-pick-row' });
		const vaultBtn = vaultRow.createEl('button', {
			text: 'Choose from vault',
			cls: 'mod-cta',
		});
		vaultBtn.addEventListener('click', () => {
			new VaultImportFilePicker(this.app, (file) => {
				void this.selectVaultFile(file);
			}).open();
		});
		vaultRow.createEl('span', {
			text: 'Finds CSV, XLSX, and JSON files even when the file explorer hides them.',
			cls: 'setting-item-description',
		});
		// Secondary: a file from outside the vault via the OS picker.
		const fileInputContainer = container.createEl('div', { cls: 'crosswalker-file-input' });
		fileInputContainer.createEl('div', {
			text: 'Or pick a file from your computer:',
			cls: 'setting-item-description',
		});

		const fileInput = fileInputContainer.createEl('input', {
			type: 'file',
			attr: {
				accept: '.csv,.xlsx,.xls,.json',
				'aria-label': 'Pick a file from your computer'
			}
		});

		fileInput.addEventListener('change', (e) => {
			const target = e.target as HTMLInputElement;
			const file = target.files?.[0];
			if (!file) return;
			void (async () => {
				this.sourceFile = file;
				this.detectFileType();
				this.resetForNewSource();
				if (this.sourceType === 'xlsx') {
					try {
						this.availableSheets = await listXLSXSheets(this.sourceFile);
						this.selectedSheet = this.availableSheets[0] ?? null;
						try {
							const bytes = new Uint8Array(await this.sourceFile.arrayBuffer());
							this.chooseWorkbookDefaults(bytes, this.sourceFile.name);
						} catch (error) {
							const cause = error instanceof Error ? error.message : String(error);
							new Notice(`Could not read the workbook to suggest a sheet: ${cause}. Pick the sheet and header row by hand.`);
						}
					} catch (error) {
						const cause = error instanceof Error ? error.message : String(error);
						new Notice(`Could not read workbook sheets: ${cause}. Choose another workbook or fix the file and try again.`);
					}
				}
				if (this.sourceType === 'json') {
					try {
						this.jsonStructure = suggestIterators(await this.sourceFile.text());
						// Magical default: pre-select the biggest record list found.
						const best = this.jsonStructure.candidates[0];
						if (best) this.jsonIterator = best.iterator;
					} catch (error) {
						const cause = error instanceof Error ? error.message : String(error);
						new Notice(`Could not inspect JSON structure: ${cause}. Pick the record list by hand.`);
					}
				}
				if (this.runAgain) {
					try {
						this.pickedSourceDigest = computeSourceByteDigest(new Uint8Array(await this.sourceFile.arrayBuffer()));
					} catch {
						this.pickedSourceDigest = null; // status stays unknown; the parse fills it in
					}
				}
				this.applyRunAgainBinding();
				this.renderStep(); // Re-render to show file info
			})();
		});

		const savedRow = container.createEl('div', { cls: 'crosswalker-saved-recipe-row' });
		if (this.runAgain) {
			// The one way out of Run again, and it is a real exit: no set choice,
			// write policy or recipe from the old run survives it.
			const exit = savedRow.createEl('button', { text: START_NEW_IMPORT_LABEL, cls: 'mod-muted crosswalker-run-again-exit' });
			exit.addEventListener('click', () => {
				this.exitRunAgain();
				this.renderStep();
			});
		} else {
			this.renderSavedRecipeRow(savedRow);
		}

		// "I do not have the file yet" is the first place a new user stops, and the
		// answer is not in the vault: which publisher page, which of several exports,
		// which sheet. Several sources also fail SILENTLY when imported raw (a
		// spreadsheet coerces safeguard 4.10 to 4.1 and one note vanishes with no
		// error), so the moment before choosing a file is the only place a warning
		// can still change what the user does.
		// Run again already has the recipe and knows the file, so the first-import
		// help and the presets would only compete with the one action left.
		if (!this.runAgain) {
			const help = container.createEl('p', { cls: 'setting-item-description' });
			help.appendText('Need a source file, or not sure which export to use? ');
			help.createEl('a', {
				text: 'Framework data sources',
				href: 'https://crosswalker.io/reference/framework-data-sources/',
			});
			help.appendText(' lists where to get each framework, which sheet to use, and the import gotchas.');

			renderPresetGuide(container);
		}

		// Show selected file info — a card that says how Crosswalker reads this
		// file type, not just bare metadata.
		if (this.sourceFile) {
			const fmt = (bytes: number): string => {
				if (bytes < 1024) return `${bytes} B`;
				if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
				return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
			};
			const typeMeta: Record<string, { icon: string; how: string }> = {
				csv: { icon: '🧾', how: 'Each row becomes a note; columns become its properties.' },
				xlsx: { icon: '📊', how: 'Pick the worksheet that holds your rows. Each row becomes a note.' },
				json: { icon: '🧩', how: 'Crosswalker finds the lists of records inside. Pick the one to import. Each record becomes a note.' },
			};
			const meta = typeMeta[this.sourceType ?? 'csv'] ?? typeMeta.csv;
			const fileInfo = container.createEl('div', { cls: 'crosswalker-file-card' });
			const headRow = fileInfo.createEl('div', { cls: 'crosswalker-file-card-head' });
			headRow.createEl('span', { text: meta.icon, cls: 'crosswalker-file-card-icon' });
			const headText = headRow.createEl('div');
			headText.createEl('div', { text: this.sourceFile.name, cls: 'crosswalker-file-card-name' });
			headText.createEl('div', {
				text: `${this.sourceType?.toUpperCase()}, ${fmt(this.sourceFile.size)}`,
				cls: 'setting-item-description'
			});
			// A chosen recipe decides what each row becomes, so the generic "how"
			// line would contradict it. Say which recipe reads the file instead and,
			// in Run again, whether the file changed since the last run.
			const recipeName = this.runAgainContext?.recipeName ?? this.presetLibraryRecipeName;
			if (this.runAgain) this.renderRunAgainStatus(fileInfo);
			if (recipeName) {
				fileInfo.createEl('p', { text: `Read with your recipe "${recipeName}".`, cls: 'setting-item-description crosswalker-file-card-how' });
			} else {
				fileInfo.createEl('p', { text: meta.how, cls: 'setting-item-description crosswalker-file-card-how' });
			}

			// XLSX: sheet picker + header-row offset (banner rows above the real headers)
			if (this.sourceType === 'xlsx' && this.availableSheets.length > 0) {
				if (this.sheetSuggestion) {
					const suggestion = this.sheetSuggestion;
					const line = container.createEl('div', { cls: 'crosswalker-sheet-suggestion' });
					if (!suggestion.overridden) {
						line.setText(suggestion.confident
							? `Suggested from ${suggestion.label}: sheet '${suggestion.sheetName}', headers on row ${suggestion.headerRow + 1} as numbered in the spreadsheet. Change either if this is not the file you expect.`
							: `Possible match ${suggestion.label}: sheet '${suggestion.sheetName}', headers on row ${suggestion.headerRow + 1} as numbered in the spreadsheet. Change either if this is not the file you expect.`);
					} else {
						line.appendText(`Using your choice: sheet '${this.selectedSheet ?? ''}', headers on row ${this.xlsxHeaderRow + 1}. Suggested: sheet '${suggestion.sheetName}', row ${suggestion.headerRow + 1}. `);
						const useSuggestion = line.createEl('button', { text: 'Use suggestion' });
						useSuggestion.addEventListener('click', () => {
							this.selectSheet(suggestion.sheetName);
							this.setHeaderRow(suggestion.headerRow);
							this.renderStep();
						});
					}
				}
				new Setting(container)
					.setName('Sheet')
					.setDesc('Which worksheet holds the rows to import.')
					.addDropdown((dd) => {
						for (const name of this.availableSheets) dd.addOption(name, name);
						dd.setValue(this.selectedSheet ?? this.availableSheets[0]);
						dd.onChange((v) => {
							const wasOverridden = this.sheetSuggestion?.overridden ?? null;
							this.selectSheet(v);
							// Same rule as the header-row control: re-render only when the
							// suggestion line's wording has to change.
							if (this.sheetSuggestion && this.sheetSuggestion.overridden !== wasOverridden) this.renderStep();
						});
					});
			}
			if (this.sourceType === 'csv' || (this.sourceType === 'xlsx' && this.availableSheets.length > 0)) {
				new Setting(container)
					.setName('Header row')
					.setDesc('Enter the row number that holds the column names. Count the first row as 1.')
					.addText((t) => {
						t.setValue(String(this.xlsxHeaderRow + 1));
						t.inputEl.type = 'number';
						t.inputEl.min = '1';
						t.onChange((v) => {
							const wasOverridden = this.sheetSuggestion?.overridden ?? null;
							this.setHeaderRow(String(Number(v) - 1));
							// The suggestion line above these controls changes wording when the
							// override state flips. Re-render only on that flip so typing a
							// digit does not rebuild Step 1 and steal focus from the input.
							if (this.sheetSuggestion && this.sheetSuggestion.overridden !== wasOverridden) this.renderStep();
						});
					});

			}

			// JSON: click-to-pick record list (no path syntax required) + an
			// advanced escape hatch for manual iterator/filter entry.
			if (this.sourceType === 'json') {
				this.renderJsonRecordPicker(container);
			}

			// Show streaming info for large files
			if (shouldUseStreaming(this.sourceFile)) {
				container.createEl('p', {
					text: 'Large file detected - streaming parser will be used for memory efficiency.',
					cls: 'setting-item-description'
				});
			}
		}

		// Show parsing progress
		if (this.isParsing) {
			const progressContainer = container.createEl('div', { cls: 'crosswalker-progress' });
			progressContainer.createEl('p', { text: 'Parsing file...' });
			if (this.parseProgress) {
				const percent = this.parseProgress.percentComplete ?? 0;
				progressContainer.createEl('progress', {
					attr: { value: String(percent), max: '100' }
				});
				progressContainer.createEl('p', {
					text: `${this.parseProgress.rowsProcessed.toLocaleString()} rows processed (${percent}%)`,
					cls: 'setting-item-description'
				});
			}
		}

		// Show parse error
		if (this.parseError) {
			const errorContainer = container.createEl('div', { cls: 'crosswalker-error' });
			errorContainer.createEl('p', { text: `Error: ${this.parseError}` });
		}

		// After parsing, lead with the recognized-source card (spec §7m) when a
		// vetted bundled recipe matches; otherwise fall back to saved-config
		// suggestions. The two never stack — the recognized card stays calm.
		if (this.parsedData && !this.isParsing) {
			const suggestion = this.parsedData.headerSuggestion;
			if (suggestion) {
				const box = container.createDiv({ cls: 'crosswalker-header-choice' });
				new Setting(box).setName(headerHint(this.xlsxHeaderRow, suggestion))
					.setDesc('Use the suggested row, or keep your selection and choose layout.')
					.addButton(button => button.setButtonText(`Use row ${suggestion.row}`).setCta().onClick(async () => {
						this.setHeaderRow(suggestion.row - 1);
						if (await this.validateCurrentStep()) {
							this.currentStep = 2;
							await this.saveDraftNow();
							this.renderStep();
						}
					}));
				box.scrollIntoView({ block: 'center' });
				return;
			}
			const shownRecognized = this.renderRecognizedSourceCard(container);
			if (!shownRecognized) this.renderConfigSuggestions(container);
		}

		// Drafts section — always visible (with empty state) so the feature is
		// discoverable on the first wizard open. Suppressed only when the
		// user has disabled draft sessions in settings.
		this.renderDraftsSection(container);
	}

	/**
	 * Render the "Drafts from previous sessions" section in Step 1.
	 * Always-visible empty state when no drafts; per-draft Resume + Delete
	 * actions when drafts exist. The current draft (if user is resuming and
	 * went back to Step 1) is filtered out so the user can't "resume" their
	 * own in-progress state on top of itself.
	 */
	private renderDraftsSection(container: HTMLElement): void {
		if (!this.plugin.settings.enableDraftSessions) return;

		const section = container.createEl('div', { cls: 'crosswalker-drafts-section' });
		section.createEl('h3', { text: 'Drafts from previous sessions' });

		const visible = this.availableDrafts.filter(d => d.id !== this.draftId);

		if (visible.length === 0) {
			section.createEl('p', {
				text: 'No drafts yet. As you configure your import, the wizard will auto-save your progress. Close the modal anytime and your work will appear here so you can resume.',
				cls: 'setting-item-description'
			});
			return;
		}

		const list = section.createEl('div', { cls: 'crosswalker-drafts-list' });
		for (const draft of visible) {
			this.renderDraftRow(list, draft);
		}
	}

	private renderDraftRow(list: HTMLElement, draft: WizardDraft): void {
		const row = list.createEl('div', { cls: 'crosswalker-draft-row' });

		const info = row.createEl('div', { cls: 'crosswalker-draft-info' });
		info.createEl('div', { text: draft.name, cls: 'crosswalker-draft-name' });

		const meta = info.createEl('div', { cls: 'crosswalker-draft-meta' });
		const metaParts = [
			draft.sourceFile?.name ?? '(no source file)',
			`Step ${draft.currentStep}/4`,
			relativeTime(draft.updatedAt),
		];
		if (draft.appliedConfigId) {
			const appliedName = this.plugin.settings.savedConfigs.find(c => c.id === draft.appliedConfigId)?.name;
			if (appliedName) metaParts.push(`Config: ${appliedName}`);
		}
		meta.setText(metaParts.join(', '));

		const actions = row.createEl('div', { cls: 'crosswalker-draft-actions' });

		const resumeBtn = actions.createEl('button', { text: 'Resume', cls: 'mod-cta' });
		resumeBtn.addEventListener('click', () => {
			void (async () => {
				await this.hydrateFromDraft(draft);
				this.renderStep();
			})();
		});

		const deleteBtn = actions.createEl('button', { text: 'Delete' });
		deleteBtn.addClass('mod-warning');
		deleteBtn.addEventListener('click', () => {
			void (async () => {
				try {
					await this.plugin.draftStore.delete(draft.id);
					this.availableDrafts = this.availableDrafts.filter(d => d.id !== draft.id);
					new Notice(`Draft "${draft.name}" deleted.`);
					this.renderStep();
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					new Notice(`Failed to delete draft: ${msg}`);
				}
			})();
		});
	}

	/**
	 * Render config suggestion UI after file is parsed
	 */
	renderConfigSuggestions(container: HTMLElement) {
		// Show applied config indicator if one is selected
		if (this.appliedConfig) {
			const appliedContainer = container.createEl('div', { cls: 'crosswalker-config-applied' });
			appliedContainer.createEl('p', {
				text: `📋 Using config: "${this.appliedConfig.name}"`,
				cls: 'crosswalker-applied-label'
			});

			if (this.configWarnings.length > 0) {
				for (const warning of this.configWarnings) {
					appliedContainer.createEl('p', { text: `⚠️ ${warning}`, cls: 'crosswalker-warning' });
				}
			}

			const clearBtn = appliedContainer.createEl('button', {
				text: 'Clear config',
				cls: 'mod-warning'
			});
			clearBtn.addEventListener('click', () => {
				this.appliedConfig = null;
				this.configWarnings = [];
				this.renderStep();
			});
			return;
		}

		// Check for matching configs
		if (this.configMatches.length === 0 && this.plugin.settings.enableConfigSuggestions) {
			this.findMatchingConfigsForFile();
		}

		// Show suggestion banner if we have matches
		if (this.configMatches.length > 0) {
			const bestMatch = this.configMatches[0];
			const suggestionContainer = container.createEl('div', { cls: 'crosswalker-config-suggestion' });

			const matchStrength = bestMatch.score >= 80 ? 'strong' : 'partial';
			suggestionContainer.createEl('p', {
				text: `💡 This looks like "${bestMatch.config.name}" (${bestMatch.score}% match)`,
				cls: `crosswalker-suggestion-label crosswalker-match-${matchStrength}`
			});

			// Show match details
			if (bestMatch.matchDetails.length > 0) {
				const detailsEl = suggestionContainer.createEl('p', {
					text: bestMatch.matchDetails.slice(0, 3).join(', '),
					cls: 'setting-item-description'
				});
			}

			// Action buttons
			const btnContainer = suggestionContainer.createEl('div', { cls: 'crosswalker-suggestion-buttons' });

			const useBtn = btnContainer.createEl('button', {
				text: 'Use this config',
				cls: 'mod-cta'
			});
			useBtn.addEventListener('click', () => {
				this.applyConfig(bestMatch.config);
			});

			const browseBtn = btnContainer.createEl('button', {
				text: 'Browse configs...'
			});
			browseBtn.addEventListener('click', () => {
				this.openConfigBrowser();
			});

			const skipBtn = btnContainer.createEl('button', {
				text: 'Start fresh'
			});
			skipBtn.addEventListener('click', () => {
				this.configMatches = []; // Clear so banner doesn't show again
				this.renderStep();
			});

			// Show other matches if more than one
			if (this.configMatches.length > 1) {
				const otherMatches = suggestionContainer.createEl('details', { cls: 'crosswalker-other-matches' });
				otherMatches.createEl('summary', { text: `${this.configMatches.length - 1} other matching config(s)` });

				for (const match of this.configMatches.slice(1, 4)) {
					const matchRow = otherMatches.createEl('div', { cls: 'crosswalker-other-match-row' });
					matchRow.createEl('span', { text: `${match.config.name} (${match.score}%)` });
					const useOtherBtn = matchRow.createEl('button', { text: 'Use', cls: 'mod-small' });
					useOtherBtn.addEventListener('click', () => {
						this.applyConfig(match.config);
					});
				}
			}
		} else if (this.plugin.settings.savedConfigs.length > 0) {
			// No matches, but we have configs - offer to browse
			const noMatchContainer = container.createEl('div', { cls: 'crosswalker-config-no-match' });
			noMatchContainer.createEl('p', {
				text: 'No saved configs match this file.',
				cls: 'setting-item-description'
			});
			const browseBtn = noMatchContainer.createEl('button', { text: 'Browse saved configs' });
			browseBtn.addEventListener('click', () => {
				this.openConfigBrowser();
			});
		}
	}

	/**
	 * Find configs that match the current parsed data
	 */
	findMatchingConfigsForFile() {
		if (!this.parsedData || !this.sourceType) return;

		const threshold = this.plugin.settings.configMatchThreshold;
		const matches = findMatchingConfigs(
			this.parsedData,
			this.sourceType,
			this.plugin.settings.savedConfigs,
			this.sourceFile?.name,
			{ comparePatterns: this.plugin.settings.enablePatternDetection !== false }
		);

		// Filter by threshold
		this.configMatches = matches.filter(m => m.score >= threshold);

		this.plugin.debug.info('wizard', 'config-match-results', `${this.configMatches.length} matching configs (threshold ${threshold})`, {
			totalConfigs: this.plugin.settings.savedConfigs.length,
			threshold,
			matchCount: this.configMatches.length,
			matches: this.configMatches.map(m => ({ name: m.config.name, score: m.score }))
		});
	}

	/**
	 * Apply a saved config to pre-fill wizard settings
	 */
	applyConfig(config: SavedConfig) {
		this.appliedConfig = config;
		this.configWarnings = [];
		// A matched config supersedes heuristic suggestions — clear so the
		// config's mappings re-initialize every column in Step 2.
		this.columnConfigs = new Map();
		this.suggestedColumns = new Set();
		this.smartDefaultsApplied = true; // don't re-suggest over a config

		// Validate column matches
		if (this.parsedData && config.fingerprint.columnNames) {
			const fileColumns = new Set(this.parsedData.columns.map(c => c.toLowerCase()));
			const configColumns = config.fingerprint.columnNames;

			for (const col of configColumns) {
				if (!fileColumns.has(col.toLowerCase())) {
					this.configWarnings.push(`Config expects "${col}" column but file doesn't have it`);
				}
			}

			// Check for extra columns
			const configColumnSet = new Set(configColumns.map(c => c.toLowerCase()));
			const extraColumns = this.parsedData.columns.filter(c => !configColumnSet.has(c.toLowerCase()));
			if (extraColumns.length > 0 && extraColumns.length <= 3) {
				this.configWarnings.push(`File has extra columns: ${extraColumns.join(', ')}`);
			} else if (extraColumns.length > 3) {
				this.configWarnings.push(`File has ${extraColumns.length} extra columns not in config`);
			}
		}

		// Copy config settings to wizard state
		if (config.config) {
			this.config = { ...config.config };
		}

		// Update lastUsedAt
		config.lastUsedAt = new Date().toISOString();
		this.plugin.saveSettings();

		this.plugin.debug.info('wizard', 'config-applied', `Applied saved config: ${config.name}`, {
			configId: config.id,
			configName: config.name,
			warnings: this.configWarnings
		});

		new Notice(`Applied config: ${config.name}`);
		this.renderStep();
	}

	/**
	 * Open config browser in selection mode
	 */
	openConfigBrowser() {
		const modal = new ConfigBrowserModal(this.app, this.plugin, 'select', (result) => {
			if (result.action === 'select' && result.config) {
				this.applyConfig(result.config);
			}
		});
		modal.open();
	}

	// =========================================================================
	// Recognized-source fast path (spec §7m)
	// =========================================================================

	/**
	 * Fingerprint the parsed source against the bundled recipe registry. A confident
	 * match (see recipe-registry `CONFIDENT_MATCH_THRESHOLD`) arms the trust-forward
	 * recognized-source card; no match leaves the ordinary detection flow untouched.
	 */
	private computeRecognizedMatch(): void {
		if (!this.parsedData) {
			this.recognizedMatch = null;
			return;
		}
		// "Import again" (workspace view, spec §7n item 3): the caller pre-armed a
		// specific recipe id. Honor it directly rather than re-fingerprinting — the
		// user already told us which ontology this is. Consumed once.
		if (this.presetRecipeId) {
			const entry = RECIPE_REGISTRY.find((e) => e.id === this.presetRecipeId);
			this.presetRecipeId = null;
			if (entry) {
				this.recognizedMatch = { entry, score: 100 };
				this.plugin.debug.info('wizard', 'recognized-source-preset', `Import again: preset recipe "${entry.id}"`, {
					recipeId: entry.id,
				});
				return;
			}
		}
		this.recognizedMatch = bestRecognizedRecipe(this.parsedData.columns, undefined, this.libraryRecognition);
		if (this.recognizedMatch) {
			this.plugin.debug.info('wizard', 'recognized-source', `Recognized "${this.recognizedMatch.entry.id}" (${this.recognizedMatch.score}% match)`, {
				recipeId: this.recognizedMatch.entry.id,
				score: this.recognizedMatch.score,
			});
		}
	}

	/**
	 * Render the recognized-source card (spec §7m): a calm, trust-forward lead when
	 * a source matches a vetted bundled recipe. One confident primary action, with
	 * the escape hatches right beside it. Returns true when a card was rendered (the
	 * caller then suppresses the ordinary saved-config suggestion for calm).
	 */
	private renderRecognizedSourceCard(container: HTMLElement): boolean {
		if (!this.recognizedMatch || this.recognizedDismissed || this.appliedConfig) return false;
		const { entry } = this.recognizedMatch;
		const yours = entry.origin === 'user';

		const card = container.createEl('div', { cls: 'crosswalker-recognized-card' });
		if (yours) card.addClass('is-yours');

		// Head — recognized name + provenance badge (Built-in vetted).
		const head = card.createEl('div', { cls: 'crosswalker-recognized-head' });
		const titleWrap = head.createEl('div', { cls: 'crosswalker-recognized-titlewrap' });
		const icon = titleWrap.createSpan({ cls: 'crosswalker-recognized-ico' });
		setIcon(icon, yours ? 'bookmark' : 'badge-check');
		const titleText = titleWrap.createEl('div', { cls: 'crosswalker-recognized-titletext' });
		titleText.createEl('div', { cls: 'crosswalker-recognized-eyebrow', text: 'Recognized source' });
		titleText.createEl('div', {
			cls: 'crosswalker-recognized-title',
			text: yours ? `Looks like your recipe "${entry.label}". Use it?` : entry.label,
		});
		const prov: Provenance = yours
			? { origin: 'yours', badge: 'Your recipe', recommended: false, line: `${entry.label}, your recipe` }
			: {
				origin: 'built-in',
				badge: 'Built-in',
				recommended: true,
				line: `${entry.label}, built-in configuration`,
			};
		renderProvenanceBadge(head.createEl('div', { cls: 'crosswalker-recognized-badges' }), prov);

		// What you get — one calm line: rows, the shapes, the destination, and
		// (when live — spec §7m curated defaults) what the enrichment hint adds.
		const rowCount = this.parsedData?.rowCount ?? 0;
		const shapes = summarizeRecipeShapes(entry);
		const dest = resolveDestinationDefault(
			outputRootPath(this.plugin.settings),
			this.sourceFile?.name ?? null,
			entry,
			evidenceJunctionFolder(this.plugin.settings),
		);
		const enrichment = honestEnrichment(entry);
		if (entry.description) card.createEl('p', { cls: 'crosswalker-recognized-desc', text: entry.description });
		if (entry.id.endsWith('-linked')) {
			const existingLine = card.createEl('p', { cls: 'setting-item-description' });
			// Discovery reads note content when the metadata cache is cold. Never
			// infer absence from a missing cache entry or select a refresh target.
			if (this.app?.vault) {
				void discoverImportSets(this.app).then((sets) => {
					const line = existingFrameworkNotice(entry, sets);
					if (line) existingLine.setText(line);
				}).catch(() => {
					existingLine.setText('The vault could not be checked for this framework. Review existing sets before importing.');
				});
			}
		}

		const summary = card.createEl('div', { cls: 'crosswalker-recognized-summary' });
		// Implied parent concepts (CSF categories, ATT&CK parent techniques) become
		// notes too, so a bare row count would understate what lands in the vault.
		const impliedParents = entry.recipe.target.layout?.some((level) => level.mechanism === 'folder' && level.implied_concept);
		const metrics: string[] = [
			`${plural(rowCount, 'row')} to ${plural(rowCount, 'note')}${impliedParents ? ' plus parent notes' : ''}`,
		];
		if (shapes.length) metrics.push(shapes.join(', '));
		metrics.push(`lands in ${dest}`);
		if (enrichment?.children_lists) metrics.push('parents linked to children');
		if (enrichment?.level_hubs === 'notes') metrics.push('an index note per folder');
		if (enrichment?.facet_notes === 'notes') {
			metrics.push(`hub notes for ${entry.recommendedEnrichment.facetField ?? 'facets'}`);
		}
		metrics.forEach((metric, index) => {
			summary.createSpan({
				cls: 'crosswalker-recognized-metric',
				text: index < metrics.length - 1 ? `${metric}; ` : metric,
			});
		});

		// Both exact variants stay available; changing this choice is explicit.
		const alternatives = this.parsedData
			? findRecognizedRecipes(this.parsedData.columns, undefined, this.libraryRecognition)
				.filter((match) => match.score === this.recognizedMatch!.score && match.entry.ontology === entry.ontology)
			: [];
		if (alternatives.length > 1) {
			const choices = card.createEl('div', { cls: 'crosswalker-recognized-alternatives' });
			choices.createEl('span', { text: 'Available configurations: ' });
			for (const match of alternatives) {
				const button = choices.createEl('button', { text: recipeChoiceLabel(match.entry, alternatives.map((item) => item.entry.id)) });
				button.disabled = match.entry.id === entry.id;
				button.addEventListener('click', () => {
					this.recognizedMatch = match;
					this.renderStep();
				});
			}
		}

		// Actions — one confident primary, escape hatches beside it.
		const actions = card.createEl('div', { cls: 'crosswalker-recognized-actions' });
		const importBtn = actions.createEl('button', { cls: 'mod-cta', text: 'Review with this recipe' });
		importBtn.addEventListener('click', () => { void this.startRecognizedRecipe(3); });
		const customizeBtn = actions.createEl('button', { text: 'Adjust layout' });
		customizeBtn.addEventListener('click', () => { void this.startRecognizedRecipe(2); });
		const scratchBtn = actions.createEl('button', { cls: 'crosswalker-recognized-quiet', text: 'Start from scratch' });
		scratchBtn.addEventListener('click', () => {
			this.recognizedDismissed = true;
			this.plugin.debug.info('wizard', 'recognized-dismissed', 'User chose to start from scratch over the recognized recipe', {
				recipeId: entry.id,
			});
			this.renderStep();
		});

		return true;
	}

	/**
	 * Enter the recognized-recipe fast path: load the vetted recipe into a workbench
	 * via `fromRecipe` (the round-trip law — NOT a fresh detection pass) and jump to
	 * the review screen (`toStep` 3) or the workbench (`toStep` 2, "Customize"). The
	 * SAME recipe/render pipeline drives generation; the card just fronts it with trust.
	 */
	private async startRecognizedRecipe(toStep: number): Promise<void> {
		if (!this.recognizedMatch || !this.parsedData) return;
		const { entry } = this.recognizedMatch;
		this.recognizedFastPath = true;
		this.appliedConfig = null;
		this.configMatches = [];
		// Curated defaults (spec §7m): the registry's suggestedFolder becomes the
		// destination (unless a plugin-wide default already overrides it), and any
		// LIVE recommendedEnrichment hint rides along on the seeded mapping.
		// Records the curated ROOT, not a user choice: `destinationEdited` stays
		// false so the breadcrumb still reads as autofilled and stays editable.
		this.curatedDestination = recognizedDestination(
			entry,
			outputRootPath(this.plugin.settings),
			evidenceJunctionFolder(this.plugin.settings),
		);
		// Seed from the COMPLETE canonical recipe. The RecipeDocument keeps every
		// deferred/read-only field while exposing its editable mapping to the workbench.
		// No curated overlay is applied here: an untouched recognized recipe must retain
		// its original identity and target hash.
		this.workbench = this.makeWorkbench(undefined, false, undefined, undefined, entry.recipe, entry.origin === 'user' ? 'user' : 'bundled');
		this.pendingWorkbenchMapping = null;
		this.pendingWorkbenchRecipe = null;
		this.pendingWorkbenchRecipeOrigin = null;
		this.currentStep = toStep;
		this.plugin.debug.info('wizard', 'recognized-recipe-chosen', `Fast path: ${entry.id} → step ${toStep}`, {
			recipeId: entry.id,
			toStep,
		});
		this.scheduleDraftSave();
		// AM-10. One of the three entries into step 3, and the one that skips the
		// step-2 Next gate entirely. Await the vault scan BEFORE the first render:
		// a review screen drawn on `discoveredSets === null` shows no ownership
		// control at all, so there is nothing on screen for the user to click and
		// no way to tell that from a vault with no imports in it.
		if (toStep >= 3) await this.prepareStep3();
		this.renderStep();
	}

	detectFileType() {
		if (!this.sourceFile) return;

		const name = this.sourceFile.name.toLowerCase();
		if (name.endsWith('.csv')) {
			this.sourceType = 'csv';
		} else if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
			this.sourceType = 'xlsx';
		} else if (name.endsWith('.json')) {
			this.sourceType = 'json';
		}
	}

	// =========================================================================
	// Step 2: Configure Columns
	// =========================================================================

	/**
	 * Whether the beta shape workbench should drive step 2 (and feed 3/4).
	 *
	 * B5: also true once a workbench mapping is either constructed
	 * (`this.workbench`) or awaiting construction from a resumed draft
	 * (`this.pendingWorkbenchMapping`) — a draft carrying a workbench mapping
	 * must reconstruct the workbench regardless of how `recognizedFastPath`
	 * was (or wasn't) restored, since `enableShapeWorkbench` defaults false
	 * and is the only OTHER way most users reach this mode. Once `this.
	 * workbench` exists, mode stays sticky for the rest of the flow even
	 * after `pendingWorkbenchMapping` is consumed and cleared.
	 */
	private isWorkbenchMode(): boolean {
		return (
			this.plugin.settings.enableShapeWorkbench
			|| this.recognizedFastPath
			|| this.pendingWorkbenchMapping !== null
			|| !!this.workbench
		) && !!this.parsedData;
	}

	renderStep2_ConfigureColumns(container: HTMLElement) {
		if (this.isWorkbenchMode()) {
			this.renderStep2_Workbench(container);
			return;
		}

		container.createEl('h3', { text: 'Configure columns' });

		if (!this.parsedData) {
			container.createEl('p', { text: 'No data parsed. Please go back and select a file.' });
			return;
		}

		// Show applied config indicator
		if (this.appliedConfig) {
			const configIndicator = container.createEl('div', { cls: 'crosswalker-step2-config-indicator' });
			configIndicator.createEl('span', {
				text: `📋 Pre-filled from: "${this.appliedConfig.name}"`,
				cls: 'crosswalker-config-badge'
			});
			const clearBtn = configIndicator.createEl('button', { text: 'Clear', cls: 'mod-small' });
			clearBtn.addEventListener('click', () => {
				this.appliedConfig = null;
				this.config = {};
				this.configWarnings = [];
				this.renderStep();
			});
		}

		const step2Stats = container.createEl('div', { cls: 'crosswalker-stats-grid crosswalker-preview-stats' });
		for (const [v, l] of [[this.parsedData.rowCount.toLocaleString(), 'rows'], [String(this.parsedData.columns.length), 'columns']] as const) {
			const card = step2Stats.createEl('div', { cls: 'crosswalker-stat-card' });
			card.createEl('div', { text: v, cls: 'crosswalker-stat-value crosswalker-stat-big' });
			card.createEl('div', { text: l, cls: 'crosswalker-stat-label' });
		}
		if (this.suggestedColumns.size > 0 && !this.appliedConfig) {
			const banner = container.createEl('div', { cls: 'crosswalker-suggest-banner' });
			banner.createEl('span', {
				text: `✨ Crosswalker pre-filled ${this.suggestedColumns.size} column role${this.suggestedColumns.size === 1 ? '' : 's'} based on the column names. Review the ✨ rows below and adjust freely.`
			});
		}
		// The two questions every first run asks, answered up front:
		container.createEl('p', {
			text: 'Choose how to use each column. The last column shows an example. Blank cells stay blank unless you choose to repeat a value.',
			cls: 'setting-item-description'
		});

		this.renderIdentityChoice(container);
		this.renderRepeatChoice(container);
		this.renderTrackingChoice(container);

		// Build column mapping lookup from applied config
		const configMapping = this.buildColumnMappingLookup();

		// Import behavior settings. Samples are read once per render, so filtering
		// a wide source does not walk its rows on every keystroke.
		const display = columnDisplay(this.plugin.settings);
		const samplesByColumn = new Map(this.columnInfos.map((ci) =>
			[ci.name, columnSamples(ci, this.parsedData?.rows ?? [], display.samples)]));

		// Search/filter — essential on wide sources (SCF: 369 columns)
		const filterBar = container.createEl('div', { cls: 'crosswalker-column-filter' });
		const filterInput = filterBar.createEl('input', {
			type: 'search',
			value: this.columnFilter,
			attr: { placeholder: display.samples > 0 ? 'Filter columns by name, key, or sample value…' : 'Filter columns by name or key…' }
		});
		filterInput.addEventListener('input', () => {
			this.columnFilter = filterInput.value;
			this.showAllColumns = false;
			renderRows();
		});

		// Column configuration table
		const tableContainer = container.createEl('div', { cls: 'crosswalker-table-container' });
		const table = tableContainer.createEl('table', { cls: 'crosswalker-column-table' });
		const thead = table.createEl('thead');
		const headerRow = thead.createEl('tr');
		headerRow.createEl('th', { text: 'Column' });
		if (display.statistics) headerRow.createEl('th', { text: 'Detected type' });
		if (display.samples > 0) headerRow.createEl('th', { text: 'Sample values' });
		headerRow.createEl('th', { text: 'Use as' });
		headerRow.createEl('th', { text: 'Output key' });
		headerRow.createEl('th', { text: 'In the vault' });
		const colspan = String(headerRow.childElementCount);

		const tbody = table.createEl('tbody');

		// Initialize configs for every column up front (sorting needs them)
		for (const colInfo of this.columnInfos) {
			const colMapping = configMapping.get(colInfo.name.toLowerCase());
			if (!this.columnConfigs.has(colInfo.name)) {
				this.columnConfigs.set(colInfo.name, {
					useAs: colMapping?.useAs || 'frontmatter',
					outputKey: colMapping?.outputKey || this.normalizeKey(colInfo.name)
				});
			}
		}

		/** Live "what this becomes in the vault" mini-preview — the 5-primitive
		 *  grammar (folder | file | heading | tag | wikilink) made visible at the
		 *  exact decision point. */
		const vaultPreview = (cfg: { useAs: string; outputKey: string; folderTemplates?: string[] }, sample: string, columnName: string): string => {
			const v = this.truncate(sample || 'value', 18);
			switch (cfg.useAs) {
				case 'hierarchy': {
					const key = this.classicLevelKeys().get(columnName);
					return key ? `📁 ${v}/, ${key}: ${v}` : `📁 ${v}/`;
				}
				case 'folder-tree': {
					// Show the actual nested path the id parses into, e.g.
					// "DE.AE-02 → 📁 DE/DE.AE/DE.AE-02.md".
					const parts = (cfg.folderTemplates ?? []).map((t) => {
						try { return renderTemplate(t, { [columnName]: sample }); }
						catch { return ''; }
					}).filter(Boolean);
					const tree = [...parts, `${this.truncate(sample || 'id', 14)}.md`].join('/');
					return `📁 ${tree}`;
				}
				case 'title': return `📄 ${v}.md`;
				case 'link': return `[[${v}]]`;
				case 'body': return '¶ note body';
				case 'skip': return 'Not imported';
				default: {
					// Show the key generation will write: an empty key is filled in
					// and a key another column already uses is renamed.
					const resolved = this.parsedData
						? resolveWizardPropertyKeys(this.columnConfigs, this.parsedData.columns).get(columnName)
						: undefined;
					const key = resolved?.key ?? (cfg.outputKey || 'key');
					if (resolved?.adjusted === 'duplicate') return `${key}: ${v} (${resolved.requested} is already used)`;
					if (resolved?.adjusted === 'empty') return `${key}: ${v} (default key)`;
					return `${key}: ${v}`;
				}
			}
		};

		/** Attention hierarchy: special-role + config-mapped columns float to the
		 *  top; the long all-defaults tail collapses on very wide sources. */
		const COLLAPSE_THRESHOLD = 25;
		const DEFAULT_TAIL_SHOWN = 15;

		const renderRows = () => {
			tbody.empty();
			const filter = this.columnFilter.trim().toLowerCase();
			let infos = this.columnInfos;
			if (filter) {
				infos = infos.filter((ci) => {
					const cfg = this.columnConfigs.get(ci.name);
					return ci.name.toLowerCase().includes(filter)
						|| (cfg?.outputKey ?? '').toLowerCase().includes(filter)
						|| (samplesByColumn.get(ci.name) ?? []).some((sv) => String(sv).toLowerCase().includes(filter));
				});
			}
			const isSpecial = (ci: typeof infos[number]) =>
				(this.columnConfigs.get(ci.name)?.useAs ?? 'frontmatter') !== 'frontmatter'
				|| configMapping.has(ci.name.toLowerCase());
			const special = infos.filter(isSpecial);
			const defaults = infos.filter((ci) => !isSpecial(ci));

			let shown = [...special, ...defaults];
			let hidden = 0;
			if (!filter && !this.showAllColumns && infos.length > COLLAPSE_THRESHOLD) {
				const tail = defaults.slice(0, DEFAULT_TAIL_SHOWN);
				hidden = defaults.length - tail.length;
				shown = [...special, ...tail];
			}

			for (const colInfo of shown) renderRow(colInfo);

			if (hidden > 0) {
				const moreRow = tbody.createEl('tr');
				const moreCell = moreRow.createEl('td', { attr: { colspan } });
				const moreBtn = moreCell.createEl('button', {
					text: `Show all columns (${hidden} more, all imported as frontmatter)`,
					cls: 'crosswalker-show-all-btn'
				});
				moreBtn.addEventListener('click', () => {
					this.showAllColumns = true;
					renderRows();
				});
			}
			if (filter && shown.length === 0) {
				const emptyRow = tbody.createEl('tr');
				emptyRow.createEl('td', { text: 'No columns match the filter.', attr: { colspan } });
			}
		};

		const renderRow = (colInfo: ColumnInfo) => {
			const row = tbody.createEl('tr');
			const colMapping = configMapping.get(colInfo.name.toLowerCase());
			const currentConfig = this.columnConfigs.get(colInfo.name)!;

			// Add visual indicator if this column is from config
			if (colMapping) {
				row.addClass('crosswalker-row-from-config');
			}

			// Column name
			const nameCell = row.createEl('td', { cls: 'crosswalker-col-name' });
			nameCell.createEl('span', { text: colInfo.name });
			if (colMapping) {
				nameCell.createEl('span', { text: ' ⚙️', cls: 'crosswalker-config-icon', attr: { title: 'Pre-filled from config' } });
			} else if (this.suggestedColumns.has(colInfo.name)) {
				nameCell.createEl('span', { text: ' ✨', cls: 'crosswalker-config-icon', attr: { title: 'Suggested role: change freely' } });
			}

			// Detected type
			if (display.statistics) {
				const typeCell = row.createEl('td');
				const typeIcon = this.getTypeIcon(colInfo.detectedType);
				typeCell.createEl('span', { text: `${typeIcon} ${colInfo.detectedType}` });
				if (colInfo.hasEmptyValues) {
					typeCell.createEl('span', { text: ' (has blanks)', cls: 'crosswalker-warning' });
				}
			}

			// Sample values
			if (display.samples > 0) {
				const sampleCell = row.createEl('td', { cls: 'crosswalker-samples' });
				const samples = samplesByColumn.get(colInfo.name) ?? [];
				sampleCell.createEl('span', {
					text: samples.map(s => this.truncate(String(s), 20)).join(', '),
					cls: 'setting-item-description'
				});
			}

			// Use as dropdown - pre-fill from config or existing state
			const useAsCell = row.createEl('td');
			const useAsSelect = useAsCell.createEl('select', { cls: 'dropdown' });
			useAsSelect.createEl('option', { text: 'Frontmatter', attr: { value: 'frontmatter' } });
			useAsSelect.createEl('option', { text: 'Hierarchy level', attr: { value: 'hierarchy' } });
			useAsSelect.createEl('option', { text: 'Folder tree (from id)', attr: { value: 'folder-tree' } });
			useAsSelect.createEl('option', { text: 'Note title', attr: { value: 'title' } });
			useAsSelect.createEl('option', { text: 'Crosswalk link', attr: { value: 'link' } });
			useAsSelect.createEl('option', { text: 'Body content', attr: { value: 'body' } });
			useAsSelect.createEl('option', { text: 'Skip', attr: { value: 'skip' } });

			// Set value from stored state
			useAsSelect.value = currentConfig.useAs;

			// Output key (editable) - pre-fill from config or existing state
			const keyCell = row.createEl('td');
			const keyInput = keyCell.createEl('input', {
				type: 'text',
				value: currentConfig.outputKey,
				cls: 'crosswalker-key-input'
			});
			keyInput.placeholder = 'output_key';

			// Live vault preview cell — updates as the role/key change
			const sample = String(colInfo.sampleValues[0] ?? '');
			const previewCell = row.createEl('td', { cls: 'crosswalker-vault-preview' });
			const updatePreview = () => {
				previewCell.setText(vaultPreview(currentConfig, sample, colInfo.name));
			};
			updatePreview();

			// Update state on change (+ refresh the preview in place — no re-render,
			// so dropdown focus survives; re-sorting happens on next full render)
			useAsSelect.addEventListener('change', () => {
				currentConfig.useAs = useAsSelect.value;
				this.refreshTrackingChoice();
				if (useAsSelect.value === 'folder-tree') {
					currentConfig.folderTemplates = deriveIdSplitTemplates(colInfo.name, this.sampleValuesForColumn(colInfo.name));
				}
				this.columnConfigs.set(colInfo.name, currentConfig);
				this.refreshRepeatChoice();
				updatePreview();
				this.scheduleDraftSave();
			});
			keyInput.addEventListener('input', () => {
				currentConfig.outputKey = keyInput.value;
				this.columnConfigs.set(colInfo.name, currentConfig);
				updatePreview();
				this.scheduleDraftSave();
			});
		};

		renderRows();
		if (!display.statistics) return;

		// Unique values summary — stat-card grid (one card per column)
		const statsHeading = container.createEl('h4', { text: 'Column statistics' });
		statsHeading.addClass('crosswalker-stats-heading');
		container.createEl('p', {
			text: 'Cardinality of each column. Low unique counts often work well as hierarchy levels; high counts are typically frontmatter or skipped.',
			cls: 'setting-item-description crosswalker-stats-hint'
		});
		const statsGrid = container.createEl('div', { cls: 'crosswalker-stats-grid' });

		const totalRows = this.parsedData?.rowCount ?? 0;
		for (const colInfo of this.columnInfos) {
			const card = statsGrid.createEl('div', { cls: 'crosswalker-stat-card' });
			card.createEl('div', { text: colInfo.name, cls: 'crosswalker-stat-label' });
			card.createEl('div', {
				text: colInfo.uniqueCount.toLocaleString(),
				cls: 'crosswalker-stat-value'
			});
			const meta = card.createEl('div', { cls: 'crosswalker-stat-meta' });
			meta.createEl('span', { text: 'Unique' });
			if (totalRows > 0) {
				const pct = Math.round((colInfo.uniqueCount / totalRows) * 100);
				meta.createEl('span', {
					text: `, ${pct}% of rows`,
					cls: 'crosswalker-stat-pct'
				});
			}
			if (colInfo.hasEmptyValues) {
				card.createEl('div', { text: 'Has blanks', cls: 'crosswalker-stat-warning' });
			}
		}
	}

	// =========================================================================
	// Step 2 (beta): the shape workbench
	// =========================================================================

	/** Render the shape-first workbench in place of the classic column table. */
	private renderStep2_Workbench(container: HTMLElement): void {
		if (!this.parsedData) {
			container.createEl('p', { text: 'No data parsed. Please go back and select a file.' });
			return;
		}
		container.createEl('h3', { text: 'Map the shapes' });
		container.createEl('p', {
			text: 'Pick how each detected shape lands in your vault.',
			cls: 'setting-item-description crosswalker-wb-subtitle',
		});
		// The longer explainer is a dismissible one-line hint (spec §7j #5), so the
		// header stays a single title + subtitle after the first read.
		if (!this.workbenchHintDismissed) {
			const hint = container.createEl('div', { cls: 'crosswalker-wb-hint' });
			hint.createEl('span', {
				cls: 'crosswalker-wb-hint-text',
				text: 'Accept the defaults for a good vault, or open a mapping to fine-tune. The preview on the right updates live.',
			});
			const x = hint.createEl('button', { cls: 'crosswalker-wb-hint-x', attr: { 'aria-label': 'Dismiss hint' } });
			setIcon(x, 'x');
			x.addEventListener('click', () => { this.workbenchHintDismissed = true; this.renderStep(); });
		}

		const sig = this.parsedData.columns.join('|');
		if (!this.workbench || this.workbench.columnsSignature() !== sig) {
			// Draft resume (spec §7i, M8): seed from the persisted mapping +
			// columnDests/dismissed once, then clear them so a later column-
			// signature change re-instantiates fresh.
			const initialMapping = this.pendingWorkbenchMapping ?? undefined;
			const initialRecipe = this.pendingWorkbenchRecipe ?? undefined;
			const recipeOrigin = this.pendingWorkbenchRecipeOrigin ?? 'legacy';
			const initialColumnDests = this.pendingColumnDests ?? undefined;
			const initialDismissed = this.pendingDismissed ?? undefined;
			this.pendingWorkbenchMapping = null;
			this.pendingWorkbenchRecipe = null;
			this.pendingWorkbenchRecipeOrigin = null;
			this.pendingColumnDests = null;
			this.pendingDismissed = null;
			this.workbench = this.makeWorkbench(
				initialMapping,
				!initialRecipe,
				initialColumnDests,
				initialDismissed,
				initialRecipe,
				recipeOrigin,
			);
		}
		this.renderIdentityChoice(container);
		this.renderRepeatChoice(container);
		this.renderTrackingChoice(container);
		this.workbench.render(container.createDiv());
	}

	/**
	 * Construct a workbench over the current parsed source. `initialMapping` seeds
	 * the model directly (draft resume, or a recognized recipe via `fromRecipe`);
	 * `seedColumnDefaults: false` keeps a recipe-seeded workbench emitting EXACTLY
	 * the vetted recipe — no auto-added per-column properties (spec §7m).
	 * `initialColumnDests`/`initialDismissed` restore the M8 draft-resume state
	 * (the demoted "all columns" table + dismissed evidence keys); both are
	 * `undefined` outside a draft resume.
	 */
	private makeWorkbench(
		initialMapping?: ImportMapping,
		seedColumnDefaults = true,
		initialColumnDests?: Record<string, ColumnDest>,
		initialDismissed?: string[],
		initialRecipe?: CrosswalkerImportRecipe,
		recipeOrigin: RecipeDocumentOrigin = 'bundled',
	): MappingWorkbench {
		// Adaptive placement default: a vault running a folder-notes plugin has
		// already chosen how parents should live — match it (pure helper over
		// the enabled community-plugin ids).
		// @ts-expect-error internal plugins API (enabledPlugins is a Set<string>)
		const enabled: Set<string> = this.app.plugins?.enabledPlugins ?? new Set();
		return new MappingWorkbench({
			parsedData: this.parsedData!,
			columnInfos: this.columnInfos,
			outputPath: this.currentOutputPath(),
			debug: this.plugin.debug,
			defaultPresetId: 'browsable-framework',
			initialMapping,
			initialRecipe,
			recipeOrigin: initialRecipe ? recipeOrigin : undefined,
			sourceOntology: initialRecipe?.source.ontology ?? this.sourceFile?.name ?? this.parsedData?.sheetName ?? 'source',
			seedColumnDefaults,
			jsonNest: this.jsonNest,
			initialColumnDests,
			initialDismissed,
			defaultParentNote: preferredParentNote(enabled),
			waypointDetected: detectWaypointPlugin(enabled),
			// Vault-level Connections defaults (settings § Connections). Ignored by
			// the workbench whenever `initialMapping` is set (recognized recipe /
			// draft resume both outrank vault defaults in the precedence chain).
			vaultDefaults: this.plugin.settings.defaultEnrichment,
			columnDisplay: () => columnDisplay(this.plugin.settings),
			onChange: () => {
				if (typeof __DEBUG__ !== 'undefined' ? __DEBUG__ : true) {
					this.plugin.debug.trace('wizard', 'workbench-change', 'Workbench model changed');
				}
				// A user edit to a recipe-seeded workbench downgrades the fast-path
				// provenance from "Built-in vetted" to "Custom (based on <recipe>)".
				if (this.recognizedFastPath) this.recognizedEdited = true;
				this.refreshTrackingChoice();
				this.refreshRepeatChoice();
				if (this.savedRecipeName) {
					this.savedRecipeName = null;
					this.setSaveRecipeLabels();
				}
				this.scheduleDraftSave();
			},
		});
	}

	/**
	 * Step 3 in workbench mode: a true review screen (spec §7j #1). No workbench
	 * re-render — a focused read-only recap that answers WHERE / WHAT / WHY at a
	 * glance: destination block → shape-map recap → headline stats → deviation
	 * banner → provenance line.
	 */
	private renderStep3_WorkbenchReview(container: HTMLElement): void {
		container.createEl('h3', { text: 'Review and confirm' });
		container.createEl('p', {
			text: 'Where it lands, what gets made, and why these settings. Change anything, then generate.',
			cls: 'setting-item-description',
		});
		if (this.jsonWhere.trim()) {
			container.createEl('p', {
				text: 'Preview uses unfiltered source samples. Your filter is applied during generation.',
				cls: 'setting-item-description',
			});
		}
		if (!this.workbench) {
			container.createEl('p', { text: 'Go back and configure the mapping first.' });
			return;
		}

		// (a) Destination block — WHERE. The vault work behind it (`prepareStep3`)
		// is armed once in `renderStep`, so every route into step 3 gets the same
		// answer and this render stays synchronous.
		this.renderDestinationBlock(container);
		this.renderImportSetReview(container);
		this.renderIdentityReview(container);
		this.renderTrackingReview(container);

		// (b) Shape-map recap table (moved here from step 4) — WHAT.
		container.createEl('h4', { text: 'Your shape map' });
		const recap = buildShapeMapRecap(this.workbench.getMapping(), this.importedRowCount());
		const table = container.createEl('table', { cls: 'crosswalker-shape-map' });
		const thead = table.createEl('thead').createEl('tr');
		for (const h of ['From your file', 'Becomes', 'Count']) thead.createEl('th', { text: h });
		const tbody = table.createEl('tbody');
		for (const r of recap) {
			const tr = tbody.createEl('tr');
			tr.createEl('td', { cls: 'mono', text: r.from });
			tr.createEl('td', { text: r.becomes });
			tr.createEl('td', { text: r.count });
		}

		// (b½) The numeric plan — "what will be created" from the FULL parse, not
		// just the preview sample (2026-07-11 ICSB audit gap #2, `emit.py plan`
		// parity). Cheap: computePlan() never calls render().
		this.renderPlanLine(container);

		// (c) Headline stat chips.
		const preview = this.workbench.computePreview();
		const statRow = container.createEl('div', { cls: 'crosswalker-stats-grid crosswalker-preview-stats' });
		const stat = (icon: string, value: number, label: string) => {
			const card = statRow.createEl('div', { cls: 'crosswalker-stat-card' });
			const valueRow = card.createEl('div', { cls: 'crosswalker-stat-value' });
			const ico = valueRow.createSpan({ cls: 'crosswalker-wb-ico crosswalker-stat-ico' });
			setIcon(ico, icon);
			valueRow.createSpan({ text: value.toLocaleString() });
			card.createEl('div', { text: label, cls: 'crosswalker-stat-label' });
		};
		const noteCount = this.importedRowCount();
		let folders = 0;
		let links = 0;
		if (preview) {
			const folderSet = new Set<string>();
			for (const a of preview.addresses) {
				const parts = a.address.primary.path.split('/');
				parts.slice(0, -1).forEach((_, i) => folderSet.add(parts.slice(0, i + 1).join('/')));
				links += Object.values(a.address.frontmatter).filter((v) => typeof v === 'string' && v.startsWith('[[')).length;
			}
			folders = folderSet.size;
		}
		stat('file-text', noteCount, 'notes');
		stat('folder', folders, 'folders (in sample)');
		stat('link', links, 'links (in sample)');

		// (d) Deviation banner — or a BLOCKING preview-build error (B2). Step 3 is
		// the trust checkpoint; a mapping that can't actually generate (most
		// commonly the single-structural-mapping guard tripping) must never read
		// as a clean 0-deviation state here.
		const previewError = this.workbench.getPreviewError();
		if (previewError) {
			this.renderPreviewErrorBanner(container, previewError);
		} else if (preview && preview.perRow.length) {
			this.renderDeviationBanner(container, preview.perRow, preview.total);
		}

		// (e) Provenance line — WHY TRUST.
		this.renderProvenanceLine(container);
	}

	/**
	 * The numeric plan line (spec: "what will be created", 2026-07-11 ICSB
	 * audit gap #2). Unlike the sample-scoped stat cards above (explicitly
	 * labeled "in sample"), this reads the FULL parsed source — cheaply,
	 * without calling render() per row (see mapping/plan.ts). Estimated
	 * figures get a leading `~` so nothing here claims false precision.
	 */
	private renderPlanLine(container: HTMLElement): void {
		if (!this.workbench || !this.parsedData) return;
		const rows = this.importedRows();
		const plan = computePlan(this.workbench.getMapping(), rows, this.importedRowCount());
		const fmt = (p: { count: number; exact: boolean }, label: string): string =>
			`${p.exact ? '' : '~'}${p.count.toLocaleString()} ${label}`;
		const parts = [
			fmt(plan.notes, 'notes'),
			fmt(plan.folders, 'folders'),
			fmt(plan.facetHubs, 'facet hubs'),
			fmt(plan.folderIndexNotes, 'index notes'),
			fmt(plan.links, 'links'),
		];
		const line = container.createEl('p', { cls: 'crosswalker-plan-line' });
		line.createSpan({ text: 'What will be created: ' });
		line.createSpan({ text: parts.join(', ') });
		line.createEl('span', {
			cls: 'crosswalker-plan-line-note',
			text: rows.length > 0 ? ' (figures marked ~ are estimates from the full file)' : ' (streamed source; only the note count is known before generating)',
		});
	}

	/**
	 * The one place that answers "where does this import land". Every write path,
	 * preview, tree, breadcrumb and ownership check reads THIS, so what the user is
	 * shown is always what gets written (and two surfaces can never disagree).
	 *
	 * Precedence, highest first:
	 *   1. refreshing an existing set: that set's own root, which nothing overrides
	 *   2. the user typed a destination (the new-set branch only)
	 *   3. a curated recipe's suggested folder
	 *   4. the derived per-import root
	 *
	 * A REFRESH NEVER DERIVES A ROOT, and that is the whole rule. A derived root is
	 * a pure function of (global output path, source file name), which is right for
	 * a first import and wrong for every refresh where the source was renamed or
	 * where the notes predate the per-import root rule and sit in the flat shared
	 * folder. Landing a refresh anywhere other than where its own notes live does
	 * not relocate them: it writes a SECOND copy of the import beside the first and
	 * reports paths the user has never seen. So the destination for a refresh is a
	 * property of the set, read from what the set already owns, never inferred from
	 * this source. Moving a set to a different folder is a separate, explicit
	 * operation with its own confirmation, not something an import decides.
	 *
	 * Stays synchronous and side-effect-free: every surface reads it, several times
	 * per render. `prepareStep3` does the vault work once, off to the side, and
	 * leaves the answer in `discoveredSets`.
	 */
	private currentOutputPath(): string {
		// AM-63 (2026-09-04). THROUGH THE ONE NORMALIZER, at the one place every
		// surface reads.
		//
		// Failure mode prevented: a guard comparing a raw typed string against
		// normalized vault paths. The destination is free text, and the occupancy
		// check that stops a new import set landing in another set's folder built its
		// prefix from it with a local `.trim().replace(/\/+$/, '')` - a fraction of
		// one of the four mutations a vault path actually receives. `Frameworks//NIST`
		// typed over an occupied `Frameworks/NIST` matched no vault path, the guard
		// reported the folder free, and the engine then normalized the same string and
		// minted a second set into the first one's folder. A backslash and a pasted
		// non-breaking space reach the same place.
		//
		// Normalizing HERE also makes the string the wizard displays the string the
		// engine writes, which is the rule this accessor exists for.
		return normalizeFolderSetting(this.currentOutputPathRaw());
	}

	/**
	 * The destination AS CHOSEN, before normalization. Private and used by exactly
	 * one caller: nothing may compare this against a vault path, which is the whole
	 * point of AM-63.
	 */
	private currentOutputPathRaw(): string {
		const refreshRoot = this.refreshTargetRoot();
		if (refreshRoot) return refreshRoot;
		if (this.destinationEdited) {
			const chosen = this.outputPath.trim();
			if (chosen) return chosen;
		}
		return this.curatedDestination
			?? deriveDestinationDefault(outputRootPath(this.plugin.settings), this.sourceFile?.name ?? null);
	}

	/** The discovered set this import is refreshing, or null when minting a new one. */
	private refreshTargetSet(): DiscoveredImportSet | null {
		const choice = this.importSetChoice;
		if (!choice || typeof choice === 'string') return null;
		// AM-10. Undiscovered reads as "not refreshing" here on purpose: this is a
		// synchronous display helper called several times per render, and the
		// fail-closed lives at the two places that decide something, which are
		// `selectedImportSet` and `newSetOccupancyProblem`. A choice cannot be set
		// before discovery in any case, because the only control that sets one is
		// drawn from the discovered list.
		if (this.discoveredSets === null) return null;
		return this.discoveredSets.find((set) => set.id === choice.id) ?? null;
	}

	/** Where a refresh writes: the set's own root, or null when not refreshing. */
	private refreshTargetRoot(): string | null {
		return this.refreshTargetSet()?.root ?? null;
	}

	/**
	 * A-3: the set being refreshed exists but its notes do not share one folder, so
	 * there is no root to write back to. Fail closed rather than guess: a guessed
	 * root is exactly the second-copy failure the rule above exists to prevent.
	 */
	private refreshRootProblem(): string | null {
		return refreshRootProblem(this.refreshTargetSet());
	}

	/**
	 * A-6: a NEW set must not be minted into a folder another set already owns.
	 * Two sets sharing one root collide on hub paths forever, and the collision is
	 * invisible until a later refresh reports notes it never wrote. One check, fail
	 * closed, and the destination is editable on this branch so the user has an out.
	 *
	 * Only stamped ownership counts. Legacy notes carry no import_set block and are
	 * deliberately outside every set, so a legacy flat vault does not block a second
	 * framework from landing in its own derived root.
	 */
	private newSetOccupancyProblem(): string | null {
		if (this.refreshTargetSet()) return null;
		// AM-10. Nothing discovered yet is not "the folder is free". Say so, rather
		// than returning a clean bill of health nobody checked for; `selectedImportSet`
		// fails closed on the same state, so this only decides which message shows.
		if (this.discoveredSets === null) {
			return this.indexingBlocked ?? this.setDiscoveryError ?? ImportFlow.STILL_INDEXING;
		}
		const sets = this.discoveredSets;
		if (sets.length === 0) return null;
		// AM-63. The accessor already returns the one normalized spelling; the local
		// second spelling that used to be here is what let this guard miss.
		const root = this.currentOutputPath();
		if (!root) return null;
		// Compare case-folded: Windows and macOS file systems treat `NIST-mini` and
		// `nist-mini` as one folder, so a case-only difference is the same collision.
		const prefix = `${root}/`.toLowerCase();
		let occupiedAs: string | null = null;
		const occupant = sets.find((set) => set.paths.some((path) => {
			if (!path.toLowerCase().startsWith(prefix)) return false;
			occupiedAs = path.slice(0, root.length);
			return true;
		}));
		if (!occupant) return null;
		if (occupiedAs !== null && occupiedAs !== root) {
			return `${root} is the same folder as ${occupiedAs} on Windows and macOS, and ${occupiedAs} already holds notes from the import set ${this.setDisplayName(occupant)}. Choose another folder for this import, or refresh that set instead.`;
		}
		return `${root} already holds notes from the import set ${this.setDisplayName(occupant)}. Choose another folder for this import, or refresh that set instead.`;
	}

	/**
	 * What this source stamps onto the notes it writes: the recipe id and the
	 * ontology prefix its curies carry. Both are read off the SAME recipe
	 * generation will use, and the ontology is slugified exactly the way
	 * generation slugifies it, so a comparison against a stamped note is
	 * like-for-like rather than nearly-like.
	 *
	 * Returns nulls for anything unbuildable (a workbench mapping mid-edit, a
	 * recipe that fails its guards). Nulls match nothing, so the answer degrades to
	 * "new set", which is the safe direction: a new set owns nothing and can
	 * therefore damage nothing.
	 */
	/** An untouched nested stack preset must generate from the vetted document, not
	 * a workbench serialization that can spuriously assign a `-custom` ID. Edits
	 * still use the workbench and cannot refresh a set owned by another recipe. */
	private effectiveWorkbenchRecipe(): Recipe {
		// Save as recipe rebinds the workbench. After that, the library copy
		// owns this run even though we still recognize the original source.
		if (this.recognizedFastPath && !this.recognizedEdited && this.workbench?.getRecipeDocument().origin === 'bundled' &&
			(this.recognizedMatch?.entry.id.endsWith('-nested') || this.recognizedMatch?.entry.id.endsWith('-linked'))) {
			return this.recognizedMatch.entry.recipe as unknown as Recipe;
		}
		if (!this.workbench) throw new Error('Open the mapping workbench before generating.');
		return this.workbench.buildRecipe();
	}

	/** Source shaping is asynchronous; review and generation read this same proposal. */
	private preparedIdentityRows: Awaited<ReturnType<typeof candidateSourceRows>> | null = null;
	private identityClaims: Set<string> | null = null;
	private identityCandidateCache = new Map<string, Set<string>>();
	/** The rows each cached plan refuses, keyed by the plan's own claim set. */
	private identityRefusals = new WeakMap<Set<string>, readonly RefusedRow[]>();
	private identityCandidateSignature = '';
	private identityCandidateRows: unknown = null;
	private identityPlanningProblem: string | null = null;

	private identityRecipeInputs() {
		if (!this.parsedData) return null;
		try {
			const workbenchMode = this.isWorkbenchMode() && !!this.workbench;
			const config = workbenchMode ? this.buildWorkbenchConfig()
				: buildConfigFromWizardState(this.columnConfigs, this.parsedData.columns, this.appliedConfig?.config?.mapping?.filename);
			const resolved = workbenchMode ? this.effectiveWorkbenchRecipe()
				: legacyConfigToRecipe(config as ImportRecipe, { sourceFileName: this.sourceFile?.name });
			const where = this.presetSourceWhere ?? shorthandToSourceExpression(this.jsonWhere);
			const recipe = where ? { ...resolved, source: { ...resolved.source, where } } : resolved;
			return { recipe, config };
		} catch {
			// A draft mapping may not yet be buildable. Generation retains its own
			// validation; ownership discovery must still populate the chooser.
			return null;
		}
	}

	private candidateIdentities(importSet?: DiscoveredImportSet): Set<string> {
		const inputs = this.identityRecipeInputs();
		if (!inputs || !this.parsedData) return new Set();
		if (!this.preparedIdentityRows && !isEagerRows(this.parsedData.rows)) {
			// Generation released the review materialization. An unavailable stream
			// is not an empty source, including when a failed run returns to review.
			this.identityPlanningProblem = 'Identifiers need checking again. Review the source, then try importing again.';
			return new Set();
		}
		const rows = this.preparedIdentityRows?.rows ?? (isEagerRows(this.parsedData.rows) ? this.parsedData.rows : []);
		const signature = JSON.stringify([inputs, this.currentOutputPath(), this.newSetIdentityColumn()]);
		if (signature !== this.identityCandidateSignature || rows !== this.identityCandidateRows) {
			this.identityCandidateCache.clear();
			this.identityPlanningProblem = null;
			this.identityCandidateSignature = signature;
			this.identityCandidateRows = rows;
		}
		const key = importSet ? JSON.stringify([importSet.scheme === 'set-qualified-v1' ? importSet.id : '', importSet.scheme, importSet.ontology, importSet.derivation, importSet.identity_column, importSet.tracking_columns, importSet.nest_identity, importSet.outline_identity]) : 'new';
		const cached = this.identityCandidateCache.get(key);
		if (cached) return cached;
		try {
			const { claims, refusedRows } = candidateRunIdentities(rows, inputs.recipe, {
				basePath: this.currentOutputPath(), config: inputs.config, importSet, identityColumn: this.newSetIdentityColumn(),
				checkNoteNames: this.isOwnFlatList(),
				streamed: !isEagerRows(this.parsedData.rows),
				rowNumbers: this.preparedIdentityRows?.rowNumbers,
				...(this.isWorkbenchMode() && this.workbench ? {
					facetsForRow: (row: Record<string, unknown>) => deriveFacetMemberships(this.workbench!.getMapping(), row),
				} : {}),
			});
			this.identityRefusals.set(claims, refusedRows);
			this.identityCandidateCache.set(key, claims);
			return claims;
		} catch (error) {
			// Only the typed missing-value condition means columns were unavailable.
			// Invalid filters and planner defects need their own cause.
			const missingColumn = error instanceof RenderError && error.code === 'MISSING_TEMPLATE_VALUE';
			if (missingColumn) {
				if (!importSet) this.identityPlanningProblem = 'Set-suffixed: the recipe needs columns this source could not supply. Review the column choices before importing.';
			} else {
				this.plugin.debug.error('wizard', 'identity-plan-failed', 'Could not check this import for overlapping identifiers', { error: String(error) });
				if (!importSet) this.identityPlanningProblem = 'Set-suffixed: the recipe could not be checked for overlapping identifiers. Review the recipe and column choices, then try the import again.';
			}
			const empty = new Set<string>();
			this.identityCandidateCache.set(key, empty);
			return empty;
		}
	}

	private newSetIdentityExplanation(omitPlain = false): string {
		const candidates = this.candidateIdentities();
		if (this.identityPlanningProblem) return this.identityPlanningProblem;
		const sets = this.discoveredSets ?? [];
		return newSetIdentitySummary(candidates, this.identityClaims ?? new Set(sets.flatMap((set) => [...set.curies])),
			sets, (set) => this.setDisplayName(set), this.importSetChoice === 'new-set-qualified', omitPlain);
	}

	private sourceIdentityKeys(): { recipeId: string | null; ontologyPrefix: string | null } {
		const none = { recipeId: null, ontologyPrefix: null };
		if (!this.parsedData) return none;
		try {
			const workbenchMode = this.isWorkbenchMode() && !!this.workbench;
			const config = workbenchMode
				? this.buildWorkbenchConfig()
				: buildConfigFromWizardState(this.columnConfigs, this.parsedData.columns, this.appliedConfig?.config?.mapping?.filename);
			const recipe = workbenchMode && this.workbench
				? this.effectiveWorkbenchRecipe()
				// AM-1: the SAME source file name generation passes (doGenerate's
				// `sourceFileName`), so the ontology compared here is the ontology
				// that will be stamped. Omitting it would compare the sentinel
				// against a stem and match nothing, which mints a duplicate set.
				: legacyConfigToRecipe(config as ImportRecipe, { sourceFileName: this.sourceFile?.name });
			// Mirrors generateNotes' `provenanceRecipeId`: a workbench import passes a
			// recipeOverride and stamps the recipe's own id; a classic import stamps
			// the applied config's id when it has one.
			const recipeId = workbenchMode ? recipe.recipe : (this.appliedConfig?.id ?? recipe.recipe);
			// Mirrors generateNotes' `ontologyId`, slugified the same way. Deliberately
			// the UNQUALIFIED prefix: AM-13's set-qualified form depends on a set id
			// that does not exist yet at this point, and both readers below want the
			// bare ontology. The offer compares it against a set's pin; the new-set
			// decision compares exact candidate identities against existing claims.
			const ontologyId = resolveRunOntology(recipe, undefined, config.name ?? LEGACY_ONTOLOGY_SENTINEL);
			return {
				recipeId: recipeId ?? null,
				ontologyPrefix: slugifyForCurie(ontologyId),
			};
		} catch {
			return none;
		}
	}

	/**
	 * AM-5. The ONE set this source may be OFFERED as a refresh target, or null.
	 *
	 * An offer, never a default. Matching a source to a set is a guess about
	 * ownership, and the facts available to guess with are not owned by one
	 * framework each: bundled recipes share ontology labels, a re-used saved
	 * config gives two frameworks one recipe id, and two vendor exports both
	 * named `controls.csv` share a file stem. A wrong guess writes one framework
	 * into another and orphans the first, which is the worst thing this product
	 * can do, so the guess only ever puts a button on screen.
	 *
	 * Requires a REAL ontology on the source side: a sentinel means `nobody told
	 * us`, and a placeholder stamped on every nameless classic import
	 * distinguishes nothing. Several candidates produce no offer either, because
	 * `which one` is exactly the question a guess cannot answer.
	 */
	private offeredRefreshSet(sets: readonly DiscoveredImportSet[], reasons = new Map<string, string>()): DiscoveredImportSet | null {
		const prefix = this.sourceIdentityKeys().ontologyPrefix;
		if (prefix === null || ImportFlow.isIdentitySentinel(prefix)) return null;
		const column = this.newSetIdentityColumn();
		const rows = this.preparedIdentityRows?.rows;
		// A declared ID column must pass the same test even if the filenames match.
		const same = sets.filter(set => !(column && set.identity_column) &&
			(slugifyForCurie(set.ontology ?? '') === prefix || set.ontologyPrefixes.includes(prefix)));
		const candidates = identityOverlappingSets(same, set => this.candidateIdentities(set));
		if (candidates.length > 1) return null;
		if (column && rows && this.parsedData) {
			const cached = this.spreadsheetMatches.get(rows);
			const matches = cached && cached.column === column && cached.sets === sets ? cached.matches
				: this.matchSpreadsheetIds(sets, rows, column, this.parsedData.columns);
			this.spreadsheetMatches.set(rows, { column, sets, matches });
			if (matches.size + candidates.length > 1) return null;
			for (const [set, reason] of matches) {
				reasons.set(set.id, reason);
				return set;
			}
		}
		return candidates[0] ?? null;
	}

	// Let the source rows go when the wizard releases its review materialization.
	private spreadsheetMatches = new WeakMap<object, {
		column: string; sets: readonly DiscoveredImportSet[]; matches: Map<DiscoveredImportSet, string>;
	}>();

	private matchSpreadsheetIds(sets: readonly DiscoveredImportSet[], rows: readonly Record<string, unknown>[], column: string, headers: string[]): Map<DiscoveredImportSet, string> {
		const matches = new Map<DiscoveredImportSet, string>();
		const ids = new Set<string>();
		for (const row of rows) {
			if (!columnNamesRow(row)) continue;
			const id = identityColumnValue(row, column);
			if (id !== null) ids.add(injectiveDeclaredIdLocalPart(id));
		}
		for (const set of sets) {
			if (!set.identity_column || !set.ontology || ImportFlow.isIdentitySentinel(slugifyForCurie(set.ontology))) continue;
			const found = findIdentityHeader(set.identity_column, headers);
			if (!('header' in found) || found.header !== column) continue;
			const controls = set.controlCuries ?? set.curies;
			const minimum = Math.max(2, Math.floor(Math.max(ids.size, controls.size) / 2) + 1);
			if (ids.size < minimum || controls.size < minimum) continue;
			const prefix = curiePrefixFor(set, set.ontology);
			let count = 0;
			for (const id of ids) if (controls.has(`${prefix}:${id}`)) count++;
			if (count >= minimum) matches.set(set, `${count} of ${ids.size} IDs match`);
			if (matches.size > 1) break;
		}
		return matches;
	}

	/**
	 * Is this identity value a placeholder rather than a fact?
	 *
	 * The literals live at their mint site (`legacy-recipe-shim.ts`) and are
	 * imported, never retyped: a second copy is a copy that drifts, and a drifted
	 * copy silently re-admits the placeholder. Both the raw form and the
	 * slugified form are covered because an ontology reaches this test after
	 * `slugifyForCurie` (that is how it is compared against stamped curies).
	 */
	private static readonly IDENTITY_SENTINEL_FORMS: ReadonlySet<string> = new Set([
		...IDENTITY_SENTINELS,
		...IDENTITY_SENTINELS.map((value) => slugifyForCurie(value)),
	]);

	private static isIdentitySentinel(value: string | null): boolean {
		return value !== null && ImportFlow.IDENTITY_SENTINEL_FORMS.has(value);
	}

	/*
	 * AM-5. THE PRESELECT USED TO LIVE HERE, AND NOTHING REPLACES IT.
	 *
	 * A refresh is chosen, never guessed. Every version of this method picked a
	 * refresh target for the user out of facts stamped on existing notes: first
	 * whichever set shared the destination folder, then whichever set shared the
	 * source's recipe id or ontology. Four passes failed at it, because none of
	 * those facts names an owner. Recipe ids name instructions, not ownership;
	 * bundled recipes share ontology labels across frameworks; file stems
	 * collide. Each version narrowed the guess and each one still guessed.
	 *
	 * The failure mode is not symmetric, which is why refining it was the wrong
	 * move. Guessing `new set` when the user meant refresh costs a duplicate
	 * folder the user can see and delete. Guessing `refresh` when the user meant
	 * a new framework overwrites another framework in place and reports the
	 * originals as orphans, and by then the notes are gone. So the default is
	 * always the harmless one, and the only route into a refresh is a click
	 * (`offeredRefreshSet` above suggests one; `renderImportSetReview` lists
	 * every set so any of them can be picked deliberately).
	 */

	/**
	 * Everything step 3 needs to answer "where does this land and what does it
	 * own", resolved ONCE per source.
	 *
	 * Step 3 is reachable three ways (Next from step 2, the recognized-recipe fast
	 * path, and a draft resume), and step 4 is reachable directly from a draft
	 * resume, so this is armed from the renderer rather than from one navigation
	 * arm: a hook on the Next path alone leaves the other entries on the new-set
	 * default without ever having looked at the vault.
	 *
	 * `force` re-runs a settled answer, which is what the Next button needs after a
	 * cold-cache refusal: the user waited, so ask again.
	 */
	private async prepareStep3(force = false): Promise<{ ok: boolean; changed: boolean }> {
		const inputs = this.identityRecipeInputs();
		const signature = `${this.sourceFile?.name ?? ''}::${this.parsedData?.rowCount ?? -1}::${JSON.stringify(inputs)}`;
		if (this.step3InFlight) return { ok: this.indexingBlocked === null, changed: false };
		if (!force && this.step3Signature === signature) {
			return { ok: this.indexingBlocked === null, changed: false };
		}
		// Same seam the destination tests rely on: a flow constructed without a real
		// vault has nothing to discover and nothing to block on.
		const app = this.app as App | undefined;
		if (!app?.vault?.getMarkdownFiles || !app.metadataCache) {
			// AM-10. An EMPTY list, not null. "There is no vault" is a complete
			// answer to "what sets exist", so it must not read as "we have not
			// looked yet" - the readers below fail closed on that, and this seam
			// would then block a flow that has nothing to block on.
			this.discoveredSets = [];
			this.setDiscoveryError = null;
			this.indexingBlocked = null;
			this.step3Signature = signature;
			return { ok: true, changed: false };
		}

		this.step3InFlight = true;
		if (this.step3SourceSignature !== signature) {
			// A different source is a different question, so the previous answer to
			// "refresh or new" no longer applies.
			//
			// AM-5. Clearing the choice returns to the ONLY default there is: a new
			// set. Nothing recomputes a preselect afterwards, so a choice carried
			// over from the previous file would be the last surviving guess about
			// ownership, and it would be a guess made about a different source.
			this.step3SourceSignature = signature;
			this.importSetChoice = null;
			// Run again: the click on the set's row was the user's choice, made
			// for whichever file they run again with. It holds until they pick
			// another set on review.
			if (this.runAgain && !this.runAgainSetOverridden) this.importSetChoice = { id: this.runAgain.importSetId };
		}
		// Recorded BEFORE the work, not after it succeeds. A throw that left this
		// unset would re-run a whole-vault scan on every re-render of the review
		// screen, which on a shared machine is the expensive failure mode.
		this.step3Signature = signature;
		const before = this.step3StateKey();
		try {
			if (!(await this.ensureVaultIndexed(app))) {
				this.indexingBlocked = ImportFlow.STILL_INDEXING;
				this.discoveredSets = null;
				this.setDiscoveryError = null;
				// A refusal is not a settled answer: let the next entry ask again.
				this.step3Signature = null;
				return { ok: false, changed: before !== this.step3StateKey() };
			}
			this.indexingBlocked = null;
			try {
				this.discoveredSets = await discoverImportSets(app, undefined);
				this.updateSpreadsheet();
				this.preparedIdentityRows = inputs && this.parsedData
					? await candidateSourceRows(this.parsedData, inputs.recipe) : null;
				this.identityClaims = await discoverIdentityClaims(app, this.discoveredSets);
				this.setDiscoveryError = null;
				// The set list names the recipe that made each set. Without the
				// saved recipes loaded, a set made by one would read "an unsaved
				// recipe", which is untrue.
				await this.loadLibraryRecognition();
			} catch (error) {
				// Malformed provenance on any note in the vault throws here. Surface it
				// instead of proceeding on a partial picture: choosing an owner from a
				// list that threw is how a refresh writes into the wrong set.
				this.discoveredSets = null;
				this.setDiscoveryError = error instanceof Error ? error.message : String(error);
				this.plugin.debug.warn('wizard', 'set-discovery-failed', 'Whole-vault import set discovery failed', {
					error: this.setDiscoveryError,
				});
			}
			// AM-5. Nothing preselects an ownership choice here. See the note where
			// the preselect used to be, above `offeredRefreshSet`.
			if (this.discoveredSets) {
				this.plugin.debug.info('wizard', 'sets-discovered', `Discovered ${this.discoveredSets.length} import set(s) in the vault`, {
					sets: this.discoveredSets.map((set) => ({ id: set.id, root: set.root, notes: set.noteCount })),
				});
			}
			return { ok: true, changed: before !== this.step3StateKey() };
		} finally {
			this.step3InFlight = false;
		}
	}

	/** Everything a step-3 render draws from the vault, as one comparable string. */
	private step3StateKey(): string {
		const choice = this.importSetChoice;
		const choiceKey = choice === null ? '' : (typeof choice === 'string' ? choice : choice.id);
		return [
			this.indexingBlocked ?? '',
			this.setDiscoveryError ?? '',
			// AM-10. Null and an empty list draw different screens, so they must not
			// hash the same: `?? []` here made "discovery finished, nothing found"
			// look unchanged from "discovery has not run" and suppressed the re-render.
			this.discoveredSets === null ? '<undiscovered>' : this.discoveredSets.map((set) => `${set.id}@${set.root ?? ''}`).join(','),
			choiceKey,
			this.preparedIdentityRows ? 'ready' : 'pending',
		].join('|');
	}

	/**
	 * A-4: a null `getFileCache` means "Obsidian has not reached this file yet",
	 * never "this file has no properties". Whole-vault discovery has no
	 * raw-frontmatter fallback (deliberately, so it never turns into a whole-vault
	 * content scan), so a cold cache would show a vault with fewer sets than it has
	 * and quietly mint a duplicate of one of them.
	 *
	 * AM-24 (2026-08-31): the wait-then-recount MECHANISM is now
	 * `settleVaultIndex`, shared with the qualification rule that carries the same
	 * precondition internally. The wizard keeps its own message and its own
	 * blocked-screen handling; what it no longer keeps is a second copy of how the
	 * measurement is taken. `settleVaultIndex` resolves on its own timeout as well
	 * as on the `resolved` event, so its return value is always a fresh count and
	 * never an assumption that the await meant anything.
	 */
	private async ensureVaultIndexed(app: App): Promise<boolean> {
		const remaining = await settleVaultIndex(app);
		if (remaining > 0) {
			this.plugin.debug.warn('wizard', 'vault-not-indexed', `Vault still indexing: ${remaining} file(s) unread`, { remaining });
		}
		return remaining === 0;
	}

	/**
	 * Inline ownership review, over the WHOLE VAULT.
	 *
	 * AM-5. Built from `sets`, every set in the vault, NOT from a matched
	 * subset. Two earlier versions narrowed this list: first to the destination
	 * folder, then to sets whose stamped facts matched the source. Both were
	 * guesses about ownership, and a narrowed list also hides the sets it left
	 * out, so a legacy set the source does not resemble became unrefreshable.
	 * The user sees everything and picks.
	 *
	 * Synchronous: it reads the list `prepareStep3` already resolved, so the
	 * ownership control cannot render a different answer from the destination
	 * breadcrumb sitting above it.
	 */
	private renderImportSetReview(container: HTMLElement): void {
		// A gone set leads with its own warning; a "file changed" line above it
		// would describe a refresh that cannot happen.
		if (!this.runAgainSetMissing()) this.renderRunAgainStatus(container);
		if (this.indexingBlocked) {
			container.createEl('p', { text: this.indexingBlocked, cls: 'crosswalker-warning' });
			return;
		}
		if (this.setDiscoveryError) {
			container.createEl('p', { text: this.setDiscoveryError, cls: 'crosswalker-warning' });
			return;
		}
		// AM-10. Null reached this render, so discovery has not run. Drawing the
		// zero-sets screen here would tell the user this vault holds no imports
		// while it may hold three, and the ownership control they need would not
		// exist. Say what is actually true and draw nothing to act on.
		if (this.discoveredSets === null) {
			container.createEl('p', { text: ImportFlow.STILL_INDEXING, cls: 'crosswalker-warning' });
			return;
		}
		const sets = this.discoveredSets;
		if (sets.length === 0 && !this.runAgainSetMissing()) {
			container.createEl('p', { text: this.newSetIdentityExplanation(), cls: 'setting-item-description' });
			return;
		}

		const refreshing = this.refreshTargetSet();
		const reasons = new Map<string, string>();
		const offer = refreshing ? null : this.offeredRefreshSet(sets, reasons);
		const wrap = container.createDiv({ cls: 'crosswalker-import-set-review' });

		const line = wrap.createEl('p', { cls: 'setting-item-description' });
		if (this.runAgainSetMissing()) {
			line.setText(STALE_SET_MESSAGE);
			line.addClass('crosswalker-warning');
		} else if (refreshing) {
			line.setText(refreshingLine(this.setDisplayName(refreshing), refreshing.noteCount, this.runAgain?.importSetId === refreshing.id));
			line.addClass('crosswalker-import-set-refreshing');
		} else {
			const explanation = this.newSetIdentityExplanation(!!offer && reasons.has(offer.id));
			line.setText(`Importing as a new set. Existing imports stay separate.${explanation ? ` ${explanation}` : ''}`);
		}

		// Every set, with the facts that tell them apart. A minted id is
		// deliberately meaningless, so a user choosing which one to overwrite needs
		// its size, its folder and what produced it in front of them.
		// When the run-again set is gone the warning and the way out lead; the
		// other imports are reference, so they fold away instead of pushing the
		// choice below the fold.
		const listParent = this.runAgainSetMissing() && sets.length > 0
			? wrap.createEl('details', { cls: 'crosswalker-import-set-list' }, (details) => {
				details.createEl('summary', { text: `Imports already in this vault (${sets.length})` });
			})
			: wrap;
		const list = listParent.createEl('ul');
		for (const set of sets) {
			const item = list.createEl('li', { text: this.describeSet(set) });
			if (set.root) item.setAttr('title', set.root);
		}

		// New set is FIRST and is what a fresh review shows, because it is the
		// only choice that cannot damage anything: a new set owns no notes.
		new Setting(wrap)
			.setName('Import set')
			.setDesc('A new set is the default. Choose an existing set only to refresh the notes it already owns.')
			.addDropdown((dropdown) => {
				dropdown.addOption('__new__', 'Import as a new set');
				for (const set of sets) dropdown.addOption(set.id, this.describeSet(set));
				// Run again into a set that is gone: show that as the selection, so
				// the dropdown never reads "new set" while the warning says otherwise.
				const missing = this.runAgainSetMissing();
				if (missing) {
					const option = dropdown.selectEl.createEl('option', { text: STALE_SET_OPTION, value: '__missing__' });
					option.disabled = true;
				}
				dropdown.setValue(missing ? '__missing__' : refreshing ? refreshing.id : '__new__').onChange((selected) => {
					this.chooseImportSet(selected === '__new__' ? 'new' : { id: selected });
				});
			});

		// AM-5. The offer, and it is only ever an offer: one line, one click.
		// Matching a source to a set is a guess about ownership, and a wrong guess
		// writes one framework into another and orphans the first. A guess is
		// allowed to suggest; it is never allowed to decide.
		if (offer) {
			const reason = reasons.get(offer.id);
			const suggest = wrap.createEl('button', { text: reason
				? `${reason} in ${this.setDisplayName(offer)}. Refresh it instead?`
				: `Looks like ${this.setDisplayName(offer)} (${notesPhrase(offer.noteCount)}). Refresh it instead?` });
			suggest.addEventListener('click', () => this.chooseImportSet({ id: offer.id }));
		}
		if (refreshing || this.runAgainSetMissing()) {
			const fresh = wrap.createEl('button', { text: refreshing ? 'Import as a new set instead' : 'Import as a new set' });
			fresh.addEventListener('click', () => this.chooseImportSet('new'));
		}

		const problem = this.refreshRootProblem() ?? this.newSetOccupancyProblem();
		if (problem) wrap.createEl('p', { text: problem, cls: 'crosswalker-warning' });
	}

	/**
	 * One set as the review names it: its readable name (the library card's),
	 * its size and the recipe that made it. Never the minted id, which means
	 * nothing to a person; the folder is the item's tooltip.
	 */
	private describeSet(set: DiscoveredImportSet): string {
		const labels = set.recipeIds.map((id) => this.recipeLabel(id));
		const recipe = labels.length > 0 ? labels.join(', ') : 'an unsaved recipe';
		const where = set.root ? '' : ', in more than one folder';
		return `${this.setDisplayName(set)}: ${notesPhrase(set.noteCount)}${where}, made by ${recipe}`;
	}

	/** A recipe id as a person reads it: a saved or built-in recipe's label, else a plain fallback. */
	private recipeLabel(id: string): string {
		const entry = this.libraryRecognition.find((candidate) => candidate.id === id) ?? RECIPE_REGISTRY.find((candidate) => candidate.id === id);
		return entry ? `"${entry.label}"` : 'an unsaved recipe';
	}

	/**
	 * Record the ownership decision the user made. AM-5: this is the ONLY way
	 * a refresh is ever selected, so there is no default left to suppress and
	 * no `the user chose it` flag to keep.
	 */
	private chooseImportSet(choice: ImportSetOption | null): void {
		const previousRows = this.parsedData?.rows;
		this.importSetChoice = choice;
		this.updateSpreadsheet();
		if (this.parsedData?.rows !== previousRows) this.step3Signature = null;
		const set = this.refreshTargetSet();
		if (set) {
			this.readingLevelFields = this.loadLevelFields(set);
			void this.readingLevelFields.then(() => { if (this.refreshTargetSet() === set) this.renderStep(); });
		}
		if (this.runAgain) this.runAgainSetOverridden = true;
		this.renderStep();
	}

	/**
	 * The ownership option generation runs with. Reads the same cached list the
	 * review screen rendered, so the set the user chose on screen is the set
	 * generation resolves. Throws when the answer is not established; callers turn
	 * that into a Notice rather than generating on a guess.
	 */
	private selectedImportSet(): ImportSetOption {
		if (this.indexingBlocked) throw new Error(this.indexingBlocked);
		if (this.setDiscoveryError) throw new Error(this.setDiscoveryError);
		// AM-10. Null is not an empty vault, it is an unasked question. Every entry
		// into step 3 and step 4 awaits `prepareStep3`, so reaching here on null is
		// a bug in the navigation; fail closed rather than generate on a picture
		// nobody took. Belt-and-braces since AM-9 (the engine mints rather than
		// adopts now), and it stays because a screen that lists no sets while the
		// vault holds three is a lie the user acts on.
		if (this.discoveredSets === null) throw new Error(ImportFlow.STILL_INDEXING);

		const choice = this.importSetChoice;
		// AM-15. The dropdown's literal `new` is a request for a NEW SET, not a
		// request for a particular identity scheme, so it still has to go through the
		// AM-13 qualification below. Returning it verbatim here is what made AM-13
		// dead on the ordinary click: every wizard import that reached this line
		// minted `endpoint-v1` even when its curie space was already occupied, and
		// then met the existing set as an AM-12 collision on every single row.
		// `new-set-qualified` is already an answer to that question and passes
		// through untouched.
		if (typeof choice === 'string') {
			return choice === 'new' ? this.newSetOption() : choice;
		}
		if (choice) {
			const set = this.discoveredSets.find((candidate) => candidate.id === choice.id);
			if (!set) {
				throw new Error(this.runAgain && choice.id === this.runAgain.importSetId
					? STALE_SET_MESSAGE
					: 'Choose an import set to refresh, or choose to import as a new set.');
			}
			const group = set.fill_down_groups?.find(column => !this.parsedData?.columns.includes(column));
			if (group) throw new Error(`This import starts a new group when “${group}” changes. Restore that column before refreshing.`);
			const missing = set.fill_down?.find(column => !this.parsedData?.columns.includes(column));
			if (missing) throw new Error(`This import repeats values in “${missing}”. Restore that column before refreshing.`);
			const problem = this.refreshRootProblem() ?? identityColumnProblem(set.identity_column, this.parsedData?.columns ?? []);
			if (problem) throw new Error(problem);
			// Existing classic imports use a legacy shim rather than the workbench recipe.
			// Protect nested stack sets regardless of how the wizard was opened.
			if (set.recipeIds.some((id) => id === 'nist-800-53-r5-nested' || id === 'cri-profile-v2-2-nested')) {
				const recipe = this.workbench ? this.effectiveWorkbenchRecipe() : null;
				const where = this.presetSourceWhere ?? shorthandToSourceExpression(this.jsonWhere);
				const source = recipe && where ? { ...recipe.source, where } : recipe?.source;
				const hash = recipe ? computeRecipeHash(recipe.target, source) : undefined;
				const mismatch = refreshRecipeProblem(
					recipe?.recipe ?? '', set.recipeIds, hash, set.recipeHashes);
				if (mismatch) throw new Error(mismatch);
			}
			return { id: set.id };
		}

		// AM-5 + AM-9. No click, so this is a new set - including on an empty vault,
		// where `undefined` would once have been equivalent. It is not equivalent
		// any more and it never was worth relying on: the engine used to read
		// `undefined` as "adopt whatever shares the destination folder". Saying
		// `new` out loud is the whole point of the rule, so nothing below the click
		// is left with a decision to make.
		//
		// AM-13. WHICH new set, though, is decided by whether its identities would
		// collide. See `newSetOption`.
		return this.newSetOption();
	}

	/**
	 * AM-13. The new-set option this source should mint, on EVERY route to a new
	 * set: the explicit `new` click and the no-click default alike (AM-15).
	 *
	 * AM-18 (2026-08-31): the RULE itself now lives once, in `import-set.ts`
	 * beside the mint, and this delegates to it. The wizard's own copy was the
	 * only correct one of three; the modal asked whether a folder was empty and
	 * the dev command asked nothing. What stays here is the wizard's cached
	 * whole-vault snapshot, which is deliberately not re-read at generate time
	 * (AM-10: a null snapshot is an unasked question, not an empty vault) - so
	 * the pure form of the rule is the one this calls.
	 */
	private newSetOption(): ImportSetOption {
		// The caller fails closed on an unanswered discovery. Retain discovered
		// memberships as a defensive fallback for already-prepared review state.
		const claims = this.identityClaims ?? new Set((this.discoveredSets ?? []).flatMap((set) => [...set.curies]));
		const candidates = this.candidateIdentities();
		return this.identityPlanningProblem ? 'new-set-qualified'
			: newSetSchemeFrom(claims, this.sourceIdentityKeys().ontologyPrefix, candidates);
	}

	private validateImportSetSelection(): boolean {
		const occupancy = this.newSetOccupancyProblem();
		if (occupancy) {
			new Notice(occupancy, 10000);
			return false;
		}
		try {
			this.selectedImportSet();
			return true;
		} catch (error) {
			new Notice(error instanceof Error ? error.message : String(error), 10000);
			return false;
		}
	}

	/**
	 * The destination block (spec §7j #2): a prominent, autofilled, inline-editable
	 * breadcrumb path plus a "Show in file explorer" button that reveals the target
	 * folder without closing the modal.
	 */
	private renderDestinationBlock(container: HTMLElement): void {
		// No autofill-by-mutation here. Rendering used to derive the default and
		// write it back, which meant the value depended on which screen you had
		// visited; the step-2 preview and this breadcrumb could disagree. The
		// default now lives in `currentOutputPath()`, which every surface reads.
		const block = container.createEl('div', { cls: 'crosswalker-dest-block' });
		const head = block.createEl('div', { cls: 'crosswalker-dest-head' });
		head.createEl('div', { cls: 'crosswalker-dest-label', text: 'Destination' });
		const revealBtn = head.createEl('button', { cls: 'crosswalker-dest-reveal', text: 'Show in file explorer' });
		revealBtn.addEventListener('click', () => { void this.revealDestinationInExplorer(); });
		this.renderDestinationPath(block.createEl('div', { cls: 'crosswalker-dest-pathwrap' }));
		const refreshing = this.refreshTargetSet();
		if (refreshing?.root) {
			block.createEl('p', {
				cls: 'setting-item-description',
				text: `Refreshing into ${refreshing.root}. A refresh always writes back to where its own notes already live. To put this framework somewhere else, import it as a new set.`,
			});
		}
	}

	/** Breadcrumb path display / inline text editor toggle for the destination. */
	private renderDestinationPath(wrap: HTMLElement): void {
		const refreshRoot = this.refreshTargetRoot();
		if (refreshRoot) {
			// Read-only on purpose (A-1). Editing the destination during a refresh is
			// a relocation request, and relocation is a separate explicit operation
			// with its own confirmation. Offering the field here would let a typo
			// fork the import into a second copy of itself.
			this.renderPathSegments(wrap.createEl('div', { cls: 'crosswalker-dest-crumb crosswalker-dest-readonly' }), refreshRoot);
			return;
		}
		if (this.destEditing) {
			const input = wrap.createEl('input', { type: 'text', cls: 'crosswalker-dest-input', value: this.currentOutputPath() });
			input.placeholder = 'Frameworks/My import';
			const commit = () => {
				const typed = input.value.trim();
				// Only a non-empty value records intent. Clearing the field must fall back
				// to the derived default rather than stranding the import at the vault root.
				if (typed) {
					this.outputPath = typed;
					this.destinationEdited = true;
				}
				this.destEditing = false;
				this.scheduleDraftSave();
				this.renderStep();
			};
			input.addEventListener('keydown', (e) => {
				if (e.key === 'Enter') { e.preventDefault(); commit(); }
				else if (e.key === 'Escape') { this.destEditing = false; this.renderStep(); }
			});
			input.addEventListener('blur', commit);
			window.setTimeout(() => input.focus(), 0);
			return;
		}
		const crumb = wrap.createEl('button', { cls: 'crosswalker-dest-crumb', attr: { title: 'Click to edit the destination path' } });
		this.renderPathSegments(crumb, this.currentOutputPath());
		setIcon(crumb.createEl('span', { cls: 'crosswalker-dest-editicon' }), 'pencil');
		crumb.addEventListener('click', () => { this.destEditing = true; this.renderStep(); });
	}

	/** Draw one vault path as slash-separated segments inside `host`. */
	private renderPathSegments(host: HTMLElement, path: string): void {
		const segs = path.split('/').filter(Boolean);
		if (segs.length === 0) {
			host.createEl('span', { cls: 'crosswalker-dest-seg', text: '(vault root)' });
			return;
		}
		segs.forEach((seg, i) => {
			if (i > 0) host.createEl('span', { cls: 'crosswalker-dest-sep', text: '/' });
			host.createEl('span', { cls: 'crosswalker-dest-seg', text: seg });
		});
	}

	/**
	 * Reveal + highlight the destination folder in Obsidian's file-explorer pane
	 * without closing the modal (spec §7j #2). Reveals the nearest existing ancestor
	 * when the target folder doesn't exist yet; feature-detects the internal
	 * file-explorer reveal method and falls back to a Notice when it's absent.
	 */
	/**
	 * Wait for Obsidian's metadataCache resolve queue to drain (bounded), so
	 * frontmatter reads immediately after a bulk `vault.create()` batch (the
	 * installed-framework identity scan and the derived-report projector) see
	 * freshly-generated notes instead of racing the async indexer. `resolved`
	 * fires once per full pass; a generation batch queues
	 * new work, so it should fire again shortly. Falls back to the timeout so
	 * a stuck/absent event never hangs the "done" transition.
	 */
	private async waitForMetadataResolve(timeoutMs = 4000): Promise<void> {
		await new Promise<void>((resolve) => {
			let done = false;
			const finish = () => {
				if (done) return;
				done = true;
				this.app.metadataCache.offref(ref);
				resolve();
			};
			const ref = this.app.metadataCache.on('resolved', finish);
			window.setTimeout(finish, timeoutMs);
		});
	}

	private async revealDestinationInExplorer(): Promise<void> {
		// AM-63. Same rule here: one normalizer, at the accessor.
		const target = this.currentOutputPath();
		// Walk up to the nearest existing folder (target or an ancestor).
		let folder: TFolder | null = null;
		let probe = target;
		while (probe) {
			const af = this.app.vault.getAbstractFileByPath(normalizePath(probe));
			if (af instanceof TFolder) { folder = af; break; }
			const cut = probe.lastIndexOf('/');
			probe = cut > 0 ? probe.slice(0, cut) : '';
		}
		if (!folder) folder = this.app.vault.getRoot();

		const leaf = this.app.workspace.getLeavesOfType('file-explorer')[0];
		if (leaf) {
			// Obsidian 1.7+ defers sidebar views that haven't been shown yet:
			// leaf.view is then a placeholder WITHOUT revealInFolder, which made
			// this feature-detect fail even though the explorer exists (owner
			// hit the fallback notice on a folder that was right there). Reveal
			// and load the leaf BEFORE grabbing the view.
			await this.app.workspace.revealLeaf(leaf);
			const maybeDeferred = leaf as unknown as { loadIfDeferred?: () => Promise<void> };
			if (typeof maybeDeferred.loadIfDeferred === 'function') await maybeDeferred.loadIfDeferred();
			const view = leaf.view as unknown as { revealInFolder?: (f: unknown) => void };
			if (typeof view.revealInFolder === 'function') {
				view.revealInFolder(folder);
				const exists = this.app.vault.getAbstractFileByPath(normalizePath(target)) instanceof TFolder;
				if (!exists) {
					new Notice(`That folder will be created when you generate. Showing the nearest existing folder: ${folder.path || 'vault root'}.`, 6000);
				}
				return;
			}
		}
		new Notice('The file explorer is not available in this layout. The destination folder is created when you generate.', 6000);
	}

	/** The step-3 provenance line + badge (spec §7j #3). */
	private renderProvenanceLine(container: HTMLElement): void {
		if (!this.workbench) return;
		const prov = this.recognizedProvenance() ?? this.workbench.provenance(this.appliedConfig?.name ?? null);
		const line = container.createEl('div', { cls: 'crosswalker-provenance' });
		// Keep the effective portable identity machine-readable for diagnostics and
		// end-to-end fidelity checks without adding unsettled recipe terminology to UI.
		try {
			const recipe = this.effectiveWorkbenchRecipe();
			line.dataset.recipeId = recipe.recipe;
			if (recipe.metadata?.based_on?.recipe) {
				line.dataset.recipeBasedOn = recipe.metadata.based_on.recipe;
			}
		} catch {
			// The visible preview-error banner already owns blocking recipe feedback.
		}
		line.createEl('span', { cls: 'crosswalker-provenance-lead', text: 'Using: ' });
		line.createEl('span', { cls: 'crosswalker-provenance-text', text: prov.line });
		renderProvenanceBadge(line, prov);
	}

	/**
	 * Provenance for the recognized-recipe fast path (spec §7m): an untouched vetted
	 * recipe reads "Built-in", and stays trust-forward on the review screen instead
	 * of the workbench's preset-drift derivation (which would read "Custom"). A user
	 * edit after "Customize" downgrades it to "Custom (based on <recipe>)". Returns
	 * null when not on the fast path (the caller uses the workbench derivation).
	 */
	private recognizedProvenance(): Provenance | null {
		if (!this.recognizedFastPath || !this.recognizedMatch) return null;
		const label = this.recognizedMatch.entry.label;
		const yours = this.recognizedMatch.entry.origin === 'user';
		if (this.recognizedEdited) {
			return {
				origin: 'custom',
				badge: `Custom (based on ${label})`,
				recommended: false,
				line: `${label}, custom, edited`,
			};
		}
		if (yours) {
			return { origin: 'yours', badge: 'Your recipe', recommended: false, line: `${label}, your recipe` };
		}
		return {
			origin: 'built-in',
			badge: 'Built-in',
			recommended: true,
			line: `${label}, built-in configuration`,
		};
	}

	/**
	 * Legacy config used only to carry body content + a stable filename stem when
	 * generating in workbench mode. Path + frontmatter come from the workbench
	 * recipe passed as `options.recipeOverride`.
	 */
	private buildWorkbenchConfig(): Partial<ImportRecipe> {
		const wb = this.workbench;
		const body = wb ? wb.getLegacyBodyMappings() : [];
		const leaf = wb?.leafFileTemplate();
		return {
			name: 'shape-workbench',
			mapping: {
				hierarchy: [],
				frontmatter: [],
				links: [],
				body,
				...(leaf ? { filename: { template: leaf, sanitize: true } } : {}),
			},
		};
	}

	/**
	 * Build a lookup map from column name -> { useAs, outputKey } from applied config
	 */
	buildColumnMappingLookup(): Map<string, { useAs: string; outputKey: string }> {
		const lookup = new Map<string, { useAs: string; outputKey: string }>();

		if (!this.appliedConfig?.config?.mapping) {
			return lookup;
		}

		const mapping = this.appliedConfig.config.mapping;

		// Process role assignments in order of structural primacy. Each pass uses
		// "first-write wins" via .has() check, so hierarchy (most structural) is
		// preserved even if a column is ALSO listed as frontmatter in the saved
		// config (which is common — Control Family is often both a folder AND
		// emitted to frontmatter). The pre-3.5b version unconditionally .set()
		// in every loop, causing the last-written role to win — which meant
		// frontmatter mappings clobbered hierarchy and the import produced one
		// note per Control Family instead of one per row.

		// 1. Hierarchy mappings (most structural — folder paths)
		if (mapping.hierarchy) {
			for (const h of mapping.hierarchy) {
				lookup.set(h.column.toLowerCase(), {
					useAs: 'hierarchy',
					outputKey: h.column.toLowerCase().replace(/[^a-z0-9]+/g, '_')
				});
			}
		}

		// 2. Title detection from filename template — only set for columns not
		//    already taken (hierarchy wins; a column can't be both folder and
		//    title at the wizard level). Accepts both single-brace `{X}` and
		//    legacy Mustache `{{X}}` syntax for backward compat with old saved
		//    configs.
		if (mapping.filename?.template) {
			const matches = mapping.filename.template.matchAll(/\{\{?([^{}]+)\}\}?/g);
			for (const match of matches) {
				const colName = match[1].trim().toLowerCase();
				if (!lookup.has(colName)) {
					lookup.set(colName, {
						useAs: 'title',
						outputKey: colName.replace(/[^a-z0-9]+/g, '_')
					});
				}
			}
		}

		// 3. Link mappings — only if column not already assigned
		if (mapping.links) {
			for (const l of mapping.links) {
				const key = l.column.toLowerCase();
				if (!lookup.has(key)) {
					lookup.set(key, {
						useAs: 'link',
						outputKey: l.frontmatterKey || key.replace(/[^a-z0-9]+/g, '_')
					});
				}
			}
		}

		// 4. Body mappings — only if column not already assigned
		if (mapping.body) {
			for (const b of mapping.body) {
				const key = b.column.toLowerCase();
				if (!lookup.has(key)) {
					lookup.set(key, {
						useAs: 'body',
						outputKey: b.heading || b.column
					});
				}
			}
		}

		// 5. Frontmatter mappings last — least structural. Only fills in
		//    columns NOT already assigned a more-structural role. This is the
		//    key fix for the "3 notes generated" bug.
		if (mapping.frontmatter) {
			for (const f of mapping.frontmatter) {
				const key = f.column.toLowerCase();
				if (!lookup.has(key)) {
					lookup.set(key, {
						useAs: 'frontmatter',
						outputKey: f.key
					});
				}
			}
		}

		return lookup;
	}

	getTypeIcon(type: string): string {
		switch (type) {
			case 'number': return '🔢';
			case 'boolean': return '✓';
			case 'array': return '📋';
			default: return '📝';
		}
	}

	truncate(str: string, maxLen: number): string {
		if (str.length <= maxLen) return str;
		return str.substring(0, maxLen - 1) + '…';
	}

	normalizeKey(name: string): string {
		// snake_case by default; a header with no ASCII letters or digits keeps
		// its own (see defaultPropertyKey).
		return defaultPropertyKey(name);
	}

	// =========================================================================
	// Draft sessions (Phase 3.6)
	// =========================================================================

	/**
	 * Schedule a draft save 500ms after the last call. Cheap to call from
	 * every keystroke / dropdown change. Drops the save silently if drafts
	 * are disabled, mid-parse, or mid-generate.
	 */
	private scheduleDraftSave(): void {
		if (!this.plugin.settings.enableDraftSessions) return;
		if (this.isParsing || this.isGenerating) return;
		if (this.draftSaveTimer) clearTimeout(this.draftSaveTimer);
		this.draftSaveTimer = setTimeout(() => {
			this.draftSaveTimer = null;
			if (this.shouldPersistDraft()) {
				void this.saveDraftNow();
			}
		}, 500);
	}

	/**
	 * Save the draft right now. Used on step advance + onClose flush.
	 */
	private async saveDraftNow(): Promise<void> {
		if (!this.plugin.settings.enableDraftSessions) return;
		if (this.isParsing || this.isGenerating) return;
		if (!this.shouldPersistDraft()) return;
		try {
			const draft = this.snapshotDraft();
			this.draftId = draft.id;
			await this.plugin.draftStore.save(draft);
		} catch (err) {
			this.plugin.debug.warn('drafts', 'save-failed', 'Wizard draft save failed', {
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	/**
	 * Skip persistence when there's nothing meaningful to save (Step 1 with no
	 * file selected yet, generation in flight, etc.). Saving on every wizard
	 * open would create empty drafts immediately.
	 */
	private shouldPersistDraft(): boolean {
		// Past Step 1 (user has at least picked a file) OR a config has been
		// applied. Both indicate enough state worth persisting.
		const pastStep1 = this.currentStep > 1;
		const hasSource = !!this.sourceFile;
		const hasColumnConfig = this.columnConfigs.size > 0;
		return pastStep1 || (hasSource && hasColumnConfig);
	}

	/**
	 * Serialize current wizard state into a WizardDraft. Pure function (no
	 * side effects) — caller is responsible for writing to the store.
	 */
	private snapshotDraft(): WizardDraft {
		const now = new Date().toISOString();
		const id = this.draftId ?? newDraftId();
		const sourceName = this.sourceFile?.name;
		return {
			schemaVersion: 1,
			id,
			name: autoDraftName(sourceName, this.currentStep),
			createdAt: now,
			updatedAt: now,
			currentStep: this.currentStep,
			sourceFile: this.sourceFile ? { name: this.sourceFile.name, vaultPath: this.findVaultPathForSource() } : null,
			sourceType: this.sourceType,
			jsonNest: this.jsonNest,
			selectedSheet: this.selectedSheet,
			xlsxHeaderRow: this.xlsxHeaderRow,
			columnInfos: this.columnInfos,
			columnConfigsDict: columnConfigsToDict(this.columnConfigs),
			config: this.config,
			outputPath: this.outputPath,
			destinationEdited: this.destinationEdited,
			...(this.curatedDestination ? { curatedDestination: this.curatedDestination } : {}),
			overwriteMode: this.overwriteMode,
			frameworkId: this.frameworkId,
			...(this.identityColumnChosen ? { identityColumn: this.identityColumn } : {}),
			...(this.fillDown.length ? { fillDown: this.fillDown } : {}),
			...(this.trackingColumnsChosen ? { trackingColumns: [...this.trackingColumns] } : {}),
			// B5: which entry path produced this draft's mapping (see
			// hydrateFromDraft's / isWorkbenchMode's doc comments).
			recognizedFastPath: this.recognizedFastPath,
			// Persist the shape mapping when the workbench is active so resume can
			// rehydrate the shape decisions instead of re-detecting (spec §7i) —
			// along with the demoted "all columns" table + dismissed evidence keys
			// (M8), so a manual column routing / a dismissal both survive resume.
			...(this.workbench
				? {
					workbenchMapping: this.workbench.getMapping(),
					workbenchRecipe: this.workbench.getRecipeDocument().original,
					workbenchRecipeOrigin: this.workbench.getRecipeDocument().origin,
					workbenchColumnDests: this.workbench.getColumnDests(),
					workbenchDismissed: this.workbench.getDismissed(),
				}
				: {}),
			appliedConfigId: this.appliedConfig?.id ?? null,
		};
	}

	// =========================================================================
	// Step 3: Preview
	// =========================================================================

	renderStep3_Preview(container: HTMLElement) {
		if (this.isWorkbenchMode()) {
			this.renderStep3_WorkbenchReview(container);
			return;
		}
		container.createEl('h3', { text: 'Preview output' });

		container.createEl('p', {
			text: 'Review the folder structure and sample notes before generating.',
			cls: 'setting-item-description'
		});
		if (this.jsonWhere.trim()) {
			container.createEl('p', {
				text: 'Preview uses unfiltered source samples. Your filter is applied during generation.',
				cls: 'setting-item-description',
			});
		}

		if (!this.parsedData) {
			container.createEl('p', { text: 'No data to preview.' });
			return;
		}

		// Build config from current wizard state. Pass the applied config's
		// filename block so the saved config's filename template (often
		// Mustache-style `{{X}}`) is preserved when no column is marked as
		// 'title' in the wizard. Without this the legacy-shim would default
		// to the first frontmatter column, which is often wrong.
		const config = buildConfigFromWizardState(
			this.columnConfigs,
			this.parsedData.columns,
			this.appliedConfig?.config?.mapping?.filename,
			this.classicLevelKeys()
		);

		// Estimate output — stat cards, not a sentence
		const estimate = estimateOutput(this.parsedData, config);
		const statRow = container.createEl('div', { cls: 'crosswalker-stats-grid crosswalker-preview-stats' });
		const stat = (icon: string, value: number, label: string) => {
			const card = statRow.createEl('div', { cls: 'crosswalker-stat-card' });
			const valueRow = card.createEl('div', { cls: 'crosswalker-stat-value' });
			const ico = valueRow.createSpan({ cls: 'crosswalker-wb-ico crosswalker-stat-ico' });
			setIcon(ico, icon);
			valueRow.createSpan({ text: value.toLocaleString() });
			card.createEl('div', { text: label, cls: 'crosswalker-stat-label' });
		};
		stat('file-text', estimate.noteCount - this.refusedRows().length, 'notes');
		stat('folder', estimate.folderCount, 'folders');
		stat('link', estimate.linkCount, 'links');

		this.renderIdentityReview(container);
		this.renderTrackingReview(container);

		// Render-report banner — per-row deviation summary (v0.1.6). Runs the
		// same render() the generation engine uses, so "match the recipe
		// pattern" here means the same thing it means at generate time.
		const renderPreview = this.computePreviewRenderNotes(config);
		if (renderPreview) {
			this.renderDeviationBanner(container, renderPreview.perRow, renderPreview.totalSourceRows);
		}

		// Vault-shaped folder tree (DOM, not ASCII) from real sample rows
		container.createEl('h4', { text: 'Folder structure' });
		const tree = container.createEl('div', { cls: 'crosswalker-vault-tree' });
		this.renderVaultTree(tree, config);

		// Sample note — rendered as a mock Obsidian note, not raw markdown
		container.createEl('h4', { text: 'Sample note' });
		this.renderSampleNoteCard(container, config);

		// Raw markdown for the detail-oriented (collapsed)
		const details = container.createEl('details', { cls: 'crosswalker-raw-preview' });
		details.createEl('summary', { text: 'Exact file contents this will write (for the curious)' });
		details.createEl('pre', { text: this.buildSampleNotePreview(config) });
	}

	/** Cap on how many rows the Step 3 deviation banner runs through render().
	 *  Matches the existing `slice(0, 200)` sampling convention used elsewhere
	 *  in this file (e.g. sampleValuesForColumn) — large sources still get an
	 *  honest, fast preview instead of rendering every row. */
	private static readonly PREVIEW_RENDER_SAMPLE_SIZE = 200;

	/**
	 * Run the same render() the generation engine uses against a sample of the
	 * previewed rows, collecting a fresh RenderReport per row. This is what
	 * lets the Step 3 banner say "matches the recipe pattern" and mean the
	 * same thing generation will actually do — not a separate, hand-rolled
	 * path-guessing heuristic.
	 *
	 * Returns null when there's nothing to preview (no eager row array, e.g.
	 * a streaming source, or zero rows).
	 */
	private computePreviewRenderNotes(config: Partial<ImportRecipe>): { perRow: PreviewRowNotes[]; totalSourceRows: number } | null {
		if (!this.parsedData || !Array.isArray(this.parsedData.rows)) return null;
		const rows = this.parsedData.rows as Record<string, unknown>[];
		if (rows.length === 0) return null;

		let recipe: ReturnType<typeof legacyConfigToRecipe>;
		try {
			recipe = legacyConfigToRecipe(config as ImportRecipe);
		} catch {
			return null;
		}

		const sampleRows = rows.slice(0, ImportFlow.PREVIEW_RENDER_SAMPLE_SIZE);
		const perRow: PreviewRowNotes[] = [];
		sampleRows.forEach((row, i) => {
			const rowNum = i + 1;
			const report: RenderReport = { notes: [] };
			try {
				const address = render(recipe, { curie: `preview:${rowNum}`, scope: row }, report);
				// Same basePath + normalizePath combination generation-engine's
				// buildNoteDataViaRender uses, so the path shown here is the
				// actual vault path the row will land at, not an approximation.
				const base = this.currentOutputPath();
				const path = base
					? normalizePath(`${base}/${address.primary.path}`)
					: normalizePath(address.primary.path);
				perRow.push({ row: rowNum, notes: report.notes, path });
			} catch {
				// render() fail-fast errors (e.g. an empty filename) surface
				// elsewhere in the wizard/generation flow — skip the row here
				// rather than let one bad row break the whole preview banner.
			}
		});

		return { perRow, totalSourceRows: rows.length };
	}

	/**
	 * Blocking preview-build error (B2): `MappingWorkbench.computePreview()`
	 * caught a throw from `buildRecipe()` — most commonly the single-
	 * structural-mapping guard (`assertSingleStructural`, serialize.ts).
	 * Generate will fail with this same message until the mapping is fixed, so
	 * step 3 surfaces it as a visible, unmissable banner rather than the
	 * silent "0 deviations" a swallowed null would otherwise read as.
	 */
	private renderPreviewErrorBanner(container: HTMLElement, message: string): void {
		const banner = container.createEl('div', { cls: 'crosswalker-render-banner is-warning' });
		setIcon(banner.createSpan({ cls: 'crosswalker-wb-ico crosswalker-render-banner-icon' }), 'alert-triangle');
		// The validator's own wording names a JSON pointer, not anything the user
		// can act on, so translate the errors we understand (shared with the
		// workbench preview rail) before falling back to the raw text.
		const text = explainRecipeError(message) ?? `Can't generate: ${message}`;
		banner.createEl('span', { text, cls: 'crosswalker-render-banner-text' });
	}

	/** Summary banner + expandable per-row details for render() deviations. */
	private renderDeviationBanner(container: HTMLElement, allRows: PreviewRowNotes[], sourceRows: number) {
		// Rows the import refuses are listed on their own; they match nothing here.
		const refused = new Set(this.refusedRows().map((row) => row.row));
		const perRow = allRows.filter((row) => !refused.has(row.row));
		const totalSourceRows = sourceRows - refused.size;
		if (perRow.length === 0) return;
		const summary = summarizeRenderNotes(perRow, totalSourceRows);

		const banner = container.createEl('div', { cls: `crosswalker-render-banner is-${summary.tone}` });
		setIcon(
			banner.createSpan({ cls: 'crosswalker-wb-ico crosswalker-render-banner-icon' }),
			summary.tone === 'clean' ? 'check-circle-2' : 'alert-triangle',
		);
		banner.createEl('span', { text: summary.message, cls: 'crosswalker-render-banner-text' });

		if (summary.tone === 'warning') {
			const details = container.createEl('details', { cls: 'crosswalker-render-details' });
			details.createEl('summary', {
				text: summary.deviantCount === 1
					? 'Show the row that doesn\'t match'
					: `Show all ${summary.deviantCount} rows that don't match`
			});
			for (const d of summary.details) {
				const row = details.createEl('div', { cls: 'crosswalker-render-note-row' });
				row.createEl('span', { text: `Row ${d.row}`, cls: 'crosswalker-render-note-row-num' });
				row.createEl('span', { text: d.detail, cls: 'crosswalker-render-note-row-detail' });
				row.createEl('span', { text: d.path, cls: 'crosswalker-render-note-row-path' });
			}
			if (summary.moreCount > 0) {
				details.createEl('div', {
					text: `…and ${summary.moreCount} more rows`,
					cls: 'crosswalker-render-note-row crosswalker-muted'
				});
			}
		}
	}

	/** Title-role column name (drives sample filenames), if any. */
	private titleColumn(): string | null {
		for (const [name, cfg] of this.columnConfigs) {
			if (cfg.useAs === 'title') return name;
		}
		return null;
	}

	/** Sample filename for a row — title column value, else first column value. */
	private sampleFilename(row: Record<string, unknown>): string {
		const titleCol = this.titleColumn();
		const v = titleCol ? row[titleCol] : row[this.parsedData?.columns[0] ?? ''];
		const base = String(v ?? 'note').trim() || 'note';
		return `${this.truncate(base, 40)}.md`;
	}

	/** DOM folder tree: 📁 hierarchy folders from real values, 📄 sample notes. */
	private renderVaultTree(tree: HTMLElement, config: Partial<ImportRecipe>) {
		const line = (depth: number, icon: string, text: string, muted = false) => {
			const el = tree.createEl('div', { cls: 'crosswalker-vault-tree-line' + (muted ? ' crosswalker-muted' : '') });
			el.style.paddingLeft = `${depth * 22}px`;
			el.setText(`${icon} ${text}`);
		};
		line(0, '📁', `${this.currentOutputPath() || 'output'}/`);

		const sampleRows = this.importedRows().slice(0, 50);
		const hierarchy = (config.mapping?.hierarchy ?? []).slice().sort((a, b) => a.level - b.level);

		if (hierarchy.length === 0) {
			for (const row of sampleRows.slice(0, 4)) line(1, '📄', this.sampleFilename(row));
			if (sampleRows.length > 4) line(1, '⋯', `${this.importedRowCount() - 4} more notes`, true);
			if (sampleRows.length === 0) line(1, '📄', '(no rows)', true);
			return;
		}

		// Group sample rows by their top-level folder value
		const topCol = hierarchy[0].column;
		const groups = new Map<string, Record<string, unknown>[]>();
		for (const row of sampleRows) {
			const seg = String(row[topCol] ?? '').trim();
			if (!seg) continue;
			if (!groups.has(seg)) groups.set(seg, []);
			groups.get(seg)!.push(row);
		}
		let shownFolders = 0;
		for (const [seg, rows] of groups) {
			if (shownFolders >= 4) break;
			shownFolders++;
			line(1, '📁', `${seg}/`);
			// second hierarchy level, if configured
			const subCol = hierarchy[1]?.column;
			if (subCol) {
				const sub = String(rows[0][subCol] ?? '').trim();
				if (sub) {
					line(2, '📁', `${sub}/`);
					for (const row of rows.slice(0, 2)) line(3, '📄', this.sampleFilename(row));
					continue;
				}
			}
			for (const row of rows.slice(0, 2)) line(2, '📄', this.sampleFilename(row));
			if (rows.length > 2) line(2, '⋯', `${rows.length > 49 ? 'many' : rows.length - 2} more`, true);
		}
		if (groups.size > shownFolders) line(1, '⋯', `${groups.size - shownFolders} more folders`, true);
	}

	/** Mock Obsidian note: filename header + properties block + body snippet. */
	private renderSampleNoteCard(container: HTMLElement, config: Partial<ImportRecipe>) {
		const card = container.createEl('div', { cls: 'crosswalker-note-card' });
		const rows = this.parsedData && Array.isArray(this.parsedData.rows)
			? (this.parsedData.rows as Record<string, unknown>[])
			: [];
		const row = rows[0];
		if (!row) {
			card.createEl('p', { text: 'No rows to preview.', cls: 'setting-item-description' });
			return;
		}

		card.createEl('div', { text: `📄 ${this.sampleFilename(row)}`, cls: 'crosswalker-note-card-title' });

		const fmMappings = config.mapping?.frontmatter ?? [];
		if (fmMappings.length > 0) {
			const props = card.createEl('div', { cls: 'crosswalker-note-card-props' });
			props.createEl('div', { text: 'Properties', cls: 'crosswalker-note-card-props-label' });
			for (const fm of fmMappings.slice(0, 8)) {
				const pr = props.createEl('div', { cls: 'crosswalker-note-card-prop' });
				pr.createEl('span', { text: fm.key, cls: 'crosswalker-prop-key' });
				pr.createEl('span', { text: this.truncate(String(row[fm.column] ?? ''), 60), cls: 'crosswalker-prop-value' });
			}
			if (fmMappings.length > 8) {
				props.createEl('div', { text: `⋯ ${fmMappings.length - 8} more properties`, cls: 'crosswalker-note-card-prop crosswalker-muted' });
			}
		}

		const bodyMappings = config.mapping?.body ?? [];
		if (bodyMappings.length > 0) {
			const body = card.createEl('div', { cls: 'crosswalker-note-card-body' });
			body.createEl('div', { text: 'Note body', cls: 'crosswalker-note-card-props-label' });
			for (const b of bodyMappings.slice(0, 2)) {
				body.createEl('p', { text: this.truncate(String(row[b.column] ?? ''), 220) });
			}
		} else {
			card.createEl('div', { text: 'No body content mapped. Notes will be properties-only.', cls: 'setting-item-description crosswalker-note-card-body' });
		}
	}

	/**
	 * Build a folder tree preview string from configuration
	 */
	buildFolderTreePreview(config: Partial<ImportRecipe>): string {
		if (!this.parsedData || !config.mapping) {
			return `${this.currentOutputPath()}/\n└── (No hierarchy configured)`;
		}

		const hierarchyColumns: HierarchyMapping[] = config.mapping.hierarchy || [];
		if (hierarchyColumns.length === 0) {
			return `${this.currentOutputPath()}/\n└── (Flat structure - all notes in root folder)`;
		}

		// Collect unique paths from data (limit to first 50 rows for performance).
		// Wizard preview only runs against eager-array ParsedData; streaming
		// imports skip this (preview is rendered from a separately-loaded sample).
		const paths = new Map<string, Set<string>>();
		const sampleRows = Array.isArray(this.parsedData.rows)
			? this.parsedData.rows.slice(0, 50)
			: [];

		for (const row of sampleRows) {
			let currentPath = '';
			for (const h of hierarchyColumns.sort((a: HierarchyMapping, b: HierarchyMapping) => a.level - b.level)) {
				const value = row[h.column];
				if (value) {
					const segment = String(value).trim();
					if (!paths.has(currentPath)) {
						paths.set(currentPath, new Set());
					}
					paths.get(currentPath)!.add(segment);
					currentPath = currentPath ? `${currentPath}/${segment}` : segment;
				}
			}
		}

		// Build tree string
		const lines: string[] = [`${this.currentOutputPath()}/`];

		// Get root level items
		const rootItems = paths.get('') || new Set();
		const rootArray = Array.from(rootItems).slice(0, 5);

		rootArray.forEach((item, i) => {
			const isLast = i === rootArray.length - 1;
			const prefix = isLast ? '└── ' : '├── ';
			lines.push(`${prefix}${item}/`);

			// Get children of this item
			const children = paths.get(item) || new Set();
			const childArray = Array.from(children).slice(0, 3);

			childArray.forEach((child, j) => {
				const childIsLast = j === childArray.length - 1;
				const childPrefix = isLast ? '    ' : '│   ';
				const connector = childIsLast ? '└── ' : '├── ';
				lines.push(`${childPrefix}${connector}${child}/`);
			});

			if (children.size > 3) {
				const childPrefix = isLast ? '    ' : '│   ';
				lines.push(`${childPrefix}    ... and ${children.size - 3} more`);
			}
		});

		if (rootItems.size > 5) {
			lines.push(`... and ${rootItems.size - 5} more folders`);
		}

		return lines.join('\n');
	}

	/**
	 * Build a sample note preview from the first row.
	 * Only runs against eager-array ParsedData (wizard preview path); streaming
	 * imports use a separately-loaded sample.
	 */
	buildSampleNotePreview(config: Partial<ImportRecipe>): string {
		if (!this.parsedData || !Array.isArray(this.parsedData.rows) || this.parsedData.rows.length === 0) {
			return '(No data to preview)';
		}

		const row = this.parsedData.rows[0];
		const lines: string[] = ['---'];

		// Add frontmatter properties
		if (config.mapping?.frontmatter) {
			for (const fm of config.mapping.frontmatter) {
				const value = row[fm.column];
				if (value !== undefined && value !== null && value !== '') {
					lines.push(`${formatYamlKey(fm.key)}: ${formatYamlValue(value)}`);
				}
			}
		}

		// Add link properties
		if (config.mapping?.links) {
			for (const link of config.mapping.links) {
				const value = row[link.column];
				if (value && (link.location === 'frontmatter' || link.location === 'both')) {
					const key = link.frontmatterKey || link.column;
					lines.push(`${formatYamlKey(key)}: ${formatYamlValue(`[[${String(value)}]]`)}`);
				}
			}
		}

		// Add _crosswalker metadata preview
		lines.push('_crosswalker:');
		lines.push('  sourceId: "example-id"');
		lines.push('  schemaVersion: 1');
		lines.push(`  importedAt: "${new Date().toISOString().split('T')[0]}..."`);
		lines.push('  importedProperties:');
		const propCount = (config.mapping?.frontmatter?.length || 0) + (config.mapping?.links?.length || 0);
		lines.push(`    - ... (${propCount} properties)`);

		lines.push('---');
		lines.push('');

		// Add body content
		if (config.mapping?.body) {
			for (const body of config.mapping.body) {
				const value = row[body.column];
				if (value) {
					if (body.heading) {
						lines.push(`## ${body.heading}`);
						lines.push('');
					}
					const preview = String(value).length > 100
						? String(value).substring(0, 100) + '...'
						: String(value);
					lines.push(preview);
					lines.push('');
				}
			}
		}

		// Add link sections in body
		if (config.mapping?.links) {
			for (const link of config.mapping.links) {
				const value = row[link.column];
				if (value && (link.location === 'body' || link.location === 'both')) {
					const section = link.bodySection || 'Related';
					lines.push(`## ${section}`);
					lines.push('');
					lines.push(`- [[${value}]]`);
					lines.push('');
				}
			}
		}

		return lines.join('\n');
	}

	// =========================================================================
	// Step 4: Generate
	// =========================================================================

	renderStep4_Generate(container: HTMLElement) {
		container.createEl('h3', { text: 'Generate notes' });

		// Show generation progress if generating — a centered card that fills the
		// step instead of a tiny bar floating at the top.
		if (this.isGenerating) {
			const wrap = container.createEl('div', { cls: 'crosswalker-gen-wrap' });
			const card = wrap.createEl('div', { cls: 'crosswalker-gen-card' });
			card.createEl('div', { cls: 'crosswalker-gen-spinner' });
			card.createEl('div', { text: 'Generating notes', cls: 'crosswalker-gen-title' });

			const prog = this.generationProgress;
			const pctNum = prog && prog.total > 0 ? Math.round((prog.current / prog.total) * 100) : 0;
			const pct = card.createEl('div', { text: `${pctNum}%`, cls: 'crosswalker-gen-pct' });
			const bar = card.createEl('div', { cls: 'crosswalker-gen-bar' });
			const fill = bar.createEl('div', { cls: 'crosswalker-gen-bar-fill' });
			fill.style.width = `${pctNum}%`;
			const count = card.createEl('div', {
				text: prog ? `${prog.current.toLocaleString()} / ${prog.total.toLocaleString()} notes` : 'Starting…',
				cls: 'crosswalker-gen-count setting-item-description'
			});

			// Hand these to onProgress so it can update without a full re-render.
			this.progressEls = { pct, fill, count };
			return;
		}

		// A refresh rewrites a set the user already owns, so say which one and
		// what happens to its notes; "create folders and files" would be untrue.
		const refreshSet = this.refreshTargetSet();
		container.createEl('p', {
			text: refreshSet
				? readyToRefreshLine(this.setDisplayName(refreshSet), this.overwriteMode)
				: 'Ready to generate notes. This will create folders and files in your vault.',
			cls: refreshSet ? 'setting-item-description crosswalker-ready-to-refresh' : 'setting-item-description'
		});

		// Destination. In workbench mode it's chosen on the review screen (step 3),
		// so step 4 just confirms it read-only. Classic mode keeps its editor here.
		// A refresh says "Refreshing into" in either mode.
		if (this.isWorkbenchMode() && !refreshSet) {
			const confirm = container.createEl('div', { cls: 'crosswalker-gen-confirm' });
			confirm.createEl('span', { cls: 'crosswalker-gen-confirm-lead', text: 'Creating in: ' });
			confirm.createEl('span', { cls: 'mono', text: this.currentOutputPath() || '(vault root)' });
		} else if (this.refreshTargetRoot()) {
			// A refresh writes back to its set's own root (A-1), so classic mode
			// confirms it read-only too. Leaving the editor live here would show a
			// field that accepts a path and then silently ignores it, which is worse
			// than not offering one.
			const confirm = container.createEl('div', { cls: 'crosswalker-gen-confirm' });
			confirm.createEl('span', { cls: 'crosswalker-gen-confirm-lead', text: 'Refreshing into: ' });
			confirm.createEl('span', { cls: 'mono', text: this.currentOutputPath() || '(vault root)' });
		} else {
			// Output path setting
			new Setting(container)
				.setName('Output path')
				.setDesc('Folder where notes will be created')
				.addText((text) => {
					text.setPlaceholder('Ontologies')
						.setValue(this.currentOutputPath())
						.onChange((value) => {
							this.outputPath = value;
							// Typing here IS the choice. Seeding the field above deliberately
							// does not set it, so an untouched field keeps deriving.
							this.destinationEdited = true;
							this.scheduleDraftSave();
						});
					// Refresh the inline set list once the destination edit is complete.
					text.inputEl.addEventListener('blur', () => this.renderStep());
				});
		}

		this.renderImportSetReview(container);
		this.renderIdentityReview(container);
		this.renderTrackingReview(container);

		// Framework ID setting (for _crosswalker metadata)
		new Setting(container)
			.setName('Framework identifier')
			.setDesc('Optional ID for this framework (used in metadata for cross-framework features)')
			.addText(text => text
				.setPlaceholder('e.g., nist-csf-2.0')
				.setValue(this.frameworkId)
				.onChange(value => {
					this.frameworkId = value;
					this.scheduleDraftSave();
				}));

		// Overwrite behavior
		new Setting(container)
			.setName('If files exist')
			.addDropdown(dropdown => dropdown
				.addOption('skip', 'Skip existing (safe)')
				.addOption('replace', 'Replace existing')
				.addOption('error', 'Stop on conflict')
				.setValue(this.overwriteMode)
				.onChange(value => {
					this.overwriteMode = value as 'skip' | 'replace' | 'error';
					this.scheduleDraftSave();
					// The refresh line above names what happens to existing notes,
					// which is exactly what this choice changes.
					if (refreshSet) this.renderStep();
				}));

		// Summary with actual estimates (classic mode — workbench shows the recap instead).
		if (this.parsedData && !this.isWorkbenchMode()) {
			const config = buildConfigFromWizardState(
				this.columnConfigs,
				this.parsedData.columns,
				this.appliedConfig?.config?.mapping?.filename,
				this.classicLevelKeys()
			);
			const estimate = estimateOutput(this.parsedData, config);

			container.createEl('div', { cls: 'crosswalker-generate-summary' }, (div) => {
				// A refresh only creates notes for rows the set does not own yet, so
				// these source totals are not a creation count there.
				div.createEl('p', { text: refreshSet ? 'This source holds:' : 'Will create:' });
				div.createEl('ul', {}, (ul) => {
					ul.createEl('li', { text: `~${plural(estimate.folderCount, 'folder')}` });
					ul.createEl('li', { text: `~${plural(estimate.noteCount - this.refusedRows().length, 'note')}` });
					ul.createEl('li', { text: `~${plural(estimate.linkCount, 'crosswalk link')}` });
				});
			});

			// Warning for large imports
			if (estimate.noteCount > 500) {
				container.createEl('p', {
					text: `⚠️ Large import detected (${plural(estimate.noteCount, 'note')}). This may take a minute or two.`,
					cls: 'crosswalker-warning'
				});
			}
		}
	}

	// =========================================================================
	// Footer Navigation
	// =========================================================================

	renderFooter(container: HTMLElement) {
		const footer = container.createEl('div', { cls: 'crosswalker-wizard-footer' });
		// Back lives in the sticky top nav; the footer keeps a mirrored primary CTA
		// so it's reachable after scrolling long content too (spec §7h #1).
		if (this.currentStep === 3 && this.workbench) {
			const saveBtn = footer.createEl('button', { text: this.saveRecipeLabel(), cls: 'crosswalker-save-as-recipe' });
			saveBtn.addEventListener('click', () => this.openSaveRecipe());
		}
		footer.createEl('div', { cls: 'crosswalker-footer-spacer' });
		// A disabled button with no reason is a dead end; say what unblocks it.
		if (this.runAgainSetMissing()) {
			footer.createEl('span', { text: STALE_SET_NEXT_HINT, cls: 'setting-item-description crosswalker-footer-hint' });
		}
		this.createPrimaryButton(footer);
	}

	private continuationLabel(): string {
		if (this.isParsing) return 'Parsing...';
		if (this.currentStep === 1) return this.parsedData ? 'Choose layout' : 'Read source';
		return this.currentStep === 2 ? 'Review import' : 'Continue to generation';
	}

	/**
	 * Build the step's primary action button (continue on steps 1–3, Generate on the
	 * last step) with its handler. Rendered in both the sticky top nav bar and the
	 * footer, so navigation is always visible whatever the content height.
	 */
	private createPrimaryButton(container: HTMLElement): void {
		if (this.currentStep < this.totalSteps) {
			const nextBtn = container.createEl('button', {
				text: this.continuationLabel(),
				cls: 'mod-cta crosswalker-step-continue'
			});
			const setGone = this.runAgainSetMissing();
			nextBtn.disabled = this.isParsing || setGone;
			if (setGone) nextBtn.setAttr('title', STALE_SET_NEXT_HINT);
			nextBtn.addEventListener('click', () => {
				void (async () => {
					if (await this.validateCurrentStep()) {
						this.currentStep++;
						await this.saveDraftNow();
						this.renderStep();
					}
				})();
			});
		} else {
			const generateBtn = container.createEl('button', {
				text: this.isGenerating ? 'Generating…' : 'Generate',
				cls: 'mod-cta'
			});
			const setGone = this.runAgainSetMissing();
			generateBtn.disabled = this.isGenerating || setGone;
			if (setGone) generateBtn.setAttr('title', STALE_SET_NEXT_HINT);
			if (!this.isGenerating && !setGone) {
				generateBtn.addEventListener('click', () => {
					this.generate();
				});
			}
		}
	}

	/** "1 record" / "12 records" — pluralize the count label honestly. */
	private recordsLabel(n: number): string {
		return plural(n, 'record');
	}

	/** Show what a record in this list ACTUALLY looks like — a concrete example
	 *  ("element_type: subcategory · element_identifier: GV.OC-01 · …"), which
	 *  communicates the content far better than a JSON path. Falls back to bare
	 *  field-name chips only when every sampled field is empty. */
	private renderSamplePreview(
		parent: HTMLElement,
		sample: Array<{ key: string; value: string }>,
		sampleKeys: string[],
		fieldCount: number,
	) {
		if (sample.length > 0) {
			const wrap = parent.createEl('div', { cls: 'crosswalker-json-sample' });
			wrap.createEl('span', { text: 'e.g. ', cls: 'crosswalker-json-sample-lead' });
			sample.forEach((f, i) => {
				if (i > 0) wrap.createEl('span', { text: ', ', cls: 'crosswalker-json-sample-sep' });
				wrap.createEl('span', { text: `${f.key}: `, cls: 'crosswalker-json-sample-key' });
				wrap.createEl('span', { text: f.value, cls: 'crosswalker-json-sample-val' });
			});
			const more = fieldCount - sample.length;
			if (more > 0) wrap.createEl('span', { text: `, plus ${more} more ${more === 1 ? 'field' : 'fields'}`, cls: 'crosswalker-json-sample-more' });
			return;
		}
		// All sampled fields were empty — show the field names so it's not blank.
		if (sampleKeys.length === 0) return;
		const chips = parent.createEl('div', { cls: 'crosswalker-chips' });
		for (const k of sampleKeys.slice(0, 5)) chips.createEl('span', { text: k, cls: 'crosswalker-chip' });
		const remaining = fieldCount - Math.min(5, sampleKeys.length);
		if (remaining > 0) chips.createEl('span', { text: `+${remaining} more`, cls: 'crosswalker-chip crosswalker-chip-muted' });
	}

	/** Tiny, de-emphasized "where this lives in the file" line — the raw JSON
	 *  path, available but not in the user's face (it confused GRC testers). */
	private renderPathHint(parent: HTMLElement, label: string) {
		parent.createEl('div', { text: `found in the file at: ${label}`, cls: 'crosswalker-json-pathhint' });
	}

	/**
	 * JSON Step-1 surface: a plain-language record picker so a GRC (or any-domain)
	 * user never has to know `$.objects[*]` syntax. Shows the lists Crosswalker
	 * found inside the file as selectable cards (radio + record count + field
	 * chips), a full-width "keep only matching" filter, and the raw path syntax
	 * tucked under Advanced as the escape hatch.
	 */
	private renderJsonNestChoice(
		parent: HTMLElement,
		candidate: JsonStructure['candidates'][number],
		onSelectionChange: () => void,
	): void {
		const chain = candidate.nested;
		if (!chain?.length) return;
		const summary = chain.reduce(
			(text, entry) => `${text} hold ${entry.field} (${entry.count})`,
			`Records inside records: ${candidate.name} (${candidate.count})`,
		) + '.';
		parent.createDiv({ cls: 'crosswalker-json-nest-summary', text: summary });
		const choices = parent.createDiv({ cls: 'crosswalker-json-nest-choices' });
		const name = `json-nest-${candidate.iterator || 'root'}`;
		const names = [candidate.name, ...chain.map((entry) => entry.field)];
		const total = candidate.count + chain.reduce((count, entry) => count + entry.count, 0);
		for (const option of [
			{ value: 'nested', label: `Nested: ${names.join(', ')} (${plural(total, 'note')})` },
			{ value: 'flat', label: `Only ${candidate.name} (${plural(candidate.count, 'note')})` },
		] as const) {
			const label = choices.createEl('label');
			const radio = label.createEl('input', { type: 'radio', attr: { name, value: option.value } });
			radio.checked = option.value === 'nested'
				? this.jsonNest === candidate.iterator
				: this.jsonNest !== candidate.iterator;
			radio.addEventListener('click', (event) => event.stopPropagation());
			radio.addEventListener('change', () => {
				if (!radio.checked) return;
				if (this.jsonIterator !== candidate.iterator) this.setJsonIterator(candidate.iterator);
				this.jsonNest = option.value === 'nested' ? candidate.iterator : null;
				this.workbench = null;
				this.scheduleDraftSave();
				onSelectionChange();
			});
			label.createSpan({ text: option.label });
		}
	}

	private renderJsonRecordPicker(container: HTMLElement) {
		const st = this.jsonStructure;
		const picks: { card: HTMLElement; indicator: HTMLElement; iterator: string }[] = [];
		// One selection, two views. Update in place so focus, caret and disclosure survive.
		const syncSelection = (updatePath: boolean) => {
			if (updatePath) pathInput.value = this.jsonIterator;
			for (const { card, indicator, iterator } of picks) {
				const selected = this.jsonIterator === iterator;
				card.classList.toggle('crosswalker-json-pick-selected', selected);
				indicator.textContent = selected ? '●' : '○';
				card.querySelectorAll<HTMLInputElement>('.crosswalker-json-nest-choices input[type=radio]').forEach(radio => {
					radio.checked = radio.value === 'nested' ? this.jsonNest === iterator : this.jsonNest !== iterator;
				});
			}
		};

		if (st?.parseError) {
			const warn = container.createEl('div', { cls: 'crosswalker-json-warning' });
			warn.createEl('div', { text: "⚠️ This file isn't valid JSON", cls: 'crosswalker-json-warning-title' });
			warn.createEl('div', { text: st.parseError, cls: 'setting-item-description' });
		} else if (st && st.rootIsArray) {
			const c = st.candidates[0];
			const card = container.createEl('div', { cls: 'crosswalker-json-pick crosswalker-json-pick-selected' });
			const head = card.createEl('div', { cls: 'crosswalker-json-pick-head' });
			const indicator = head.createEl('span', { text: '●', cls: 'crosswalker-json-radio' });
			picks.push({ card, indicator, iterator: c?.iterator ?? '' });
			card.addEventListener('click', () => {
				this.setJsonIterator(c?.iterator ?? '');
				syncSelection(true);
			});
			const body = head.createEl('div', { cls: 'crosswalker-json-pick-body' });
			const titleLine = body.createEl('div', { cls: 'crosswalker-json-pick-title' });
			titleLine.createEl('span', { text: 'This whole file is your list of records', cls: 'crosswalker-json-pick-label' });
			titleLine.createEl('span', { text: this.recordsLabel(st.rootCount), cls: 'crosswalker-json-count' });
			if (c) {
				this.renderSamplePreview(body, c.sample, c.sampleKeys, c.fieldCount);
				this.renderJsonNestChoice(body, c, () => syncSelection(true));
			}
		} else if (st && st.candidates.length > 0) {
			const intro = container.createEl('div', { cls: 'crosswalker-json-intro' });
			intro.createEl('div', { text: 'Where are your records?', cls: 'crosswalker-json-intro-title' });
			intro.createEl('div', {
				text: 'This file nests its records inside it. Pick the list to import. Each item becomes one note; a list holding records inside it can also bring those in as nested notes.',
				cls: 'setting-item-description'
			});
			const pickList = container.createEl('div', { cls: 'crosswalker-json-picklist' });
			const nestRoot = st.candidates.find((candidate) => candidate.nested?.length);
			for (const c of st.candidates.slice(0, 6)) {
				const selected = this.jsonIterator === c.iterator;
				const card = pickList.createEl('div', {
					cls: 'crosswalker-json-pick' + (selected ? ' crosswalker-json-pick-selected' : '')
				});
				const head = card.createEl('div', { cls: 'crosswalker-json-pick-head' });
				const indicator = head.createEl('span', { text: selected ? '●' : '○', cls: 'crosswalker-json-radio' });
				picks.push({ card, indicator, iterator: c.iterator });
				const body = head.createEl('div', { cls: 'crosswalker-json-pick-body' });
				const titleLine = body.createEl('div', { cls: 'crosswalker-json-pick-title' });
				titleLine.createEl('span', { text: c.name, cls: 'crosswalker-json-pick-label' });
				titleLine.createEl('span', { text: this.recordsLabel(c.count), cls: 'crosswalker-json-count' });
				this.renderSamplePreview(body, c.sample, c.sampleKeys, c.fieldCount);
				if (c.label !== c.name) this.renderPathHint(body, c.label);
				if (c === nestRoot) this.renderJsonNestChoice(body, c, () => syncSelection(true));
				card.addEventListener('click', () => {
					this.setJsonIterator(c.iterator);
					syncSelection(true);
				});
			}
		} else if (st) {
			const warn = container.createEl('div', { cls: 'crosswalker-json-warning' });
			warn.createEl('div', { text: 'No record lists found in this file', cls: 'crosswalker-json-warning-title' });
			warn.createEl('div', {
				text: 'Use the advanced path below if your records live somewhere unusual.',
				cls: 'setting-item-description'
			});
		}

		// Full-width filter — much clearer than the far-right Setting control.
		const filterBlock = container.createEl('div', { cls: 'crosswalker-field-block' });
		filterBlock.createEl('label', { text: 'Keep only matching records (optional)', cls: 'crosswalker-field-label' });
		filterBlock.createEl('div', {
			text: 'Narrow to just the records you want. Write field=value to keep matches, or field!=value to drop them; combine several rules with commas.',
			cls: 'setting-item-description'
		});
		const filterInput = filterBlock.createEl('input', { type: 'text', cls: 'crosswalker-field-input' });
		filterInput.placeholder = 'e.g. status=active';
		filterInput.value = this.jsonWhere;
		filterInput.addEventListener('input', () => { this.jsonWhere = filterInput.value.trim(); });

		// Escape hatch — manual path syntax (same as recipes + the command line).
		const adv = container.createEl('details', { cls: 'crosswalker-advanced' });
		adv.createEl('summary', { text: 'Advanced: type the record path yourself' });
		const advBlock = adv.createEl('div', { cls: 'crosswalker-field-block' });
		advBlock.createEl('div', {
			text: 'The same path syntax recipes and the command line use. Leave empty when the file itself is the list.',
			cls: 'setting-item-description'
		});
		const pathInput = advBlock.createEl('input', { type: 'text', cls: 'crosswalker-field-input' });
		pathInput.placeholder = '$.objects[*]';
		pathInput.value = this.jsonIterator;
		pathInput.addEventListener('input', () => {
			this.setJsonIterator(pathInput.value.trim());
			syncSelection(false);
		});
		syncSelection(false);
	}

	/**
	 * Guided defaults — conservative, visible, overridable. On a fresh parse
	 * (no saved config matched) suggest obvious roles so a first import
	 * "unfolds" instead of demanding per-column decisions:
	 *   - a `title`/`name` column (or unique `id`-ish column) → Note title
	 *   - one low-cardinality `family`/`category`/`group`/`domain`/`function`
	 *     column → Hierarchy level (folders)
	 *   - a long-text `description`/`statement`/`text` column → Body content
	 * Suggested columns get a ✨ badge in Step 2; everything stays editable.
	 * A matched saved config always supersedes these.
	 */
	/** Sample values for a column from the parsed rows (eager array only; used
	 *  for delimiter detection in the folder-tree role). Streaming sources return
	 *  the column's pre-computed sampleValues instead. */
	private sampleValuesForColumn(name: string): string[] {
		if (this.parsedData && Array.isArray(this.parsedData.rows)) {
			return (this.parsedData.rows as Record<string, unknown>[])
				.slice(0, 200)
				.map((r) => String(r[name] ?? ''));
		}
		return (this.columnInfos.find((c) => c.name === name)?.sampleValues ?? []).map((v) => String(v ?? ''));
	}

	applySmartDefaults() {
		if (this.smartDefaultsApplied || this.appliedConfig || this.columnInfos.length === 0) return;
		this.smartDefaultsApplied = true;
		const rowCount = this.parsedData?.rowCount ?? 0;
		const lower = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, '_');
		const set = (name: string, useAs: string) => {
			this.columnConfigs.set(name, { useAs, outputKey: this.normalizeKey(name) });
			this.suggestedColumns.add(name);
		};

		// Note title: prefer an explicit title/name column — but only when it
		// actually carries distinct values (CPRT's subcategory rows have a `title`
		// column that is 100% EMPTY; suggesting it produced 0-note generations).
		// Fall back to a unique id-ish column.
		const usableAsTitle = (c: ColumnInfo) => c.uniqueCount >= Math.max(2, rowCount * 0.5);
		const titleCol =
			this.columnInfos.find((c) => ['title', 'name', 'control_name'].includes(lower(c.name)) && usableAsTitle(c)) ??
			this.columnInfos.find((c) => /(^|_)id(entifier)?$/.test(lower(c.name)) && c.uniqueCount >= rowCount * 0.9);
		if (titleCol) {
			// If the title/id column is a structured taxonomy id (DE.AE-02), the
			// magic move is to PARSE it into a folder tree instead of dumping flat.
			const folderTemplates = deriveIdSplitTemplates(titleCol.name, this.sampleValuesForColumn(titleCol.name));
			if (folderTemplates.length > 0) {
				this.columnConfigs.set(titleCol.name, { useAs: 'folder-tree', outputKey: this.normalizeKey(titleCol.name), folderTemplates });
				this.suggestedColumns.add(titleCol.name);
			} else {
				set(titleCol.name, 'title');
			}
		}

		// One hierarchy level: an obviously-grouping column with low cardinality.
		const hierCol = this.columnInfos
			.filter((c) => c !== titleCol)
			.filter((c) => /(family|category|group|domain|function|class)/.test(lower(c.name)))
			.filter((c) => c.uniqueCount > 1 && c.uniqueCount <= Math.max(20, rowCount * 0.1))
			.sort((a, b) => a.uniqueCount - b.uniqueCount)[0];
		if (hierCol) set(hierCol.name, 'hierarchy');

		// Body: a long-text description column.
		const bodyCol = this.columnInfos
			.filter((c) => c !== titleCol && c !== hierCol)
			.find((c) => /(description|statement|text|guidance)/.test(lower(c.name)));
		if (bodyCol) set(bodyCol.name, 'body');

		if (this.suggestedColumns.size > 0) {
			this.plugin.debug.info('wizard', 'smart-defaults', `Suggested roles for ${this.suggestedColumns.size} column(s)`, {
				suggestions: Array.from(this.suggestedColumns).map((n) => ({ column: n, useAs: this.columnConfigs.get(n)?.useAs }))
			});
		}
	}

	private async suggestIdentity(): Promise<void> {
		if (!this.parsedData) return;
		const { columns } = this.parsedData;
		this.trackingSuggestion = await suggestTrackingColumns(this.parsedData);
		this.trackingColumns = this.trackingColumnsChosen ? this.trackingColumns.filter((column) => columns.includes(column)) : [...this.trackingSuggestion];
		this.identitySuggestion = await suggestIdentityColumn(this.parsedData);
		if (this.identityColumnChosen && (this.identityColumn === null || this.parsedData.columns.includes(this.identityColumn))) return;
		this.identityColumnChosen = false;
		this.identityColumn = this.identitySuggestion.column;
	}

	/** The user's own flat list, not a recipe, a saved configuration or a nested source. */
	private isOwnFlatList(): boolean {
		return !!this.parsedData && !this.appliedConfig && !this.recognizedFastPath && !this.jsonNest
			&& !this.workbench?.getMapping().nest?.length;
	}

	/**
	 * Only a new import of the user's own flat list has this choice. A recipe or
	 * saved configuration keeps naming its controls the way it always has.
	 */
	private identityChoiceApplies(): boolean {
		return this.isOwnFlatList() && !statesIdentityItself(this.parsedData!.columns);
	}

	/** Of these columns, the ones that may be tracking details: never the ID, title or body. */
	private trackable(columns: readonly string[]): string[] {
		if (!this.parsedData || !this.isOwnFlatList()) return [];
		return recordableTrackingColumns(columns, this.parsedData.columns,
			this.identityRecipeInputs()?.recipe ?? { target: { layout: [] } }, this.newSetIdentityColumn());
	}

	// A level property is an ordinary managed field in the kept recipe, not
	// another setting on the set. A refresh may restore it, never invent it.
	private readingLevelFields?: Promise<void>;
	private readonly keptLevelFields = new Map<string, Readonly<Record<string, string>>>();

	private async loadLevelFields(set: DiscoveredImportSet): Promise<void> {
		if (!this.isOwnFlatList() || this.isWorkbenchMode() || !this.app.vault.adapter || !this.levelColumns().length) return;
		const digests = new Set<string>();
		for (const path of set.paths) {
			const file = this.app.vault.getFileByPath(path);
			const fm = file && this.app.metadataCache.getFileCache(file)?.frontmatter;
			if (!fm) continue;
			const stamp = recipeStampOf(fm);
			if (stamp.setId === set.id && stamp.digest) digests.add(stamp.digest);
			if (digests.size > 1) return;
		}
		const [digest] = digests;
		if (!digest) return;
		const kept = await readImportSetRecipe(this.app.vault.adapter, set.id, digest);
		const fields = kept?.target.also_emit?.frontmatter?.managed;
		if (fields) this.keptLevelFields.set(set.id, fields);
	}

	private classicLevelKeys(): Map<string, string> {
		if (!this.isOwnFlatList() || !this.parsedData) return new Map();
		const keys = levelPropertyKeys(this.columnConfigs, this.parsedData.columns);
		const set = this.refreshTargetSet();
		if (!set || !keys.size) return keys;
		const fields = this.keptLevelFields.get(set.id);
		if (fields) return new Map([...keys].filter(([column, key]) => fields[key] === `{${column}|optional}` || fields[key] === `{${column}}`));
		// The full layout hash is also proof when the kept copy is unavailable.
		const config = buildConfigFromWizardState(this.columnConfigs, this.parsedData.columns, undefined, keys);
		const recipe = legacyConfigToRecipe(config as ImportRecipe);
		return set.recipeHashes?.includes(computeRecipeHash(recipe.target, recipe.source)) ? keys : new Map<string, string>();
	}

	private levelColumns(): string[] {
		if (!this.workbench) return [...this.columnConfigs].filter(([, rule]) => rule.useAs === 'hierarchy' || rule.useAs === 'folder-tree').map(([key]) => key);
		const levels = this.workbench.getMapping().mappings.flatMap(mapping => mapping.levels);
		return [...new Set(levels.filter(level => level.destinations.some(d => d.primitive === 'folder' || d.primitive === 'note'))
			.flatMap(level => [level.source].flat()).flatMap(ref => 'column' in ref ? [ref.column] : []))];
	}

	private updateSpreadsheet(): void {
		if (!this.spreadsheet) return;
		const set = this.refreshTargetSet();
		const rule = set ?? newSpreadsheetRule(this.spreadsheet, this.fillDown, this.fillDown.length ? this.identityRecipeInputs()?.recipe : undefined, this.newSetIdentityColumn());
		if ([...(rule.fill_down ?? []), ...(rule.fill_down_groups ?? [])].some(column => !this.spreadsheet!.columns.includes(column))) return;
		const data = spreadsheetRows(this.spreadsheet, rule);
		if (data === this.parsedData) return;
		this.parsedData = data;
		this.workbench?.setPreviewSource(data);
		this.preparedIdentityRows = null;
	}

	private renderRepeatChoice(container: HTMLElement): void {
		this.repeatBox = container.createDiv({ cls: 'crosswalker-repeat' });
		this.refreshRepeatChoice();
	}

	private refreshRepeatChoice(): void {
		const box = this.repeatBox;
		const data = this.spreadsheet;
		if (!box || !data) return;
		box.replaceChildren();
		if (data.unmerged) box.createEl('p', { text: 'Each row in a vertically merged cell uses the value shown in Excel.', cls: 'setting-item-description' });
		const levels = this.levelColumns().filter(column => !spreadsheetIdentity(column, this.newSetIdentityColumn()));
		this.fillDown = this.fillDown.filter(column => levels.includes(column));
		this.updateSpreadsheet();
		const recipe = this.identityRecipeInputs()?.recipe;
		const folders = recipe ? folderColumns(recipe, this.newSetIdentityColumn()) : [];
		for (const column of levels) {
			const boundaries = groupColumns(data.columns, [column], [...folders, ...this.fillDown]);
			const sample = repeatExample(data, column, boundaries);
			if (!sample) continue;
			const enabled = this.fillDown.includes(column);
			const until = boundaries.length ? `, until ${boundaries.join(' or ')} changes` : '';
			new Setting(box).setName(`Repeat “${column}” in blank cells`)
				.setDesc(`${plural(sample.count, 'row')} ${sample.count === 1 ? 'has' : 'have'} a blank after a value like “${sample.example}”. ${enabled ? `Each blank uses the value above it${until}.` : 'Those cells will stay blank.'}`)
				.addToggle(toggle => toggle.setValue(enabled).onChange(value => {
					this.step3Signature = null;
					this.fillDown = value ? [...this.fillDown, column] : this.fillDown.filter(key => key !== column);
					this.scheduleDraftSave();
					this.refreshRepeatChoice();
					if (this.workbench) this.renderStep();
				}));
		}
	}

	/** "Tracking details", shown where columns are chosen and again on review. */
	private renderTrackingChoice(container: HTMLElement): void {
		this.trackingChoiceEl = container.createDiv({ cls: 'crosswalker-tracking-columns' });
		this.refreshTrackingChoice();
	}

	/** Redrawn on its own, because giving a column another role can add or remove it here. */
	private refreshTrackingChoice(): void {
		const box = this.trackingChoiceEl;
		if (!box || !this.parsedData) return;
		box.replaceChildren();
		const possible = this.trackable(this.parsedData.columns);
		if (possible.length === 0) return;
		const chosen = this.trackingColumns.filter((column) => possible.includes(column));
		const others = possible.filter((column) => !chosen.includes(column));
		const change = (columns: string[]): void => {
			this.trackingColumns = columns;
			this.trackingColumnsChosen = true;
			this.scheduleDraftSave();
			this.refreshTrackingChoice();
		};
		new Setting(box)
			.setName('Tracking details')
			.setDesc(chosen.length > 0
				? 'Changes to these columns do not affect approvals: a refresh updates the note, and evidence you approved still counts. If a column is part of the requirement, remove it, because a real change to it would not cancel an approval.'
				: 'Every column counts as part of the requirement, so a change to any of them cancels approvals. Add the columns you use only for upkeep, such as an owner or a last review date.')
			.addButton((button) => button.setButtonText('Add a column').setDisabled(others.length === 0).onClick(() => {
				new ColumnPicker(this.app, others, 'Choose a column whose changes should not affect approvals', (column) => change([...chosen, column])).open();
			}));
		if (chosen.length === 0) return;
		const list = box.createDiv({ cls: 'crosswalker-tracking-list' });
		for (const column of chosen) {
			const chip = list.createEl('button', { cls: 'crosswalker-tracking-chip', attr: { 'aria-label': `Remove ${column}` } });
			chip.createSpan({ text: column });
			setIcon(chip.createSpan({ cls: 'crosswalker-tracking-chip-x' }), 'x');
			chip.addEventListener('click', () => change(chosen.filter((other) => other !== column)));
		}
	}

	/** The choice again for a new import, or what the set being refreshed recorded. */
	private renderTrackingReview(container: HTMLElement): void {
		const refreshing = this.refreshTargetSet();
		if (!refreshing) {
			this.renderTrackingChoice(container);
			return;
		}
		const say = (text: string, cls = 'setting-item-description crosswalker-tracking-recorded'): void => { container.createEl('p', { text, cls }); };
		if (refreshing.trackingColumnsUnclear) {
			say('Crosswalker cannot tell which columns are tracking details for this import, because its notes record different lists or a damaged one. This refresh counts every column as part of the requirement, so approved evidence may need another look.', 'crosswalker-warning');
		} else if (refreshing.tracking_columns) {
			say(`Changes to these columns do not affect approvals: ${refreshing.tracking_columns.join(', ')}, as chosen when this was first imported.`);
			const { missing } = trackedHeaders(refreshing.tracking_columns, this.parsedData?.columns ?? [], { target: { layout: [] } }, refreshing.identity_column);
			if (missing.length > 0) say(`Crosswalker could not find exactly one column named ${missing.map((column) => `"${column}"`).join(' or ')} in your file. If you removed it, approvals are not affected. If you renamed it, or the file has it twice, put back a single column with that name before you refresh, because a new column counts as part of the requirement and every approval would need another look.`);
		} else if (this.trackable(this.trackingSuggestion).length > 0) {
			say('This import counts every column as part of the requirement, so changing an owner or a review date also means its evidence needs another look.');
		}
	}

	/** The column a new set would record now, exactly as planning and generation read it. */
	private newSetIdentityColumn(): string | undefined {
		return this.identityChoiceApplies() ? this.identityColumn ?? undefined : undefined;
	}

	/** "Recognize each control by", shown where columns are chosen and again on review. */
	private renderIdentityChoice(container: HTMLElement): void {
		if (!this.identityChoiceApplies() || !this.parsedData) return;
		const { columns, rowCount } = this.parsedData;
		const choices = identityColumnChoices(this.columnInfos, rowCount, this.identityColumn);
		if (choices.length === 0) return;
		// These exact headers name a control even when nothing is recorded, so
		// "Note name" alone would be untrue.
		const builtIn = ['id', 'control_id', 'code'].find((column) => columns.includes(column));
		new Setting(container.createDiv({ cls: 'crosswalker-identity-column' }))
			.setName('Recognize each control by')
			.setDesc(this.identityColumn
				? `If you reword a title in your file and import it again, Crosswalker finds the same control by its ${this.identityColumn}, so your evidence stays with it for you to check against the new wording. This does not change how notes are named.`
				: builtIn
					? `Rows that leave "${builtIn}" blank are recognized by their note name, so rewording one of those titles later makes a new control and leaves its evidence behind.`
					: 'If you reword a title in your file and import it again, Crosswalker treats it as a new control and your evidence stays on the old note. Choose a column whose values never change, such as a control ID.')
			.addDropdown((dropdown) => {
				for (const column of choices) dropdown.addOption(`column:${column}`, column);
				dropdown.addOption('', builtIn ? `"${builtIn}", or the note name where it is blank` : 'Note name');
				dropdown.setValue(this.identityColumn ? `column:${this.identityColumn}` : '').onChange((value) => {
					this.identityColumn = value === '' ? null : value.slice('column:'.length);
					this.identityColumnChosen = true;
					this.fillDown = this.fillDown.filter(column => !spreadsheetIdentity(column, this.newSetIdentityColumn()));
					this.step3Signature = null;
					this.updateSpreadsheet();
					this.scheduleDraftSave();
					this.renderStep();
				});
			});
		const unsuitable = this.identityColumn ? undefined : this.identitySuggestion?.unsuitable[0];
		if (unsuitable) {
			container.createEl('p', {
				text: unsuitable.reason === 'repeats'
					? `"${unsuitable.column}" was not chosen because too many rows share the same value.`
					: unsuitable.reason === 'blanks'
						? `"${unsuitable.column}" was not chosen because too many rows leave it blank.`
						: `"${unsuitable.column}" was not chosen because its values do not look like IDs.`,
				cls: 'setting-item-description',
			});
		}
	}

	/** The same answer on review: the choice for a new import, the recorded rule for a refresh, and the rows it refuses. */
	private renderIdentityReview(container: HTMLElement): void {
		const refreshing = this.refreshTargetSet();
		const repeat = refreshing ? refreshing.fill_down : this.fillDown;
		if (repeat?.length) container.createEl('p', { text: `Blank cells in ${repeat.join(', ')} repeat the value above them within each group. A refresh keeps this choice.` });
		if (refreshing && !repeat && this.spreadsheet?.unmerged) container.createEl('p', { text: 'This set was imported before merged cells were repeated. A refresh keeps the original blanks.' });
		if (refreshing) {
			const problem = identityColumnProblem(refreshing.identity_column, this.parsedData?.columns ?? []);
			if (problem) {
				container.createEl('p', { text: problem, cls: 'crosswalker-warning' });
				return;
			}
			if (refreshing.identity_column) {
				container.createEl('p', { text: `Recognizing each control by: ${refreshing.identity_column}, as chosen when this was first imported. With Replace existing, a note whose title changed is renamed. If Obsidian asks to update links, choose Always update so your links follow it.`, cls: 'setting-item-description crosswalker-identity-recorded' });
			} else if (this.newSetIdentityColumn()) {
				container.createEl('p', { text: 'This was first imported without choosing an ID column, so a refresh keeps recognizing its controls the way it did then.', cls: 'setting-item-description crosswalker-identity-recorded' });
			}
		} else {
			this.renderIdentityChoice(container);
		}
		const refused = this.refusedRows();
		if (refused.length === 0) return;
		const column = refreshing?.identity_column ?? this.identityColumn ?? 'ID';
		const box = container.createDiv({ cls: 'crosswalker-refused-rows' });
		box.createEl('p', { text: `${plural(refused.length, 'row')} will not become ${refused.length === 1 ? 'a note' : 'notes'}:`, cls: 'crosswalker-warning' });
		const list = box.createEl('ul');
		for (const row of refused.slice(0, 5)) list.createEl('li', { text: refusedRowLine(row, column) });
		if (refused.length > 5) list.createEl('li', { text: `${(refused.length - 5).toLocaleString()} more, listed in the results after you import.` });
		box.createEl('p', { text: `Fix these rows in your file first${refreshing ? '' : ', or choose another column'}.`, cls: 'setting-item-description' });
	}

	/** The rows this import would refuse, from the plan generation itself follows. */
	private refusedRows(): readonly RefusedRow[] {
		const refreshing = this.refreshTargetSet();
		if (!this.isOwnFlatList() && !(refreshing ? refreshing.identity_column : this.newSetIdentityColumn())) return [];
		// The column is gone, so the refresh stops before any row. Say only that.
		if (refreshing && identityColumnProblem(refreshing.identity_column, this.parsedData?.columns ?? [])) return [];
		return this.identityRefusals.get(this.candidateIdentities(refreshing ?? undefined)) ?? [];
	}

	/** The loaded rows that will become notes, for every figure and sample the review shows. */
	private importedRows(): Record<string, unknown>[] {
		if (!this.parsedData || !isEagerRows(this.parsedData.rows)) return [];
		const refused = new Set(this.refusedRows().map((row) => row.row));
		const rows = this.parsedData.rows as Record<string, unknown>[];
		return refused.size === 0 ? rows : rows.filter((_, index) => !refused.has(index + 1));
	}

	private importedRowCount(): number {
		return (this.parsedData?.rowCount ?? 0) - this.refusedRows().length;
	}

	async validateCurrentStep(): Promise<boolean> {
		switch (this.currentStep) {
			case 1:
				if (!this.sourceFile) {
					new Notice('Please select a file first.');
					return false;
				}
				// Parse file before moving to step 2
				if (!this.parsedData) {
					const parseSuccess = await this.parseSourceFile();
					if (!parseSuccess) return false;
					return await this.afterStep1Parse();
				}
				return true;
			case 2: {
				// Resolved (and forced, so a user who waited out an indexing refusal
				// gets a fresh answer) before step 3 renders, so the destination the
				// review screen shows is the one generation will actually write to.
				const { ok } = await this.prepareStep3(true);
				if (!ok && this.indexingBlocked) {
					new Notice(this.indexingBlocked, 10000);
					return false;
				}
				return true;
			}
			case 3:
				if (this.runAgainSetMissing()) return false;
				return !this.isWorkbenchMode() || this.validateImportSetSelection();
			default:
				return true;
		}
	}

	async parseSourceFile(): Promise<boolean> {
		if (!this.sourceFile) return false;

		// Phase 3.5c: thread a trace_id through the parse flow so CSV-parser
		// events correlate with the wizard's parse-start/complete events.
		const traceId = this.plugin.debug.newTraceId();
		return this.plugin.debug.withTrace(traceId, () => this.doParseSourceFile());
	}

	/**
	 * A message about reading the file, which Settings can turn off. Errors,
	 * refusals and import results use `Notice` directly and are always shown.
	 */
	private fileReadNotice(message: string): void {
		if (this.plugin.settings.showProgressNotices !== false) new Notice(message);
	}

	private async doParseSourceFile(): Promise<boolean> {
		if (!this.sourceFile) return false;

		this.isParsing = true;
		this.parseError = null;
		this.renderStep(); // Show loading state

		this.plugin.debug.info('wizard', 'parse-start', `Starting file parse: ${this.sourceFile.name}`, {
			fileName: this.sourceFile.name,
			fileSize: this.sourceFile.size,
			fileType: this.sourceType
		});

		try {
			if (this.sourceType === 'csv') {
				const useStreaming = shouldUseStreaming(this.sourceFile);
				this.plugin.debug.info('csv-parser', 'config', `CSV parser config (streaming=${useStreaming})`, { useStreaming });

				if (useStreaming) {
					this.fileReadNotice(`Large file detected (${(this.sourceFile.size / 1024 / 1024).toFixed(1)}MB). Using streaming parser...`);
				}

				this.parsedData = await parseCSVFile(this.sourceFile, {
					headerRow: this.xlsxHeaderRow + 1,
					streaming: useStreaming,
					onProgress: (progress) => {
						this.parseProgress = progress;
						// Update progress display periodically
						if (progress.percentComplete !== undefined && progress.percentComplete % 10 === 0) {
							this.renderStep();
						}
					}
				});

				// Analyze columns for type detection
				this.columnInfos = analyzeColumns(this.parsedData);

				this.plugin.debug.info('csv-parser', 'parse-complete', `CSV parsed: ${this.parsedData.rowCount} rows × ${this.parsedData.columns.length} columns`, {
					rowCount: this.parsedData.rowCount,
					columnCount: this.parsedData.columns.length,
					columns: this.parsedData.columns
				});

				this.fileReadNotice(`Parsed ${this.parsedData.rowCount} rows with ${this.parsedData.columns.length} columns.`);
			} else if (this.sourceType === 'xlsx') {
				this.parsedData = await parseXLSXFile(this.sourceFile, {
					sheet: this.selectedSheet ?? 0,
					headerRow: this.xlsxHeaderRow,
				});
				this.columnInfos = analyzeColumns(this.parsedData);

				this.plugin.debug.info('xlsx-parser', 'parse-complete', `XLSX parsed: ${this.parsedData.rowCount} rows × ${this.parsedData.columns.length} columns (sheet "${this.parsedData.sheetName}")`, {
					rowCount: this.parsedData.rowCount,
					columnCount: this.parsedData.columns.length,
					sheetName: this.parsedData.sheetName,
					headerRow: this.xlsxHeaderRow
				});

				this.fileReadNotice(`Parsed ${this.parsedData.rowCount} rows with ${this.parsedData.columns.length} columns from sheet "${this.parsedData.sheetName}".`);
			} else if (this.sourceType === 'json') {
				// No `where` here any more: the row filter is `source.where` now, and
				// it runs at generation under G1/G2/G3 (2026-08-27 contract §11). The
				// wizard therefore previews the WHOLE record list, and a filter that
				// names a column the source does not have fails loudly at preflight
				// instead of silently yielding zero rows or all of them.
				const jsonResult = await parseJSONFile(this.sourceFile, {
					iterator: this.jsonIterator,
				});
				this.parsedData = jsonResult;
				this.columnInfos = analyzeColumns(this.parsedData);

				this.plugin.debug.info('json-parser', 'parse-complete', `JSON parsed: ${jsonResult.rowCount} rows × ${jsonResult.columns.length} columns`, {
					rowCount: jsonResult.rowCount,
					columnCount: jsonResult.columns.length,
					iterator: this.jsonIterator,
					where: this.jsonWhere,
					skippedNonObjects: jsonResult.skippedNonObjects
				});

				const root = this.jsonStructure?.candidates.find((candidate) => candidate.iterator === this.jsonNest);
				const chain = root?.nested ?? [];
				if (root) {
					this.fileReadNotice(`Parsed ${root.count + chain.reduce((count, entry) => count + entry.count, 0)} records across ${chain.length + 1} levels: ${root.name} (${root.count}), ${chain.map((entry) => `${entry.field} (${entry.count})`).join(', ')}.`);
				} else {
					this.fileReadNotice(`Parsed ${jsonResult.rowCount} rows with ${jsonResult.columns.length} columns.`);
				}
			}

			this.spreadsheet = this.sourceType === 'json' ? null : this.parsedData;
			this.applySmartDefaults();
			await this.suggestIdentity();
			this.updateSpreadsheet();
			this.isParsing = false;
			return true;
		} catch (error) {
			this.parseError = error instanceof Error ? error.message : String(error);
			this.isParsing = false;

			this.plugin.debug.error('csv-parser', 'parse-error', 'Parse error', {
				error: this.parseError,
				stack: error instanceof Error ? error.stack : undefined
			});

			new Notice(`Parse error: ${this.parseError}`);
			this.renderStep();
			return false;
		}
	}

	async generate() {
		if (!this.parsedData) {
			new Notice('No data to generate. Please go back and select a file.');
			return;
		}
		// AM-10. Step 4 is reachable without ever having passed the step-2 Next
		// gate (a draft resumes straight onto it). Signature-guarded, so on every
		// normal path this is one string compare; on the path that skipped
		// discovery it is the scan that has to happen before anything is written.
		await this.prepareStep3();
		if (!this.validateImportSetSelection()) return;

		// Phase 3.5c: thread a fresh trace_id through the entire generation
		// flow. Every wizard / generation / Tier 2 / view event that fires
		// during this operation will carry the same trace_id, making the full
		// causal chain correlatable via `jq 'select(.trace_id == "<id>")'`.
		const traceId = this.plugin.debug.newTraceId();
		await this.plugin.debug.withTrace(traceId, () => this.doGenerate());
	}

	private async doGenerate(): Promise<void> {
		if (this.readingLevelFields) await this.readingLevelFields;
		if (!this.parsedData) return;

		// Build config from wizard state (preserves applied saved-config filename
		// template when no column is explicitly marked as 'title'). In workbench
		// mode the config only carries the legacy body mappings + a filename stem;
		// path + frontmatter come from the workbench recipe (recipeOverride).
		const workbenchMode = this.isWorkbenchMode() && !!this.workbench;
		const config = workbenchMode
			? this.buildWorkbenchConfig()
			: buildConfigFromWizardState(
				this.columnConfigs,
				this.parsedData.columns,
				this.appliedConfig?.config?.mapping?.filename,
				this.classicLevelKeys()
			);

		// Prepare generation options
		const outputPath = this.currentOutputPath();
		const options: GenerationOptions = {
			basePath: outputPath,
			overwriteMode: this.overwriteMode,
			createFolders: true,
			frameworkId: this.frameworkId || undefined,
			configId: this.appliedConfig?.id,
			sourceFileName: this.sourceFile?.name,
			tier2: {
				runProjection: this.plugin.runProjection,
				precomputeClosure: this.plugin.precomputeClosure,
			},
			// `recipeOverride` is NOT built here (B2): `this.workbench.buildRecipe()`
			// can throw (the single-structural-mapping guard, serialize.ts's
			// `assertSingleStructural`) — building it as part of this object
			// literal ran it OUTSIDE the try block below, so the throw became an
			// unhandled rejection and Generate silently did nothing. It's set just
			// before the `generateNotes` call, inside the try, so the existing
			// catch block's Notice + isGenerating reset handles it like any other
			// generation failure.
			...(workbenchMode && this.workbench
				? {
					// Mapping-driven facet memberships so Pass 1.5 enrichment materializes
					// facet hub notes with ORIGINAL-case names ("Access Control", not the
					// tagsafe "access-control"). Reads straight off the workbench mapping —
					// the same source the tag templates come from (spec §7k / facets.ts).
					facetsForRow: (row: Record<string, unknown>) =>
						deriveFacetMemberships(this.workbench!.getMapping(), row),
				}
				: {}),
			onProgress: (current, total, message) => {
				this.generationProgress = { current, total, message };
				// Update the progress card in place (no full re-render) when its
				// DOM exists; otherwise fall back to a render.
				if (this.progressEls) {
					const pct = total > 0 ? Math.round((current / total) * 100) : 0;
					this.progressEls.pct.setText(`${pct}%`);
					this.progressEls.fill.style.width = `${pct}%`;
					this.progressEls.count.setText(`${current.toLocaleString()} / ${total.toLocaleString()} notes`);
				} else if (current % 50 === 0 || current === total) {
					this.renderStep();
				}
			}
		};

		this.plugin.debug.info('wizard', 'generate-start', `Starting wizard generation (${this.parsedData.rowCount} rows)`, {
			basePath: options.basePath,
			overwriteMode: options.overwriteMode,
			frameworkId: options.frameworkId,
			rowCount: this.parsedData.rowCount
		});

		// Set generating state and show progress UI
		this.isGenerating = true;
		this.generationProgress = { current: 0, total: this.parsedData.rowCount, message: 'Starting...' };
		this.renderStep();

		// Gate 3: every bound import/refresh run records one terminal Execution Record.
		const selectedSet = this.selectedImportSet();
		const isRefreshRun = typeof selectedSet === 'object' && selectedSet !== null && 'id' in selectedSet;
		const recordingCfg = typeof this.plugin.createVaultExecutionRecording === 'function'
			? this.plugin.createVaultExecutionRecording(this.plugin.debug.currentTraceId())
			: null;
		const wizardRecorder = recordingCfg
			? new ExecutionRecorder({
				operation: isRefreshRun ? 'replay' : 'import',
				store: recordingCfg.store,
				auditEvents: recordingCfg.auditEvents,
				producer: recordingCfg.producer,
				traceId: recordingCfg.traceId,
				destination: outputPath || undefined,
				writePolicy: {
					overwrite_mode: this.overwriteMode,
					target_kind: 'active-vault',
					receipt_destination: 'vault-executions',
					source_copy: 'none',
				},
			})
			: null;

		try {
			if (wizardRecorder) {
				if (this.sourceFile && typeof this.sourceFile.arrayBuffer === 'function') {
					try {
						const rawBuf = await this.sourceFile.arrayBuffer();
						wizardRecorder.addInputBytes({
							role: 'source',
							label: this.sourceFile.name,
							bytes: new Uint8Array(rawBuf),
							...(this.sourceFile.type ? { mediaType: this.sourceFile.type } : {}),
						});
					} catch {
						// Best-effort source digest capture; generation proceeds.
					}
				}
				options.executionId = wizardRecorder.executionId;
				options.executionRecorder = wizardRecorder;
			}

			// B2: build the workbench recipe here, inside the try, so the
			// single-structural-mapping guard's throw (already a user-quality
			// message) is caught by the catch block below like any other
			// generation failure, instead of surfacing as a silent no-op.
			if (workbenchMode && this.workbench) {
				options.recipeOverride = this.effectiveWorkbenchRecipe();
			}

			// The UI keeps its comma shorthand. GenerationOptions carries the one
			// translated run expression across BOTH ordinary and workbench modes; the
			// engine applies it after resolving the recipe without changing which entry
			// path owns provenance. Blank input supplies no override.
			const sourceWhere = this.presetSourceWhere ?? shorthandToSourceExpression(this.jsonWhere);
			if (sourceWhere) options.sourceWhere = sourceWhere;

			// A direct generation entry must plan the same filtered/joined rows as
			// review. Never derive ownership candidates from the unshaped source.
			if (!this.preparedIdentityRows) {
				const inputs = this.identityRecipeInputs();
				if (inputs) this.preparedIdentityRows = await candidateSourceRows(this.parsedData, inputs.recipe);
			}
			options.importSet = selectedSet;
			options.fillDown = this.fillDown;
			const identityColumn = this.newSetIdentityColumn();
			if (identityColumn) options.identityColumn = identityColumn;
			const trackingColumns = this.trackable(this.trackingColumns);
			if (trackingColumns.length > 0) options.trackingColumns = trackingColumns;
			// The scheme is settled. Neither review field may retain shaped rows
			// while generation opens the source again and builds its own state.
			this.preparedIdentityRows = null;
			this.identityCandidateRows = null;
			releaseIdentityPlanningSource(this.parsedData);

			// Run generation
			const result = await generateNotes(
				this.app,
				this.spreadsheet ?? this.parsedData,
				config,
				options,
				this.plugin.debug
			);

			if (wizardRecorder && !wizardRecorder.isFinalized) {
				if (result.importSetId && /^iset-[a-z0-9]{6}$/.test(result.importSetId)) {
					wizardRecorder.setImportSetId(result.importSetId as ImportSetId);
				}
				if (options.recipeOverride) {
					wizardRecorder.setRecipeDocument(
						options.recipeOverride.recipe,
						options.recipeOverride,
						'inline',
					);
				} else if (this.appliedConfig) {
					wizardRecorder.setRecipeDocument(this.appliedConfig.id, this.appliedConfig, 'vault');
				}
				for (const rowErr of result.errors) {
					wizardRecorder.addError({
						code: 'wizard.row_error',
						message: rowErr.message,
						row: rowErr.row,
					});
				}
				wizardRecorder.markOutputsReached();
				const wroteAny = result.created.length + result.updated.length > 0;
				const status: ExecutionStatus = result.success
					? (result.errors.length > 0 ? 'partial' : 'succeeded')
					: (wroteAny ? 'partial' : 'failed');
				try {
					await wizardRecorder.finalize(status);
				} catch (recErr) {
					this.plugin.debug.warn('wizard', 'execution-receipt-failed', 'Could not persist wizard execution receipt', {
						error: recErr instanceof Error ? recErr.message : String(recErr),
					});
				}
			}

			this.isGenerating = false;
			this.progressEls = null;

			this.plugin.debug.info('wizard', 'generate-complete', `Wizard generation complete (${result.created.length} created, ${result.updated.length} updated)`, {
				success: result.success,
				created: result.created.length,
				updated: result.updated.length,
				skipped: result.skipped.length,
				errors: result.errors.length,
				duration: result.duration
			});

			// Show results
			if (result.success) {
				// AM-3. The moved and orphan counts ride on the success notice, on
				// EVERY run. A clean refresh closes the wizard without drawing a
				// results screen, so a screen-only report is a report the common case
				// never sees.
				//
				// AM-7. And an orphan count that was NOT COMPUTED is not zero. The
				// engine suppresses detection whenever it cannot prove it read the
				// whole source; printing `No orphans.` there tells a GRC user their
				// framework is intact when nobody checked. Tri-state, same rule as the
				// metadata cache: not-checked is its own answer and it is said out loud.
				const movedCount = result.moved?.length ?? 0;
				const orphanCount = result.orphans?.length ?? 0;
				const orphansChecked = result.orphansChecked !== false;
				const movedText = movedCount === 0 ? 'Nothing moved.' : `${movedCount} moved.`;
				const other = otherLeftSections(result.otherLeft ?? {});
				const leftCount = orphanCount - other.reduce((sum, section) => sum + section.items.length, 0);
				const orphanText = !orphansChecked
					? 'Orphans not checked.'
					: [leftCount > 0 ? `${plural(leftCount, 'orphan')}.` : 'No orphans.', ...other.map((section) => `${section.heading}: ${section.items.length}.`)].join(' ');
				// Anything but a clean, fully checked run sends the user to the screen
				// that carries the detail, and the same flag gates drawing it below.
				const needsResults = !!result.sourceCheckSaveWarning || movedCount > 0 || orphanCount > 0 || (result.leftControls?.length ?? 0) > 0 || !orphansChecked || (result.conflicts?.length ?? 0) > 0 || result.approvalChanges !== undefined || result.skippedChanges !== undefined;
				const affected = result.approvalChanges?.affected;
				const approvalText = affected ? ` ${affectedSummaryText(affected)}.` : '';
				const skippedNotice = result.skippedChanges ? ` ${skippedChangesNoticeText(result.skippedChanges)}` : '';
				const counts = `${movedText} ${orphanText}${approvalText}${skippedNotice}${needsResults ? ' See results.' : ''}`;
				const message = `✅ Created or updated ${plural(result.created.length + result.updated.length, 'note')}; ${plural((result.upToDate?.length ?? 0), 'note')} already up to date` +
					(result.skipped.length > 0 ? `, skipped ${result.skipped.length} existing` : '') +
					` in ${(result.duration / 1000).toFixed(1)}s. ${counts}`;
				new Notice(message, 5000);

				// AM-4. An identity collision (and any other row error) reaches the
				// user on a run that would otherwise close the window. "Success" with
				// nothing created, or with row-level errors, is a trap the user cannot
				// see; the results screen leads with the error list, so the notice
				// points at it rather than trying to summarize it here.
				if (result.errors.length > 0) {
					new Notice(`Import finished with ${result.errors.length} errors. See results.`, 10000);
				}
				if (result.conflicts && result.conflicts.length > 0) {
					new Notice(`⚠️ ${conflictCountText(result.conflicts)} See the results screen.`, 10000);
				}
				if (result.created.length === 0 && result.updated.length === 0 && (result.upToDate?.length ?? 0) === 0 && result.skipped.length === 0 && result.errors.length === 0) {
					new Notice('⚠️ Nothing was generated. Check that the Note title column actually has values (Step 2 "In the vault" preview shows the filename each row would get).', 10000);
				}

				// Delete the in-progress draft — generation succeeded, user is
				// done with this wizard instance. Set the flag first so onClose
				// doesn't re-save it after delete.
				this.skipDraftDeleteOnClose = true;
				if (this.draftId) {
					try {
						await this.plugin.draftStore.delete(this.draftId);
					} catch (err) {
						this.plugin.debug.warn('drafts', 'delete-after-success-failed', 'Could not delete draft after successful generation', {
							draftId: this.draftId,
							error: err instanceof Error ? err.message : String(err),
						});
					}
					this.draftId = null;
				}

				// Installed-framework discovery and derived reports both consume
				// the generated notes' identity frontmatter. Obsidian indexes that
				// metadata asynchronously after `vault.create()`. The workspace has
				// a direct-read fallback, while full projection intentionally fails
				// closed on an incomplete cache, so give the resolve queue a bounded
				// moment to drain before exposing the completed import.
				if (result.created.length + result.updated.length > 0) await this.waitForMetadataResolve();

				// Run again (slice 2): remember where this recipe ran, so its library
				// card can offer Run again into the same set. Never blocks the import.
				await this.recordRecipeRun(result.importSetId, options.overwriteMode ?? 'skip');

				// A-7. A successful run that rearranged the vault or left notes behind
				// has something the user must see, and closing on it is how `moved` and
				// `orphans` stayed invisible for as long as they did. Everything else
				// still closes straight through.
				// AM-4. Errors force the results screen. `result.success` stays true
				// for a run that hit per-row errors (an "Ambiguous identity" collision
				// is raised at row 0 and is the case that found this), and closing on
				// it destroyed the only surface that ever showed them. Same family as
				// the purge that reported success. Errors first, then the two counts.
				// AM-7 joins AM-4 here: a run that could not check for orphans has
				// something to explain, and the notice already points at this screen.
				if (result.errors.length > 0 || needsResults) {
					this.renderGenerationResults(result);
					return;
				}

				// Reached "done" — host decides what that means (close the
				// modal, or reset the workspace view to its launchpad).
				this.host.close();
			} else {
				// Show error summary
				const errorSummary = result.errors.slice(0, 3)
					.map(e => `Row ${e.row}: ${e.message}`)
					.join('\n');
				new Notice(`⚠️ Generation completed with errors:\n${errorSummary}`, 10000);

				// Render results in modal
				this.renderGenerationResults(result);
			}

		} catch (error) {
			this.isGenerating = false;
			const errorMessage = error instanceof Error ? error.message : String(error);

			if (wizardRecorder && !wizardRecorder.isFinalized) {
				wizardRecorder.addError({ code: 'wizard.generate_error', message: errorMessage });
				wizardRecorder.markOutputsNotReached(errorMessage);
				try {
					await wizardRecorder.finalize('failed');
				} catch {
					// Never mask the primary generation error.
				}
			}

			this.plugin.debug.error('wizard', 'generate-error', 'Wizard generation error', { error: errorMessage });
			new Notice(`❌ Generation failed: ${errorMessage}`, 10000);

			this.renderStep();
		}
	}

	/**
	 * Render generation results (errors/warnings) in the modal
	 */
	renderGenerationResults(result: {
		success: boolean;
		created: string[];
		updated?: string[];
		upToDate?: string[];
		skipped: string[];
		errors: { row: number; message: string }[];
		conflicts?: GenerationConflict[];
		filteredOut?: number;
		/** Entries the recipe says the publisher withdrew. */
		withdrawn?: number;
		crosswalkEdges?: { created: number; updated?: number; upToDate?: number; sets: string[]; summary?: string[]; orphans?: Array<{ curie: string; path: string }> };
		/** Notes the run relocated by identity. Empty unless a root actually moved. */
		moved?: Array<{ curie: string; from: string; to: string }>;
		/** Identities this set held that the source no longer produces. */
		orphans?: Array<{ curie: string; path: string }>;
		/** Controls that left the source (or hit a same-file-name refusal), with possible matches. */
		leftControls?: LeftControlEntry[];
		/** Controls this import leaves out, and group notes it no longer makes. */
		otherLeft?: OtherLeftNotes;
		/** What the refresh did to recorded approvals. Absent when there is nothing to say. */
		approvalChanges?: ApprovalChanges;
		/** Skipped controls that differ in the incoming file or have no recorded fingerprint. */
		skippedChanges?: SkippedChanges;
		/** AM-7. False when orphan detection was suppressed, so `no orphans` is never printed for a run that never looked. */
		orphansChecked?: boolean;
		sourceCheckSaveWarning?: string;
	}) {
		const hostEl = this.host.containerEl;
		hostEl.empty();

		const contentEl = hostEl.createDiv({ cls: 'crosswalker-wizard-content' });
		contentEl.createEl('h2', { text: 'Generation results' });

		// Summary
		const summary = contentEl.createEl('div', { cls: 'crosswalker-results-summary' });
		if (result.sourceCheckSaveWarning) summary.createEl('p').createEl('strong', { text: result.sourceCheckSaveWarning });
		summary.createEl('p', { text: `Created or updated: ${plural(result.created.length + (result.updated?.length ?? 0), 'note')}; already up to date: ${plural((result.upToDate?.length ?? 0), 'note')}` });
		if (result.crosswalkEdges) {
			summary.createEl('p', {
				text: result.crosswalkEdges.created + (result.crosswalkEdges.updated ?? 0) === 0 ? `No crosswalk links written; ${plural(result.crosswalkEdges.sets.length, 'link set')} checked under _crosswalker/mappings${result.crosswalkEdges.upToDate ? `; ${plural(result.crosswalkEdges.upToDate, 'link')} already up to date` : ''}.` : `Wrote ${plural(result.crosswalkEdges.created + (result.crosswalkEdges.updated ?? 0), 'crosswalk link')} to ${plural(result.crosswalkEdges.sets.length, 'link set')} under _crosswalker/mappings.`,
			});
			const linkOrphans = result.crosswalkEdges.orphans ?? [];
			if (linkOrphans.length > 0) {
				summary.createEl('p', {
					text: `🕳️ Orphans: ${linkOrphans.length} crosswalk ${linkOrphans.length === 1 ? 'link' : 'links'} no longer in the source. They were kept, not deleted.`,
				});
			}
			for (const message of result.crosswalkEdges.summary ?? []) {
				summary.createEl('p', { text: message, cls: 'mod-warning' });
			}
		}
		if (result.skipped.length > 0) {
			summary.createEl('p', { text: `⏭️ Skipped: ${plural(result.skipped.length, 'existing note')}` });
		}
		const skippedChanges = result.skippedChanges;
		if (skippedChanges) {
			const changedLine = skippedChangedSummaryText(skippedChanges);
			if (changedLine) summary.createEl('p', { text: `⚠️ ${changedLine}`, cls: 'crosswalker-warning' });
			const detailsLine = skippedDetailsOnlySummaryText(skippedChanges);
			if (detailsLine) summary.createEl('p', { text: detailsLine });
			const uncomparableLine = skippedUncomparableSummaryText(skippedChanges);
			if (uncomparableLine) summary.createEl('p', { text: `⚠️ ${uncomparableLine}`, cls: 'crosswalker-warning' });
		}
		if (result.errors.length > 0) {
			summary.createEl('p', { text: `❌ Errors: ${result.errors.length}` });
		}
		// What the row filter dropped. Without this, a filter that quietly matched
		// nothing looks identical to a source that was simply small.
		if (result.filteredOut !== undefined && result.filteredOut > 0) {
			summary.createEl('p', {
				text: `🔍 Filtered out: ${result.filteredOut} ${result.filteredOut === 1 ? 'row' : 'rows'} did not match the filter.`,
			});
		}
		// A-7. `moved` and `orphans` were written by the engine and read by nothing,
		// which made two of the acceptance clauses untestable and hid a real answer
		// from the user. A move is a rearranged vault; an orphan is a control that
		// vanished from a framework release. Both are things a GRC user must see.
		//
		// `moved` is empty by construction while a refresh cannot change a root.
		// Rendering it now is what makes the future explicit relocation observable
		// the day it ships, instead of landing silent.
		//
		// The moved line renders even at zero. A refresh that moved nothing is the
		// contract holding, and a user who cannot see the zero cannot tell the
		// difference between "nothing moved" and "nobody checked".
		const moved = result.moved ?? [];
		summary.createEl('p', {
			text: moved.length === 0
				? '📦 Moved: 0 notes. Nothing was relocated.'
				: `📦 Moved: ${moved.length} ${moved.length === 1 ? 'note was' : 'notes were'} relocated.`,
		});
		const approvals = result.approvalChanges;
		if (approvals?.columnsUnclear) summary.createEl('p', { text: columnsUnclearText(), cls: 'crosswalker-warning' });
		if (approvals?.tracking) summary.createEl('p', { text: trackingChangeText(approvals.tracking) });
		if (result.withdrawn) summary.createEl('p', { text: withdrawnControlsText(result.withdrawn, result.skippedChanges?.withdrawnKept) });
		if (approvals?.withdrawn) summary.createEl('p', { text: `⚠️ ${withdrawnSummaryText(approvals.withdrawn)}.` });
		if (approvals?.affected) summary.createEl('p', { text: `⚠️ ${affectedSummaryText(approvals.affected)}.` });
		if (approvals?.unread) summary.createEl('p', { text: unreadLinksText(approvals.unread) });
		// The engine describes the controls that left. A mapping or evidence recipe
		// has none, only notes, and nothing may be claimed about their coverage.
		const describesControls = !!result.leftControls?.length || !!result.otherLeft;
		const leftControls: LeftControlEntry[] = describesControls ? result.leftControls ?? []
			: (result.orphans ?? []).map((orphan) => ({ curie: orphan.curie, path: orphan.path, status: 'none' as const }));
		// AM-7. A missing-control count that was not computed is not zero. Detection is
		// suppressed whenever the run cannot prove it read the whole source, and
		// absence then looks like a clean result. Say so plainly instead.
		if (result.orphansChecked === false) {
			summary.createEl('p', {
				text: leftControlsNotCheckedText(leftControls.length > 0),
			});
		} else if (leftControls.length > 0) {
			summary.createEl('p', {
				text: leftControlsSummaryText(leftControls.length, leftControls.some((entry) => !entry.doubt)),
			});
		}
		// A conflict carries the same weight as an error on this screen. A note
		// Crosswalker refused to touch is never data loss, but a refusal that only
		// reaches a log is a silent failure wearing a different hat.
		const conflicts = result.conflicts ?? [];
		if (conflicts.length > 0) {
			summary.createEl('p', {
				text: `⚠️ ${conflictCountText(conflicts)}`,
			});
		}

		// Error details
		if (result.errors.length > 0) {
			contentEl.createEl('h4', { text: 'Errors' });
			const errorList = contentEl.createEl('div', { cls: 'crosswalker-error-list' });

			for (const error of result.errors.slice(0, 20)) {
				errorList.createEl('p', {
					text: `Row ${error.row}: ${error.message}`,
					cls: 'crosswalker-error-item'
				});
			}

			if (result.errors.length > 20) {
				errorList.createEl('p', {
					text: `... and ${result.errors.length - 20} more errors`,
					cls: 'setting-item-description'
				});
			}
		}

		// Skipped controls that differ in the new file (or cannot be compared)
		if (skippedChanges) {
			for (const section of skippedChangeSections(skippedChanges, { surface: 'ui' })) {
				contentEl.createEl('h4', { text: section.heading });
				contentEl.createEl('p', { text: section.guidance, cls: 'setting-item-description' });
				const list = contentEl.createDiv({ cls: `crosswalker-left-controls-list crosswalker-skipped-changes crosswalker-skipped-${section.kind}` });
				this.renderPaged(contentEl, section.items, SKIPPED_CHANGES_DISPLAY_LIMIT, (control) => {
					const row = list.createDiv({ cls: 'crosswalker-left-control-item' }).createDiv({ cls: 'crosswalker-left-control-row' });
					const info = row.createDiv({ cls: 'crosswalker-left-control-info' });
					info.createEl('strong', { text: formatControlLabel(control), cls: 'crosswalker-left-control-label' });
					info.createSpan({ text: control.path, cls: 'crosswalker-left-control-path' });
					const open = row.createEl('button', { text: 'Open note', cls: 'crosswalker-left-control-open' });
					open.addEventListener('click', () => { void this.openResultNote(control.path); });
				});
			}
		}

		// Approved evidence that stopped counting
		for (const [heading, guidance, controls] of [
			['Withdrawn controls with approved evidence', ['The links are still in the vault, and the coverage report lists them. If the publisher named a replacement, check whether the evidence supports it and link it there.'], approvals?.withdrawn?.controls],
			[AFFECTED_CONTROLS_HEADING, approvals?.affected ? affectedGuidance(approvals.affected) : [], approvals?.affected?.controls],
		] as const) {
			if (!controls) continue;
			contentEl.createEl('h4', { text: heading });
			for (const text of guidance) contentEl.createEl('p', { text, cls: 'setting-item-description' });
			const list = contentEl.createDiv({ cls: 'crosswalker-left-controls-list crosswalker-affected-controls' });
			this.renderPaged(contentEl, controls, AFFECTED_CONTROLS_DISPLAY_LIMIT, (control) => {
				const row = list.createDiv({ cls: 'crosswalker-left-control-item' }).createDiv({ cls: 'crosswalker-left-control-row' });
				const info = row.createDiv({ cls: 'crosswalker-left-control-info' });
				info.createEl('strong', { text: formatControlLabel(control), cls: 'crosswalker-left-control-label' });
				info.createSpan({ text: control.path, cls: 'crosswalker-left-control-path' });
				if (control.links > 1) info.createSpan({ text: plural(control.links, 'approved link'), cls: 'crosswalker-left-control-reason' });
				const open = row.createEl('button', { text: 'Open note', cls: 'crosswalker-left-control-open' });
				open.addEventListener('click', () => { void this.openResultNote(control.path); });
			});
		}

		// Conflict details
		for (const [heading, group] of [
			['Notes left unchanged', conflicts.filter((conflict) => !conflict.imported && !conflict.backInSource)],
			['Notes not updated, except to count their controls again', conflicts.filter((conflict) => conflict.backInSource)],
			['Notes without updated links and lists', conflicts.filter((conflict) => conflict.imported)],
		] as const) {
			if (group.length === 0) continue;
			contentEl.createEl('h4', { text: heading });
			const list = contentEl.createEl('div', { cls: 'crosswalker-error-list' });
			for (const text of capConflictLines(group.map(conflictLine))) list.createEl('p', { text, cls: 'crosswalker-error-item' });
		}

		// Moved details
		if (moved.length > 0) {
			contentEl.createEl('h4', { text: 'Notes moved' });
			const list = contentEl.createEl('div', { cls: 'crosswalker-error-list' });
			for (const move of moved.slice(0, 20)) {
				list.createEl('p', {
					text: `${move.from} → ${move.to}`,
					cls: 'crosswalker-error-item',
				});
			}
			if (moved.length > 20) {
				list.createEl('p', { text: `... and ${moved.length - 20} more`, cls: 'setting-item-description' });
			}
		}

		// Controls no longer in the source (with possible matches)
		if (leftControls.length > 0) {
			const intro = leftControlsIntro(leftControls);
			contentEl.createEl('h4', { text: describesControls ? intro.heading : 'Notes no longer in the source' });
			contentEl.createEl('p', {
				text: describesControls ? intro.guidance : 'Nothing was moved, edited or deleted. Review these notes, and remove them yourself if they are gone for good.',
				cls: 'setting-item-description',
			});
			const list = contentEl.createDiv({ cls: 'crosswalker-left-controls-list' });
			const appendLeftControlItem = (entry: LeftControlEntry): void => {
				const item = list.createDiv({ cls: 'crosswalker-left-control-item' });
				const oldRow = item.createDiv({ cls: 'crosswalker-left-control-row' });
				const oldInfo = oldRow.createDiv({ cls: 'crosswalker-left-control-info' });
				oldInfo.createEl('strong', { text: formatControlLabel(entry), cls: 'crosswalker-left-control-label' });
				oldInfo.createSpan({ text: entry.path, cls: 'crosswalker-left-control-path' });
				const openOldBtn = oldRow.createEl('button', { text: 'Open old note', cls: 'crosswalker-left-control-open' });
				openOldBtn.addEventListener('click', () => { void this.openResultNote(entry.path); });

				const detail = item.createDiv({ cls: 'crosswalker-left-control-match' });
				const doubt = leftControlDoubtText(entry);
				if (doubt) detail.createEl('p', { text: doubt, cls: 'crosswalker-left-control-reason' });
				if (entry.status === 'match' && entry.match) {
					const matchTarget = entry.match;
					const matchRow = detail.createDiv({ cls: 'crosswalker-left-control-row' });
					const matchInfo = matchRow.createDiv({ cls: 'crosswalker-left-control-info' });
					const matchLabel = entry.reason === 'same-filename-refusal'
						? `Possible match: ${formatControlLabel(matchTarget)} (not created yet)`
						: `Possible match: ${formatControlLabel(matchTarget)}`;
					matchInfo.createSpan({ text: matchLabel, cls: 'crosswalker-left-control-match-label' });
					if (matchTarget.path) {
						matchInfo.createSpan({ text: matchTarget.path, cls: 'crosswalker-left-control-path' });
						const openNewBtn = matchRow.createEl('button', { text: 'Open possible match', cls: 'crosswalker-left-control-open' });
						openNewBtn.addEventListener('click', () => { void this.openResultNote(matchTarget.path!); });
					}
					const reasonCls = entry.reason === 'same-number-different-title' || entry.reason === 'same-filename-refusal'
						? 'crosswalker-left-control-reason is-caution'
						: 'crosswalker-left-control-reason';
					detail.createEl('p', { text: leftControlReasonText(entry), cls: reasonCls });
				} else {
					const several = entry.status === 'multiple';
					detail.createEl('p', { text: several ? leftControlMultipleText(entry, false) : leftControlNoneText(entry), cls: 'crosswalker-left-control-reason' });
					const openable = (several ? entry.candidates ?? [] : entry.similar ? [entry.similar] : []).filter((candidate) => Boolean(candidate.path));
					if (openable.length > 0) {
						const actions = detail.createDiv({ cls: 'crosswalker-left-control-candidates' });
						for (const candidate of openable) {
							const openCandidateBtn = actions.createEl('button', {
								text: `Open ${candidate.curie}`,
								cls: 'crosswalker-left-control-open',
							});
							openCandidateBtn.addEventListener('click', () => { void this.openResultNote(candidate.path!); });
						}
					}
				}
			};

			this.renderPaged(contentEl, leftControls, LEFT_CONTROLS_DISPLAY_LIMIT, appendLeftControlItem);
		}

		for (const { heading, guidance, noun, items } of otherLeftSections(result.otherLeft ?? {})) {
			contentEl.createEl('h4', { text: heading });
			contentEl.createEl('p', { text: guidance, cls: 'setting-item-description' });
			const list = contentEl.createDiv({ cls: 'crosswalker-left-controls-list crosswalker-other-left' });
			this.renderPaged(contentEl, items, LEFT_CONTROLS_DISPLAY_LIMIT, (note) => {
				const row = list.createDiv({ cls: 'crosswalker-left-control-item' }).createDiv({ cls: 'crosswalker-left-control-row' });
				const info = row.createDiv({ cls: 'crosswalker-left-control-info' });
				if (note.label) info.createEl('strong', { text: note.label, cls: 'crosswalker-left-control-label' });
				info.createSpan({ text: note.path, cls: 'crosswalker-left-control-path' });
				row.createEl('button', { text: 'Open note', cls: 'crosswalker-left-control-open' })
					.addEventListener('click', () => { void this.openResultNote(note.path); });
			}, noun);
		}

		const linkOrphans = result.crosswalkEdges?.orphans ?? [];
		if (linkOrphans.length > 0) {
			contentEl.createEl('h4', { text: 'Crosswalk links no longer in the source' });
			contentEl.createEl('p', {
				text: 'These links were made by an earlier import of this set and the source no longer contains them. Nothing was deleted. Review them and remove them yourself if they are gone for good.',
				cls: 'setting-item-description',
			});
			const list = contentEl.createEl('div', { cls: 'crosswalker-error-list' });
			for (const orphan of linkOrphans.slice(0, 20)) {
				list.createEl('p', { text: `${orphan.curie}: ${orphan.path}`, cls: 'crosswalker-error-item' });
			}
			if (linkOrphans.length > 20) {
				list.createEl('p', { text: `... and ${linkOrphans.length - 20} more`, cls: 'setting-item-description' });
			}
		}

		// Close button (pinned below the scrollable results area)
		const footer = hostEl.createDiv({ cls: 'crosswalker-wizard-footer' });
		if (this.workbench) {
			const saveBtn = footer.createEl('button', { text: this.saveRecipeLabel(), cls: 'crosswalker-save-as-recipe' });
			saveBtn.addEventListener('click', () => this.openSaveRecipe());
			footer.createEl('div', { cls: 'crosswalker-footer-spacer' });
		}
		const closeBtn = footer.createEl('button', { text: 'Close' });
		closeBtn.addEventListener('click', () => this.host.close());
	}

	/** The first controls of a long list, then a button for the next ones. */
	private renderPaged<T>(container: HTMLElement, items: readonly T[], limit: number, append: (item: T) => void, noun = 'control'): void {
		let shown = Math.min(limit, items.length);
		items.slice(0, shown).forEach(append);
		if (items.length <= shown) return;
		const wrap = container.createDiv({ cls: 'crosswalker-left-controls-more' });
		const label = (remaining: number): string => remaining <= limit
			? `Show remaining ${plural(remaining, noun)}`
			: `Show ${limit} more (${remaining} remaining)`;
		const button = wrap.createEl('button', { text: label(items.length - shown), cls: 'crosswalker-left-controls-more-btn' });
		button.addEventListener('click', () => {
			const next = Math.min(shown + limit, items.length);
			items.slice(shown, next).forEach(append);
			shown = next;
			if (shown === items.length) wrap.remove();
			else button.textContent = label(items.length - shown);
		});
	}

	private async openResultNote(path: string): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (file instanceof TFile) {
			await this.app.workspace.getLeaf('tab').openFile(file);
			// In a dialog the new tab is hidden behind it, so the click looks dead.
			if (!this.host.exitLabel) new Notice(`Opened ${file.basename} in a tab behind this window.`);
			return;
		}
		new Notice(`Could not open ${path}: the note is no longer at that path.`);
	}
}

/**
 * Thin modal host for `ImportFlow` — back-compat surface for callers that
 * still want a dialog (command palette, settings launchpad; the workspace
 * view hosts the flow directly instead, spec §7n). Owns only the modal
 * chrome (width class, open/close plumbing); all wizard logic lives in
 * `ImportFlow`.
 */
export class ImportWizardModal extends Modal {
	private flow: ImportFlow;

	constructor(app: App, plugin: CrosswalkerPlugin, opts?: { presetRecipeId?: string; presetLibraryRecipeId?: string; prefillFile?: TFile; prefillBinding?: PrefillBinding; sourceWhere?: string; runAgain?: { run: RecipeRunRecord; recipeName: string; set?: { name: string; noteCount?: number } } }) {
		super(app);
		// Put workbench-specific shortcuts in a child scope. A child scope is consulted
		// before its parent, so this wins over Modal's own Escape-to-close binding and
		// an open evidence card or column chooser gets the first Escape. Registering on
		// Modal's scope instead would let Modal's earlier binding close the modal first.
		this.scope = new Scope(this.scope);
		this.flow = new ImportFlow(app, plugin, {
			containerEl: this.contentEl,
			close: () => this.close(),
			registerEscapeHandler: (handler) => {
				// `Scope.handleKey` stops at the first binding that matches a specific
				// key, whatever it returns, and only falls through to the parent scope
				// when nothing matched. So this handler owns both outcomes: closing the
				// modal here is what Modal's own binding, which this child scope has
				// always shadowed, would have done.
				this.scope.register([], 'Escape', () => {
					if (handler()) return false;
					this.close();
					return false;
				});
			},
		});
		if (opts?.presetRecipeId) this.flow.presetRecipeId = opts.presetRecipeId;
		if (opts?.presetLibraryRecipeId) this.flow.presetLibraryRecipeId = opts.presetLibraryRecipeId;
		if (opts?.sourceWhere) this.flow.presetSourceWhere = opts.sourceWhere;
		if (opts?.prefillFile) this.flow.pendingPrefill = opts.prefillFile;
		if (opts?.prefillBinding) this.flow.pendingPrefillBinding = opts.prefillBinding;
		if (opts?.runAgain) this.flow.startRunAgain(opts.runAgain.run, opts.runAgain.recipeName, opts.runAgain.set);
	}

	onOpen() {
		this.modalEl.addClass('crosswalker-wizard-modal');
		this.flow.onOpen();
	}

	onClose() {
		this.flow.onClose();
	}
}
