/** Framework stack picker, recognition, review and sequential framework import. */
import { plural } from '../../utils/plural';
import { copyTextWithFallback } from '../../utils/clipboard';
import { App, Modal, Notice, Setting, TFile } from 'obsidian';
import type CrosswalkerPlugin from '../../main';
import { computeSourceByteDigest } from '../../generation/hash';
import { discoverImportSets, recordCountOf, settleVaultIndex } from '../../generation/import-set';
import { evidenceJunctionFolder, outputRootPath } from '../../settings/folder-settings';
import { MAPPING_PRESETS } from '../recipe-registry';
import { ImportWizardModal, recognizedDestination, refreshRootProblem } from '../import-wizard';
import { parseRecognizedSource, runRecognizedImport } from '../run-recognized-import';
import { capConflictLines } from '../../generation/managed-body';
import { approvalChangeLines, withdrawnControlsText } from '../../generation/approval-changes';
import { removedControlsText } from '../../generation/left-controls';
import { applyHeaderAliases } from '../recipe-registry';
import { prepareSourceStage } from '../../source';
import { parseSssomTsv } from '../sssom-parser';
import { readCtidJson, readOlirWorkbookDetails } from './mapping-readers';
import { renderTemplate } from '../../render/template';
import { deriveCrosswalkEdgeRows } from '../../generation/crosswalk-edge-pass';
import type { ParsedData } from '../../types/config';
import { planStack, requiresStackConfirmation, stackPlanRow, stackPlanSummary, stackPlanTotal, type StackPlan, type StackPlanInput } from './stack-plan';
import { peekXLSXBytes } from '../parsers/xlsx-parser';
import { peekCSV, peekJSON } from '../vault-source-scan';
import { LARGE_FILE_BYTES } from '../vault-source-scan-runner';
import { recognizeStackSources, type StackCandidate, type StackRecognition, type StackSource } from './stack-recognize';
import { builtInMappingTsv, importMappingSlots, mappingCompletionText, needsLateCrosswalkRefresh, reconnectMappings, stackMappingDependencies, waitForIndexedDestination, type CompletedMapping } from './stack-run';
import { frameworkImportError } from './stack-errors';
import { effectiveSssomDigest } from '../sssom-importer';
import { MAPPING_SET_UPGRADED } from '../../mappings/mapping-recipe';
import { checkpointFrameworkOutcome, fromDefinition, mappingKey, replaceStackDefinition, slotRunChoices, mappingSlotRunChoices, toDefinition,
	type RunChoice, type StackDefinition, type StackRunRecord, type SlotRunFact } from './stack-persistence';
import type { DiscoveredImportSet } from '../../generation/import-set';
import type { MappingForm } from '../../generation/import-set-block';
import { refreshFormText, renderMappingFormChoice } from '../mapping-form-choice';
import { STACK_PRESETS, type MappingPreset } from '../recipe-registry';
import {
	CONNECTOR_ONTOLOGY, CONNECTOR_REASON, DEFAULT_STACK_SELECTION,
	activeMappings, checklistPlainText, checklistRows, frameworkChoices, frameworkSlots,
	stackDetailDescription, slotDetailSummary, stackSourceWhere, stackRecipeHash, refreshRecipeProblem,
	STACK_PROFILES, CUSTOM_PROFILE_LABEL, CUSTOM_PROFILE_DESCRIPTION, applyProfile, availableOptionalMappings, newMappingForm, profileOf,
	type StackProfileId, type StackSelection,
} from './stack-model';
import {
	commitSavedStackBuildFileSession,
	exportGuidedSelectionToStackFile,
	saveStackBuildFileSession,
	summarizeStackBuildFile,
	updateStackBuildFileMetadata,
	type GuidedFrameworkSourceRef,
	type GuidedMappingSourceRef,
	type PreparedStackBuildFileSave,
	type StackBuildFileSession,
} from './stack-file-session';
import { OpenBuildFileModal, SaveBuildFileModal } from './stack-build-file-modals';
import { planStackBuild, StackFileError } from './stack-file-contract';
import { StackDownloadModal } from './stack-download-modal';

export class StackSetupModal extends Modal {
	private stackSelection: StackSelection = {
		...DEFAULT_STACK_SELECTION, chosen: [...DEFAULT_STACK_SELECTION.chosen], optionalMappings: [],
	};
	private screen: 'picker' | 'checklist' | 'recognize' | 'review' | 'complete' | 'build-file' = 'picker';
	private buildFileSession: StackBuildFileSession | null = null;
	private sourceFiles = new Map<string, TFile>();
	private sourceViews: StackSource[] = [];
	private recognition: StackRecognition = recognizeStackSources([], []);
	private folder = '';
	private busy = false;
	private indexing = false;
	private error = '';
	private largeSources = new Set<string>();
	private completed: { label: string; written: number; upToDate: number; crosswalkLinks: number; crosswalkLinksUpToDate: number; setId: string | null; folder: string; warnings: string[]; conflicts?: string[]; coverage?: string[] }[] = [];
	private discoveredSets: number | null = null;
	private mappingSets: CompletedMapping[] = [];
	private discoveredCounts = new Map<string, number>();
	private definition: StackDefinition | null;
	private readonly revisiting: boolean;
	private stackLabel: string;
	private knownSets = new Map<string, DiscoveredImportSet>();
	private sourceDigests = new Map<string, string>();
	private choices = new Map<string, RunChoice>();
	private runWarnings: string[] = [];
	private skipped = 0;
	private pendingFrameworkLinks: Array<{ slot: ReturnType<typeof frameworkSlots>[number]; fill: StackCandidate; file: TFile; setId: string; folder: string }> = [];
	private refreshAnswers = new Map<string, { text: string; open?: () => void }>();
	private stackPlan: StackPlan | null = null;
	private counting = false;
	private frameworkCounts = new Map<string, { notes: number; edges: number; folders: number; exact: boolean; failed: boolean }>();
	private mappingCounts = new Map<string, { notes: number; failed: boolean }>();
	/** Store as choice per mapping id, for rows that will mint a NEW set only. */
	private mappingForms = new Map<string, MappingForm>();
	/**
	 * Mapping form a chosen profile sets for this run's NEW mapping sets. Run
	 * scoped: never persisted, cleared on close. Per-row choices still win.
	 */
	private runMappingForm: MappingForm | null = null;
	private parsedFrameworks = new Map<string, ParsedData>();
	private reviewCountMs = 0;

	constructor(app: App, private plugin: CrosswalkerPlugin, definition?: StackDefinition, private onChanged?: () => void) {
		super(app);
		this.modalEl.addClass('crosswalker-stack-modal');
		this.definition = definition ?? null;
		this.revisiting = !!definition;
		this.stackLabel = definition?.label ?? STACK_PRESETS[0].label;
		if (definition) {
			this.stackSelection = fromDefinition(definition);
			this.screen = 'recognize';
		}
	}

	onOpen(): void { this.render(); }
	onClose(): void { this.runMappingForm = null; this.buildFileSession = null; this.contentEl.empty(); this.onChanged?.(); }

	private render(): void {
		const root = this.contentEl;
		root.empty();
		root.addClass('crosswalker-stack-content');
		if (this.screen === 'build-file') this.renderBuildFile(root);
		else if (this.screen === 'picker') this.renderPicker(root);
		else if (this.screen === 'checklist') this.renderChecklist(root);
		else if (this.screen === 'recognize') this.renderRecognition(root);
		else if (this.screen === 'review') this.renderReview(root);
		else this.renderComplete(root);
	}

	private openBuildFileDialog(): void {
		new OpenBuildFileModal(this.app, (session) => {
			this.buildFileSession = session;
			this.error = '';
			this.screen = 'build-file';
			this.render();
		}).open();
	}

	private prepareGuidedBuildFileSave(): PreparedStackBuildFileSave {
		const slots = frameworkSlots(this.stackSelection);
		const frameworkSources: Record<string, GuidedFrameworkSourceRef> = {};
		for (const slot of slots) {
			const fill = this.recognition.fills.find((item) => item.slot.ontology === slot.ontology);
			if (!fill) continue;
			const destination = recognizedDestination(
				slot.entry,
				outputRootPath(this.plugin.settings),
				evidenceJunctionFolder(this.plugin.settings),
			) ?? outputRootPath(this.plugin.settings);
			frameworkSources[slot.ontology] = {
				path: fill.source.path,
				destination,
				...(fill.table ? { sheet: fill.table } : {}),
				headerRow: fill.headerRow,
			};
		}

		const mappingSources: Record<string, GuidedMappingSourceRef> = {};
		const mappingForms: Record<string, MappingForm> = {};
		for (const mapping of activeMappings(this.stackSelection, slots)) {
			if (mapping.kind === 'from-slot') continue;
			mappingForms[mapping.id] = this.mappingFormFor(mapping);
			const fill = this.recognition.mappingFills.find((item) => item.mapping.id === mapping.id);
			if (fill) {
				mappingSources[mapping.id] = {
					path: fill.source.path,
					destination: `_crosswalker/mappings/${mapping.from}-to-${mapping.to}`,
				};
			}
		}

		return exportGuidedSelectionToStackFile({
			selection: this.stackSelection,
			label: this.stackLabel,
			frameworkSources,
			mappingSources,
			mappingForms,
			runMappingForm: this.runMappingForm,
			defaultMappingForm: this.plugin.settings.defaultMappingForm,
		});
	}

	private saveBuildFileDialog(): void {
		let prepared: PreparedStackBuildFileSave;
		try {
			prepared = this.buildFileSession
				? saveStackBuildFileSession(this.buildFileSession)
				: this.prepareGuidedBuildFileSave();
		} catch (error) {
			this.error = error instanceof Error ? error.message : 'Could not save this build file.';
			this.render();
			return;
		}
		this.error = '';
		new SaveBuildFileModal(this.app, prepared, this.buildFileSession?.vaultPath, (result) => {
			if (this.buildFileSession) {
				this.buildFileSession = commitSavedStackBuildFileSession(this.buildFileSession, result.stack, result.vaultPath);
			}
			this.error = '';
			this.render();
		}).open();
	}

	private renderBuildFile(root: HTMLElement): void {
		const session = this.buildFileSession;
		if (!session) {
			this.screen = 'picker';
			this.renderPicker(root);
			return;
		}
		const doc = session.document;
		const summary = summarizeStackBuildFile(session.loaded);

		root.createEl('h2', { text: 'Build file' });
		root.createEl('p', {
			text: 'Portable v0 .stack.json build file. All steps, IDs, order, references, and conditions stay intact on save.',
		});

		const scroll = root.createDiv({ cls: 'crosswalker-stack-scroll crosswalker-build-file-scroll' });
		scroll.createDiv({
			cls: 'crosswalker-stack-muted crosswalker-build-file-origin',
			text: session.vaultPath
				? `Opened from vault: ${session.vaultPath}`
				: `Opened from file: ${session.sourceName}`,
		});

		if (this.error) {
			scroll.createDiv({ cls: 'crosswalker-stack-warning', text: this.error });
		}

		new Setting(scroll).setName('Build metadata').setHeading();
		new Setting(scroll)
			.setName('Build ID')
			.setDesc('Unique identifier for this portable build file.')
			.addText((text) => text
				.setValue(doc.id)
				.onChange((value) => {
					if (!this.buildFileSession) return;
					this.buildFileSession = updateStackBuildFileMetadata(this.buildFileSession, { id: value });
					this.error = '';
				}));
		new Setting(scroll)
			.setName('Label')
			.setDesc('Human-readable display name for this stack.')
			.addText((text) => text
				.setValue(doc.label)
				.onChange((value) => {
					if (!this.buildFileSession) return;
					this.buildFileSession = updateStackBuildFileMetadata(this.buildFileSession, { label: value });
					this.error = '';
				}));
		new Setting(scroll)
			.setName('Description')
			.setDesc('Summary of what this build file creates.')
			.addTextArea((area) => area
				.setValue(doc.description)
				.onChange((value) => {
					if (!this.buildFileSession) return;
					this.buildFileSession = updateStackBuildFileMetadata(this.buildFileSession, { description: value });
					this.error = '';
				}));
		new Setting(scroll)
			.setName('Public stack')
			.setDesc('Restricts logical paths and folders to public-domain, openly licensed, or synthetic content.')
			.addToggle((toggle) => toggle
				.setValue(doc.public)
				.onChange((value) => {
					if (!this.buildFileSession) return;
					this.buildFileSession = updateStackBuildFileMetadata(this.buildFileSession, { public: value });
					this.error = '';
				}));

		new Setting(scroll).setName('Logical inputs').setHeading();
		scroll.createDiv({
			cls: 'crosswalker-stack-muted',
			text: 'Logical references only. Host paths, source file bytes, and vault run history are never saved.',
		});
		if (summary.inputs.all.length === 0) {
			scroll.createDiv({ cls: 'crosswalker-stack-muted', text: 'No external input files declared.' });
		} else {
			for (const item of summary.inputs.all) {
				const row = scroll.createDiv({ cls: 'crosswalker-build-file-input-row' });
				row.createSpan({ cls: 'crosswalker-build-file-code', text: item.path });
				row.createSpan({
					cls: 'crosswalker-stack-muted',
					text: `${item.root} root, ${item.required ? 'required' : 'optional'}`,
				});
			}
		}

		if (summary.guardMarker) {
			new Setting(scroll).setName('Replacement guard').setHeading();
			const guardRow = scroll.createDiv({ cls: 'crosswalker-stack-result' });
			guardRow.createDiv({ cls: 'crosswalker-stack-choice-title', text: summary.guardMarker });
			guardRow.createDiv({ cls: 'crosswalker-stack-muted', text: 'Read-only guard marker preserved unchanged on save.' });
		}

		new Setting(scroll).setName(`Steps (${summary.steps.length})`).setHeading();
		for (const step of summary.steps) {
			const row = scroll.createDiv({
				cls: 'crosswalker-stack-result crosswalker-build-file-step',
				attr: {
					'data-step-id': step.id,
					'data-step-kind': step.kind,
					'data-step-readonly': 'true',
				},
			});
			const header = row.createDiv({ cls: 'crosswalker-build-file-step-header' });
			header.createSpan({ cls: 'crosswalker-stack-number', text: String(step.index) });
			header.createSpan({ cls: 'crosswalker-build-file-kind', text: step.kindLabel });
			header.createSpan({ cls: 'crosswalker-stack-choice-title', text: step.title });
			header.createSpan({ cls: 'crosswalker-build-file-badge', text: 'Read-only' });
			row.createDiv({ cls: 'crosswalker-stack-muted crosswalker-build-file-code', text: `ID: ${step.id}` });
			for (const detail of step.details) {
				row.createDiv({ cls: 'crosswalker-stack-muted', text: detail });
			}
		}

		const footer = root.createDiv({ cls: 'crosswalker-stack-footer' });
		new Setting(footer)
			.addButton((button) => button.setButtonText('Return to guided setup').onClick(() => {
				this.buildFileSession = null;
				this.error = '';
				this.screen = 'picker';
				this.render();
			}))
			.addButton((button) => button.setButtonText('Open build file').onClick(() => {
				this.openBuildFileDialog();
			}))
			.addButton((button) => button.setButtonText('Save build file').onClick(() => {
				this.saveBuildFileDialog();
			}))
			.addButton((button) => button.setButtonText('Preview build').setCta().onClick(() => {
				try {
					if (this.buildFileSession) new StackDownloadModal(this.app, planStackBuild(this.buildFileSession.document)).open();
				} catch (error) {
					this.error = error instanceof StackFileError ? error.message : 'Could not preview this build. Check the build file and try again.';
					this.render();
				}
			}));
	}

	private renderPicker(root: HTMLElement): void {
		root.createEl('h2', { text: 'Set up a framework stack' });
		root.createEl('p', { text: 'Pick the frameworks your team works with. Crosswalker adds the mappings that connect them.' });
		const scroll = root.createDiv({ cls: 'crosswalker-stack-scroll' });
		new Setting(scroll)
			.setName('Portable build file')
			.setDesc('Open or save a portable v0 .stack.json build file with all steps and conditions preserved.')
			.addButton((button) => button.setButtonText('Open build file').onClick(() => this.openBuildFileDialog()))
			.addButton((button) => button.setButtonText('Save build file').onClick(() => this.saveBuildFileDialog()));
		if (this.error) scroll.createDiv({ cls: 'crosswalker-stack-warning', text: this.error });
		scroll.createEl('h3', { text: 'Frameworks' });
		const slots = frameworkSlots(this.stackSelection);
		const chosen = new Set(this.stackSelection.chosen);
		for (const entry of frameworkChoices()) {
			const isConnector = slots.some((slot) => slot.ontology === entry.ontology && slot.role === 'connector');
			const row = scroll.createEl('label', { cls: 'crosswalker-stack-choice' + (isConnector ? ' is-connector' : '') });
			const checkbox = row.createEl('input', { type: 'checkbox', attr: { 'data-ontology': entry.ontology } });
			checkbox.checked = chosen.has(entry.ontology) || isConnector;
			checkbox.addEventListener('change', () => {
				if (entry.ontology === CONNECTOR_ONTOLOGY && isConnector && !checkbox.checked) {
					this.stackSelection.connectorExcluded = true;
				} else {
					const next = new Set(this.stackSelection.chosen);
					if (checkbox.checked) next.add(entry.ontology);
					else next.delete(entry.ontology);
					this.stackSelection.chosen = [...next];
					if (entry.ontology === CONNECTOR_ONTOLOGY && checkbox.checked) this.stackSelection.connectorExcluded = false;
					if (entry.ontology === 'cri-profile' && !checkbox.checked) this.stackSelection.connectorExcluded = false;
				}
				this.render();
			});
			const copy = row.createSpan({ cls: 'crosswalker-stack-choice-copy' });
			copy.createSpan({ cls: 'crosswalker-stack-choice-title', text: entry.label });
			if (isConnector) copy.createSpan({ cls: 'crosswalker-stack-muted', text: CONNECTOR_REASON });
			else if (entry.sourceLink?.note) copy.createSpan({ cls: 'crosswalker-stack-muted', text: entry.sourceLink.note });
		}
		scroll.createEl('h3', { text: 'Connections this stack will import' });
		const mappings = activeMappings(this.stackSelection);
		const endpoints = new Set(slots.map((slot) => slot.ontology));
		if (!mappings.length) scroll.createEl('p', { cls: 'crosswalker-stack-muted', text: 'Choose two connected frameworks to see their mappings.' });
		for (const mapping of mappings) {
			const row = scroll.createDiv({ cls: 'crosswalker-stack-connection' });
			row.createSpan({ text: mapping.label });
			row.createSpan({ cls: 'crosswalker-stack-muted', text: mapping.source });
			if (mapping.versionNote) row.createSpan({ cls: 'crosswalker-stack-muted', text: mapping.versionNote });
		}
		if (chosen.has('cri-profile') && chosen.has('nist-800-53') && !endpoints.has(CONNECTOR_ONTOLOGY)) {
			scroll.createEl('p', { cls: 'crosswalker-stack-warning', text: 'This profile will not connect to NIST 800-53 through CSF 2.0; tick the connector to restore that route.' });
		}
		const optional = MAPPING_PRESETS.filter((mapping) => mapping.optional && endpoints.has(mapping.from) && endpoints.has(mapping.to));
		if (optional.length) {
			scroll.createEl('h3', { text: 'Optional local mappings' });
			for (const mapping of optional) {
				const row = scroll.createEl('label', { cls: 'crosswalker-stack-choice' });
				const input = row.createEl('input', { type: 'checkbox', attr: { 'data-mapping': mapping.id } });
				input.checked = this.stackSelection.optionalMappings.includes(mapping.id);
				input.addEventListener('change', () => {
					this.stackSelection.optionalMappings = input.checked
						? [...this.stackSelection.optionalMappings, mapping.id]
						: this.stackSelection.optionalMappings.filter((id) => id !== mapping.id);
					this.render();
				});
				const copy = row.createSpan({ cls: 'crosswalker-stack-choice-copy' });
				copy.createSpan({ cls: 'crosswalker-stack-choice-title', text: mapping.label });
				copy.createSpan({ cls: 'crosswalker-stack-muted', text: mapping.source });
			}
		}
		this.renderProfile(scroll, slots.length, mappings.length);
		new Setting(scroll).setName('Detail').setDesc(stackDetailDescription(this.stackSelection))
			.addDropdown((dropdown) => dropdown.addOption('max', 'Every framework level as notes')
				.addOption('top-levels', 'Top framework levels as notes')
				.setValue(this.stackSelection.detail).onChange((value) => {
				this.stackSelection.detail = value as StackSelection['detail']; this.render();
			}));
		const footer = root.createDiv({ cls: 'crosswalker-stack-footer' });
		new Setting(footer).addButton((button) => button.setButtonText('Cancel').onClick(() => this.close()))
			.addButton((button) => button.setButtonText('Next: download checklist').setCta()
				.setDisabled(slots.length === 0).onClick(() => { this.error = ''; this.screen = 'checklist'; this.render(); }));
	}

	/**
	 * Profile control. Its value is derived from the fields on every render, so
	 * editing Detail or an optional mapping by hand shows Custom at once.
	 */
	private renderProfile(scroll: HTMLElement, frameworks: number, mappings: number): void {
		const current = profileOf(this.stackSelection, this.runMappingForm, this.plugin.settings.defaultMappingForm);
		const profile = STACK_PROFILES.find((item) => item.id === current);
		const setting = new Setting(scroll).setName('Profile').setDesc(profile?.description ?? CUSTOM_PROFILE_DESCRIPTION)
			.addDropdown((dropdown) => {
				for (const item of STACK_PROFILES) dropdown.addOption(item.id, item.label);
				dropdown.addOption('custom', CUSTOM_PROFILE_LABEL);
				const custom = dropdown.selectEl.querySelector<HTMLOptionElement>('option[value="custom"]');
				if (custom) custom.disabled = true;
				dropdown.selectEl.addClass('crosswalker-stack-profile-select');
				dropdown.setValue(current).onChange((value) => {
					if (value === 'custom') return;
					const next = applyProfile(this.stackSelection, value as StackProfileId, availableOptionalMappings(this.stackSelection));
					this.stackSelection = next.selection;
					this.runMappingForm = next.runMappingForm;
					this.render();
				});
			});
		setting.settingEl.addClass('crosswalker-stack-profile');
		setting.descEl.createDiv({ cls: 'crosswalker-stack-profile-hint crosswalker-stack-muted',
			text: `${plural(frameworks, 'framework')}, ${plural(mappings, 'mapping')} selected. Exact file counts appear on the review screen.` });
	}

	private renderChecklist(root: HTMLElement): void {
		root.createEl('h2', { text: 'Download these files' });
		root.createEl('p', { text: 'Save publisher files in any vault folder. Mappings marked built in or from file need no additional download.' });
		const scroll = root.createDiv({ cls: 'crosswalker-stack-scroll' });
		const rows = checklistRows(this.stackSelection);
		rows.forEach((item, index) => {
			const row = scroll.createDiv({ cls: 'crosswalker-stack-checklist-row', attr: { 'data-slot': item.id } });
			row.createSpan({ cls: 'crosswalker-stack-number', text: String(index + 1) });
			const body = row.createDiv({ cls: 'crosswalker-stack-checklist-body' });
			body.createDiv({ cls: 'crosswalker-stack-choice-title', text: item.label + (item.kind === 'framework' && item.role === 'connector' ? ' (connector)' : '') });
			body.createDiv({ cls: 'crosswalker-stack-muted', text: item.expectedFile });
			if (item.kind === 'mapping' ? item.mappingKind === 'download' : !!item.source && !item.source.startsWith('Get the file')) {
				body.createDiv({ cls: 'crosswalker-stack-muted', text: item.source });
			}
			if (item.licenceNote) body.createDiv({ cls: 'crosswalker-stack-muted', text: item.licenceNote });
			if (item.versionNote) body.createDiv({ cls: 'crosswalker-stack-muted', text: item.versionNote });
			if (item.publisherLink) row.createEl('a', {
				cls: 'crosswalker-stack-publisher', text: item.publisherLink.label,
				attr: { href: item.publisherLink.url, target: '_blank', rel: 'noopener noreferrer' },
			});
			else row.createSpan({ cls: 'crosswalker-stack-muted crosswalker-stack-source', text: item.kind === 'mapping' && item.mappingKind === 'built-in' ? 'Built in' : 'From file above' });
		});
		const footer = root.createDiv({ cls: 'crosswalker-stack-footer' });
		const buttons = new Setting(footer);
		buttons.addButton((button) => button.setButtonText('Copy checklist').onClick(async () => {
			const outcome = await copyTextWithFallback(this.app, checklistPlainText(rows), 'Checklist');
			if (outcome === 'copied') new Notice('Checklist copied as plain text.');
		}));
		buttons.addButton((button) => button.setButtonText('Back').onClick(() => { this.screen = 'picker'; this.render(); }));
		buttons.addButton((button) => button.setButtonText('Next: add the files').setCta()
			.onClick(() => { this.screen = 'recognize'; this.render(); }));
	}

	private refreshRecognition(): void {
		this.recognition = recognizeStackSources(this.sourceViews, frameworkSlots(this.stackSelection), undefined, this.stackSelection);
		this.render();
	}

	private async addVaultFile(file: TFile): Promise<void> {
		if (!['csv', 'tsv', 'xlsx', 'xls', 'json'].includes(file.extension.toLowerCase())) return;
		try {
			const bytes = new Uint8Array(await this.app.vault.readBinary(file));
			this.sourceDigests.set(file.path, computeSourceByteDigest(bytes));
			if (bytes.byteLength > LARGE_FILE_BYTES) this.largeSources.add(file.name);
			const peeks = file.extension === 'xlsx' || file.extension === 'xls'
				? peekXLSXBytes(bytes)
				: file.extension === 'json' ? peekJSON(new TextDecoder().decode(bytes))
					: peekCSV(new TextDecoder().decode(bytes));
			this.sourceFiles.set(file.path, file);
			this.sourceViews = [...this.sourceViews.filter((view) => view.path !== file.path),
				{ path: file.path, name: file.name, peeks }];
			this.error = '';
		} catch {
			this.error = `Could not read ${file.name}: its sheet or file format could not be parsed. Choose another publisher export or repair the file and try again.`;
		}
		this.refreshRecognition();
	}

	private async addExternalFiles(files: FileList | File[]): Promise<void> {
		this.busy = true;
		for (const file of Array.from(files)) {
			if (!/\.(csv|tsv|xlsx|xls|json)$/i.test(file.name)) continue;
			try {
				const folder = 'Sources/Stack files';
				if (!this.app.vault.getAbstractFileByPath('Sources')) await this.app.vault.createFolder('Sources');
				if (!this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder);
				let name = file.name;
				let attempt = 1;
				while (this.app.vault.getAbstractFileByPath(`${folder}/${name}`)) {
					name = file.name.replace(/(\.[^.]+)$/, `-${attempt++}$1`);
				}
				const saved = await this.app.vault.createBinary(`${folder}/${name}`, await file.arrayBuffer());
				await this.addVaultFile(saved);
			} catch {
				this.error = `Could not add ${file.name} to the vault. Check that Sources/Stack files is writable, then try again.`;
			}
		}
		this.busy = false;
		this.refreshRecognition();
	}

	private renderRecognition(root: HTMLElement): void {
		root.createEl('h2', { text: 'Add the files' });
		root.createEl('p', { text: 'Choose files or a vault folder. A file fills a slot only when its columns match confidently.' });
		const scroll = root.createDiv({ cls: 'crosswalker-stack-scroll' });
		const drop = scroll.createDiv({ cls: 'crosswalker-stack-drop' });
		drop.createSpan({ text: 'Drop files here, or ' });
		const picker = drop.createEl('input', { type: 'file', attr: { multiple: '', accept: '.csv,.tsv,.xlsx,.xls,.json', 'aria-label': 'Choose files' } });
		picker.addEventListener('change', () => { if (picker.files) void this.addExternalFiles(picker.files); });
		drop.addEventListener('dragover', (event) => { event.preventDefault(); drop.addClass('is-dragging'); });
		drop.addEventListener('dragleave', () => drop.removeClass('is-dragging'));
		drop.addEventListener('drop', (event) => {
			event.preventDefault(); drop.removeClass('is-dragging');
			if (event.dataTransfer?.files.length) void this.addExternalFiles(event.dataTransfer.files);
		});
		new Setting(scroll).setName('Vault folder').setDesc('Read supported files directly from this folder; no source files are moved.')
			.addText((text) => text.setPlaceholder('Sources').setValue(this.folder).onChange((value) => { this.folder = value.trim(); }))
			.addButton((button) => button.setButtonText('Choose folder').onClick(async () => {
				const prefix = this.folder.replace(/^\/+|\/+$/g, '');
				if (!prefix || !this.app.vault.getAbstractFileByPath(prefix)) {
					this.error = 'Vault folder not found. Enter an existing folder, then choose it again.'; this.render(); return;
				}
				const found = this.app.vault.getFiles().filter((file) => file.path.startsWith(`${prefix}/`));
				if (!found.length) { this.error = 'No files found in that folder. Choose a folder containing publisher exports.'; this.render(); return; }
				for (const file of found.slice(0, 500)) await this.addVaultFile(file);
				if (found.length > 500) this.error = 'Only the first 500 files were checked. Move the source exports to a smaller folder and choose it again.';
				this.refreshRecognition();
			}));
		if (this.error) scroll.createEl('p', { cls: 'crosswalker-stack-warning', text: this.error });
		if (this.largeSources.size) scroll.createEl('p', { cls: 'crosswalker-stack-muted',
			text: `${[...this.largeSources].join(', ')} exceeds the 5 MB header-scan limit. The full file was read to identify its sheet and columns.` });
		for (const slot of frameworkSlots(this.stackSelection)) {
			const fill = this.recognition.fills.find((item) => item.slot.ontology === slot.ontology);
			const maybe = this.recognition.mightMatch.find((item) => item.slot.ontology === slot.ontology);
			const wrong = this.recognition.wrongFiles.find((item) => item.slot?.ontology === slot.ontology);
			const row = scroll.createDiv({ cls: 'crosswalker-stack-result', attr: { 'data-slot': slot.ontology } });
			row.createDiv({ cls: 'crosswalker-stack-choice-title', text: slot.entry.label });
			row.createDiv({ text: fill ? `Recognized (${fill.score}): ${fill.source.name}` :
				maybe ? `Might match (${maybe.score}, ${maybe.matched} of ${maybe.expected} columns): ${maybe.source.name}` :
				wrong ? `Wrong file: ${wrong.source.name}` : 'Missing' });
			if (fill?.table) row.createDiv({ cls: 'crosswalker-stack-muted', text: `Sheet ${fill.table}, header row ${fill.headerRow + 1}` });
			if (wrong) row.createDiv({ cls: 'crosswalker-stack-warning', text: wrong.message });
			if (maybe && !fill) {
				new Setting(row).addButton((button) => button.setButtonText('Use anyway').onClick(() => {
					this.recognition.mightMatch = this.recognition.mightMatch.filter((item) => item !== maybe);
					this.recognition.fills.push(maybe); this.render();
				}));
			}
		}
		for (const ambiguity of this.recognition.ambiguities) {
			const row = scroll.createDiv({ cls: 'crosswalker-stack-warning' });
			row.createSpan({ text: ambiguity.message });
			const replacement = ambiguity.candidates[ambiguity.candidates.length - 1];
			new Setting(row).addButton((button) => button.setButtonText('Use this file').onClick(() => {
					this.sourceViews = this.sourceViews.filter((view) => view.path !== ambiguity.candidates[0].source.path);
					this.refreshRecognition();
				})).addButton((button) => button.setButtonText('Keep first file').onClick(() => {
					this.sourceViews = this.sourceViews.filter((view) => view.path !== replacement.source.path);
					this.refreshRecognition();
				}));
		}
		for (const outside of this.recognition.notInStack) scroll.createEl('p', { cls: 'crosswalker-stack-muted',
			text: `Not in this stack: ${outside.source.name} looks like ${outside.entry.label}. Add its framework in the picker or ignore this file.` });
		for (const wrong of this.recognition.wrongFiles.filter((item) => !item.slot))
			scroll.createEl('p', { cls: 'crosswalker-stack-warning', text: wrong.message });
		for (const mapping of activeMappings(this.stackSelection)) {
			const row = scroll.createDiv({ cls: 'crosswalker-stack-result', attr: { 'data-mapping': mapping.id } });
			row.createDiv({ cls: 'crosswalker-stack-choice-title', text: mapping.label });
			const mappingFile = this.recognition.mappingFills.find((fill) => fill.mapping.id === mapping.id);
			row.createDiv({ cls: 'crosswalker-stack-muted', text: mappingFile ? `Ready (${mappingFile.table}): ${mappingFile.source.name}` :
				mapping.kind === 'built-in' ? 'Ready (built in)' :
				mapping.kind === 'from-slot' && this.recognition.fills.some((fill) => fill.slot.ontology === mapping.from)
					? 'Ready (from framework file)' : 'Missing mapping file' });
		}
		const footer = root.createDiv({ cls: 'crosswalker-stack-footer' });
		new Setting(footer).addButton((button) => button.setButtonText('Back').onClick(() => { this.screen = 'checklist'; this.render(); }))
			.addButton((button) => button.setButtonText('Next: review').setCta()
				.setDisabled(this.busy || (!this.revisiting && this.recognition.fills.length !== frameworkSlots(this.stackSelection).length))
				.onClick(() => { void this.openReview(); }));
	}

	/** Choose a free address for a NEW set; never infer set identity from this path. */
	private destinationFor(candidate: StackCandidate): string {
		const preferred = recognizedDestination(
			candidate.slot.entry,
			outputRootPath(this.plugin.settings),
			evidenceJunctionFolder(this.plugin.settings),
		)
			?? outputRootPath(this.plugin.settings);
		if (!this.app.vault.getAbstractFileByPath(preferred)) return preferred;
		let suffix = 2;
		while (this.app.vault.getAbstractFileByPath(`${preferred} (new ${suffix})`)) suffix++;
		return `${preferred} (new ${suffix})`;
	}

	private get storedRun(): StackRunRecord | undefined {
		return this.plugin.settings.stackRuns.find((run) => run.stackId === this.definition?.id);
	}

	private async openReview(): Promise<void> {
		if (!this.revisiting && await settleVaultIndex(this.app) > 0) {
			this.error = 'Vault index is still loading. Wait a moment, then review this stack again.';
			this.render(); return;
		}
		if (this.revisiting) {
			this.busy = true;
			try {
				if (await settleVaultIndex(this.app) > 0) {
					this.error = 'Vault index is still loading. Wait a moment, then review this stack again.';
					return;
				}
				this.knownSets = new Map((await discoverImportSets(this.app)).map((set) => [set.id, set]));
				this.error = '';
				this.choices.clear();
				for (const slot of frameworkSlots(this.stackSelection)) {
					const fill = this.recognition.fills.find((item) => item.slot.ontology === slot.ontology);
					const fact = this.storedRun?.slotSets[slot.entry.id];
					const set = fact && this.knownSets.get(fact.importSetId);
					const hash = stackRecipeHash(slot, this.stackSelection.detail);
					const guard = set ? refreshRootProblem(set) ?? refreshRecipeProblem(slot.entry.id, set.recipeIds, hash, set.recipeHashes) : null;
					this.choices.set(slot.entry.id, slotRunChoices(fact, !!set, fill && this.sourceDigests.get(fill.source.path), hash, guard).selected);
				}
				for (const mapping of activeMappings(this.stackSelection)) {
					if (mapping.kind === 'from-slot') continue;
					const fill = this.recognition.mappingFills.find((item) => item.mapping.id === mapping.id);
					const source = fill?.source.path;
					const digest = mapping.kind === 'built-in' ? computeSourceByteDigest(new TextEncoder().encode(builtInMappingTsv()))
						: source && this.sourceDigests.get(source);
					const fact = this.storedRun?.mappingSets[mappingKey(mapping)];
					const set = fact && this.knownSets.get(fact.importSetId);
					const hash = effectiveSssomDigest(mapping.from, mapping.to, set?.recipeHashes);
					const recipeId = `sssom-${mapping.from}-to-${mapping.to}`;
					const guard = set ? refreshRootProblem(set) ?? refreshRecipeProblem(recipeId, set.recipeIds, hash, set.recipeHashes) : null;
					this.choices.set(mappingKey(mapping), mappingSlotRunChoices(mapping.from, mapping.to, fact, !!set, digest, hash, guard).selected);
				}
				this.screen = 'review';
			} catch {
				this.error = 'Could not check the vault import sets. Wait for indexing or repair unreadable notes, then review again.';
			} finally { this.busy = false; this.render(); if (this.screen === 'review') void this.countReview(); }
		} else { this.screen = 'review'; void this.countReview(); }
	}

	/** Count from the same parsed source and source-stage predicate used by generation. */
	private async countReview(): Promise<void> {
		this.refreshAnswers = new Map();
		this.counting = true; this.stackPlan = null; this.render();
		const start = performance.now();
		this.frameworkCounts.clear(); this.mappingCounts.clear(); this.parsedFrameworks.clear();
		for (const slot of frameworkSlots(this.stackSelection)) {
			const fill = this.recognition.fills.find((item) => item.slot.ontology === slot.ontology);
			const file = fill && this.sourceFiles.get(fill.source.path);
			if (!file || this.choices.get(slot.entry.id) === 'skip') continue;
			try {
				const source = new File([await this.app.vault.readBinary(file)], file.name);
				let parsed = applyHeaderAliases(await parseRecognizedSource(source, { file, entry: slot.entry, table: fill!.table, headerRow: fill!.headerRow }), slot.entry);
				if (!Array.isArray(parsed.rows)) {
					const rows: Record<string, unknown>[] = [];
					for await (const row of parsed.rows) rows.push(row);
					parsed = { ...parsed, rows, rowCount: rows.length };
				}
				this.parsedFrameworks.set(slot.entry.id, parsed);
				const recipe = slot.entry.recipe;
				const where = stackSourceWhere(slot.ontology, this.stackSelection.detail);
				const stage = await prepareSourceStage(parsed, where ? { ...recipe.source, where } : recipe.source);
				const rows: Record<string, unknown>[] = [];
				for await (const row of stage.rows) rows.push(row);
				stage.finalize();
				const paths = new Set<string>();
				const impliedPaths = new Set<string>();
				for (const row of rows) {
					let path = '';
					for (const level of recipe.target.layout) {
						if (level.mechanism !== 'folder') continue;
						try { const part = renderTemplate(level.template, row); if (!part) continue;
							path = `${path}/${part}`; paths.add(path);
							if (level.implied_concept) impliedPaths.add(path);
						} catch { /* A rendering failure makes folders an estimate. */ }
					}
				}
				let edgeCount = 0;
				for (const edge of recipe.target.crosswalks ?? []) {
					// Counting only: the release id never changes how many links a column yields.
					edgeCount += deriveCrosswalkEdgeRows(edge, slot.ontology, '',
						rows.map((row, index) => ({ row, curie: `review-${index}` }))).rows.length;
				}
				// The base destination folder and each rendered folder path are estimated.
				this.frameworkCounts.set(slot.entry.id, { notes: rows.length + impliedPaths.size, edges: edgeCount,
					folders: paths.size + 1, exact: impliedPaths.size === 0, failed: false });
			} catch {
				this.frameworkCounts.set(slot.entry.id, { notes: 0, edges: 0, folders: 0, exact: false, failed: true });
			}
		}
		for (const mapping of activeMappings(this.stackSelection)) {
			if (mapping.kind === 'from-slot' || this.choices.get(mappingKey(mapping)) === 'skip') continue;
			try {
				let notes: number;
				if (mapping.kind === 'built-in') notes = parseSssomTsv(builtInMappingTsv()).rows.length;
				else {
					const fill = this.recognition.mappingFills.find((item) => item.mapping.id === mapping.id);
					const file = fill && this.sourceFiles.get(fill.source.path);
					if (!file) continue;
					const bytes = new Uint8Array(await this.app.vault.readBinary(file));
					if (/\.json$/i.test(file.name)) notes = readCtidJson(new TextDecoder().decode(bytes), mapping.from).rows.length;
					else notes = readOlirWorkbookDetails(bytes, { subjectOntology: mapping.from, objectOntology: mapping.to,
						depad: mapping.id === 'cri-80053' ? 'subject' : 'object', reverse: mapping.id === 'cri-80053' }, [fill!.table], fill!.headerRow).rows.length;
				}
				this.mappingCounts.set(mapping.id, { notes, failed: false });
			} catch { this.mappingCounts.set(mapping.id, { notes: 0, failed: true }); }
		}
		this.reviewCountMs = performance.now() - start;
		this.plugin.debug.info('stack', 'count', `Stack review count: ${Math.round(this.reviewCountMs)} ms`);
		this.counting = false; this.updatePlan();
	}

	private updatePlan(): void {
		const slots: StackPlanInput['slots'][number][] = frameworkSlots(this.stackSelection).map((slot) => {
			const fill = this.recognition.fills.find((item) => item.slot.ontology === slot.ontology);
			const mode = this.choices.get(slot.entry.id) ?? 'new';
			const fact = this.storedRun?.slotSets[slot.entry.id];
			const root = mode === 'refresh' && fact ? this.knownSets.get(fact.importSetId)?.root ?? '' : fill ? this.destinationFor(fill) : '';
			const count = this.frameworkCounts.get(slot.entry.id);
			const extraRoots = (count?.edges ?? 0) ? [...new Set((slot.entry.recipe.target.crosswalks ?? []).map((edge) =>
				`_crosswalker/mappings/${slot.ontology}-to-${edge.to_ontology}`))] : [];
			return { id: slot.entry.id, label: slot.entry.label, root, extraRoots, mode: !fill && mode !== 'skip' ? 'skip' : mode,
				notes: { count: count?.notes ?? 0, exact: count?.exact ?? false },
				extraNotes: { count: count?.edges ?? 0, exact: (count?.edges ?? 0) === 0 },
				folders: { count: (count?.folders ?? 0) + extraRoots.reduce((n, edgeRoot) =>
					n + edgeRoot.split('/').reduce((m, _part, index, parts) =>
						m + (this.app.vault.getAbstractFileByPath(parts.slice(0, index + 1).join('/')) ? 0 : 1), 0), 0), exact: false }, failed: count?.failed ?? false,
				lateRefresh: slot.entry.recipe.target.crosswalks?.length && frameworkSlots(this.stackSelection).some((later) =>
					later.ontology !== slot.ontology && slot.entry.recipe.target.crosswalks?.some((edge) => edge.to_ontology === later.ontology)
					&& this.choices.get(later.entry.id) !== 'skip') ? slot.entry.label : undefined };
		});
		const mappings: StackPlanInput['mappings'][number][] = activeMappings(this.stackSelection)
			.filter((mapping) => mapping.kind !== 'from-slot').map((mapping) => {
				const mode = this.choices.get(mappingKey(mapping)) ?? 'new';
				const fact = this.storedRun?.mappingSets[mappingKey(mapping)];
				const root = mode === 'refresh' && fact ? this.knownSets.get(fact.importSetId)?.root ?? ''
					: `_crosswalker/mappings/${mapping.from}-to-${mapping.to}`;
				const count = this.mappingCounts.get(mapping.id);
				return { id: mapping.id, label: mapping.label, root, mode: !count && mode !== 'skip' ? 'skip' : mode,
					form: this.mappingFormFor(mapping),
					notes: { count: count?.notes ?? 0, exact: !!count && !count.failed },
					folders: { count: root.split('/').reduce((n, _part, index, parts) =>
						n + (this.app.vault.getAbstractFileByPath(parts.slice(0, index + 1).join('/')) ? 0 : 1), 0), exact: false },
					failed: count?.failed ?? false };
			});
		this.stackPlan = planStack({ slots, mappings }); this.render();
	}

	private confirmImport(): void {
		const plan = this.stackPlan;
		if (!plan || this.counting || (!stackPlanTotal(plan) && !plan.failed)) return;
		const threshold = this.plugin.settings.stackConfirmFileThreshold ?? 1000;
		if (!requiresStackConfirmation(plan, threshold)) { void this.importFrameworks(); return; }
		const dialog = new Modal(this.app);
		dialog.modalEl.addClass('crosswalker-stack-confirm');
		dialog.titleEl.setText('Confirm stack import');
		dialog.contentEl.createEl('p', { text: stackPlanSummary(plan) });
		const largest = [...plan.slots, ...plan.mappings].sort((a, b) =>
			(b.newFiles.count + b.rewrites.count) - (a.newFiles.count + a.rewrites.count))[0];
		if (largest) dialog.contentEl.createEl('p', { text: `Largest contributor: ${largest.label}, up to ${(largest.newFiles.count + largest.rewrites.count).toLocaleString()} files.` });
		for (const root of plan.roots) dialog.contentEl.createEl('p', { text: `Destination: ${root}` });
		dialog.contentEl.createEl('p', { cls: 'crosswalker-stack-muted', text: 'Counts the notes and folders this import writes. Source files you added are already in the vault and are not counted.' });
		new Setting(dialog.contentEl).addButton((button) => button.setButtonText('Back to review').onClick(() => dialog.close()))
			.addButton((button) => button.setButtonText('Import').setCta().onClick(() => { dialog.close(); void this.importFrameworks(); }));
		dialog.open();
	}

	/**
	 * The storage form a mapping row will run with. A refresh answers with its
	 * set's pinned form, never the dropdown or the setting: the importer refuses
	 * a refresh in the other form, and switching forms is a conversion job.
	 * A new set follows `newMappingForm`: per-row Store as choice, then the
	 * profile form for this run, then the setting, then notes.
	 */
	private mappingFormFor(mapping: MappingPreset): MappingForm {
		const set = this.mappingRefreshSet(mapping);
		if (set) return set.mapping_form ?? 'notes';
		return newMappingForm(this.mappingForms.get(mapping.id), this.runMappingForm, this.plugin.settings.defaultMappingForm);
	}

	/** The discovered set a mapping row refreshes, or undefined for a new set or skip. */
	private mappingRefreshSet(mapping: MappingPreset): DiscoveredImportSet | undefined {
		if (!this.revisiting || this.choices.get(mappingKey(mapping)) !== 'refresh') return undefined;
		const fact = this.storedRun?.mappingSets[mappingKey(mapping)];
		return fact ? this.knownSets.get(fact.importSetId) : undefined;
	}

	private renderRunChoice(row: HTMLElement, key: string, fact: SlotRunFact | undefined, digest: string | undefined,
		hash: string, recipeId: string, available: boolean, mapping?: Pick<MappingPreset, 'from' | 'to'>): void {
		const set = fact && this.knownSets.get(fact.importSetId);
		const guard = set ? refreshRootProblem(set) ?? refreshRecipeProblem(recipeId, set.recipeIds, hash, set.recipeHashes) : null;
		const state = mapping ? mappingSlotRunChoices(mapping.from, mapping.to, fact, !!set, digest, hash, guard)
			: slotRunChoices(fact, !!set, digest, hash, guard);
		if (state.message) row.createDiv({ cls: 'crosswalker-stack-warning', text: state.message });
		if (!available && state.selected !== 'skip') {
			row.createDiv({ cls: 'crosswalker-stack-muted', text: 'Add the source file to import this slot.' });
			return;
		}
		const selector = new Setting(row).setName('Import set');
		selector.addDropdown((dropdown) => {
			for (const mode of state.choices) dropdown.addOption(mode,
				mode === 'skip' ? 'Skip (already imported, unchanged)' : mode === 'refresh' ? `Refresh set ${fact!.importSetId}` : 'New set');
			dropdown.setValue(this.choices.get(key) ?? state.selected).onChange((mode) => { this.choices.set(key, mode as RunChoice); this.updatePlan(); });
		});
	}

	/**
	 * The answer belongs to the slot, never to the row that was clicked. Counting
	 * files redraws every row, so an answer written into the clicked row vanished
	 * when the count finished first, and the click looked dead.
	 */
	private async checkForRefresh(slot: StackCandidate['slot'], fill: StackCandidate): Promise<void> {
		const answers = this.refreshAnswers;
		const answer = (text: string, open?: () => void) => {
			answers.set(slot.ontology, { text, open });
			const row = Array.from(this.contentEl.querySelectorAll<HTMLElement>('.crosswalker-stack-result[data-slot]'))
				.find((candidate) => candidate.dataset.slot === slot.ontology);
			if (row && answers === this.refreshAnswers) this.drawRefreshAnswer(row, slot.ontology);
		};
		const file = this.sourceFiles.get(fill.source.path);
		if (!file) return;
		answer('Checking for an earlier import of this file.');
		try {
			if (await settleVaultIndex(this.app) > 0) {
				answer('Vault index is still loading. Wait a moment, then check for refresh again.');
				return;
			}
			const digest = computeSourceByteDigest(new Uint8Array(await this.app.vault.readBinary(file)));
			const known = (await discoverImportSets(this.app)).filter((set) =>
				set.sources.some((source) => source.sourceHash === digest));
			if (!known.length) {
				answer('No import set with this source fingerprint was found. Import as a new set.');
				return;
			}
			const expectedHash = stackRecipeHash(slot, this.stackSelection.detail);
			const matching = known.find((set) => !refreshRecipeProblem(
				slot.entry.id, set.recipeIds, expectedHash, set.recipeHashes));
			if (!matching) {
				const closest = known.find((set) => set.recipeIds.includes(slot.entry.id)) ?? known[0];
				answer(refreshRecipeProblem(slot.entry.id, closest.recipeIds, expectedHash, closest.recipeHashes) ?? '');
				return;
			}
			answer(`Looks like set ${matching.id}. New set remains selected. Refresh requires choosing that set in Import structured data.`, () => {
				this.close(); new ImportWizardModal(this.app, this.plugin, {
					presetRecipeId: matching.recipeIds.find((id) => id === slot.entry.id)!, prefillFile: file,
					sourceWhere: stackSourceWhere(slot.ontology, this.stackSelection.detail),
					prefillBinding: { sheet: fill.table || null, headerRow: fill.headerRow, iterator: file.extension === 'json' ? fill.table : null },
				}).open();
			});
		} catch {
			answer('Could not check for an earlier import. Check that the source file is still in the vault, then try again.');
		}
	}

	private drawRefreshAnswer(row: HTMLElement, slot: string): void {
		row.querySelector('.crosswalker-stack-refresh-answer')?.remove();
		const answer = this.refreshAnswers.get(slot);
		if (!answer) return;
		const box = row.createDiv({ cls: 'crosswalker-stack-refresh-answer' });
		box.createDiv({ cls: 'crosswalker-stack-refresh-offer', text: answer.text });
		const { open } = answer;
		if (open) new Setting(box).addButton((next) => next.setButtonText('Open import wizard to refresh').onClick(open));
	}

	private renderReview(root: HTMLElement): void {
		root.createEl('h2', { text: 'Review before import' });
		root.createEl('p', { text: this.revisiting ? 'Check each source and import-set choice. Refresh is never selected automatically.'
			: 'Frameworks import first, followed by each ready mapping. Every mapping gets a new import set. Missing mapping files stop the run before import.' });
		root.createDiv({ cls: 'crosswalker-stack-muted crosswalker-stack-review-detail',
			text: `Detail: ${this.stackSelection.detail === 'max' ? 'Every framework level as notes' : 'Top framework levels as notes'}.` });
		new Setting(root).setName('Stack name').addText((text) => text.setValue(this.stackLabel)
			.onChange((value) => { this.stackLabel = value; }));
		const scroll = root.createDiv({ cls: 'crosswalker-stack-scroll' });
		for (const slot of frameworkSlots(this.stackSelection)) {
			const fill = this.recognition.fills.find((item) => item.slot.ontology === slot.ontology);
			if (!fill && !this.revisiting) continue;
			const choice = this.choices.get(slot.entry.id);
			const recorded = this.storedRun?.slotSets[slot.entry.id];
			const rootPath = choice === 'skip' ? '' : choice === 'refresh' && recorded
				? this.knownSets.get(recorded.importSetId)?.root ?? '' : fill ? this.destinationFor(fill) : '';
			const row = scroll.createDiv({ cls: 'crosswalker-stack-result', attr: { 'data-slot': slot.ontology } });
			row.createDiv({ cls: 'crosswalker-stack-choice-title', text: slot.entry.label });
			row.createDiv({ text: `${slotDetailSummary(slot, this.stackSelection.detail)} ${fill ? `Source: ${fill.source.name}.${rootPath ? ` Lands in ${rootPath}.` : ''}` : 'No source file added.'}` });
			const planned = this.stackPlan?.slots.find((item) => item.id === slot.entry.id);
			if (planned) {
				row.dataset.plannedNotes = String(planned.notes.count + (planned.extraNotes?.count ?? 0));
				row.dataset.plannedMainNotes = String(planned.notes.count);
				row.dataset.plannedExtraNotes = String(planned.extraNotes?.count ?? 0);
				row.dataset.plannedExtraRoots = JSON.stringify(planned.extraRoots ?? []);
				row.dataset.plannedExact = String(planned.notes.exact && (planned.extraNotes?.exact ?? true));
				row.dataset.plannedRoot = planned.root;
			}
			row.createDiv({ cls: 'crosswalker-stack-count', text: this.counting ? 'Counting files...' : planned ? stackPlanRow(planned) : 'Count pending.' });
			if (planned?.lateRefresh) row.createDiv({ cls: 'crosswalker-stack-muted', text: `Also refreshes links in ${planned.lateRefresh}.` });
			if (this.revisiting) {
				this.renderRunChoice(row, slot.entry.id, this.storedRun?.slotSets[slot.entry.id],
					fill && this.sourceDigests.get(fill.source.path), stackRecipeHash(slot, this.stackSelection.detail),
					slot.entry.id, !!fill);
				continue;
			}
			if (!fill) continue;
			row.createDiv({ cls: 'crosswalker-stack-muted', text: 'Import set: New set' });
			new Setting(row).addButton((button) => button.setButtonText('Check for refresh')
				.onClick(() => { void this.checkForRefresh(slot, fill); }));
			this.drawRefreshAnswer(row, slot.ontology);
		}
		for (const mapping of activeMappings(this.stackSelection)) {
			const row = scroll.createDiv({ cls: 'crosswalker-stack-result', attr: { 'data-mapping': mapping.id } });
			row.createDiv({ cls: 'crosswalker-stack-choice-title', text: mapping.label });
			if (mapping.kind === 'from-slot') {
				const sourceSlot = frameworkSlots(this.stackSelection).find((slot) => slot.ontology === mapping.from);
				row.createDiv({ cls: 'crosswalker-stack-muted', text: `Comes with ${sourceSlot!.entry.label}. Not tracked separately.${
					newMappingForm(undefined, this.runMappingForm, this.plugin.settings.defaultMappingForm) === 'table' ? ' Inline links stay as notes.' : ''}` });
				const edges = this.frameworkCounts.get(sourceSlot!.entry.id)?.edges;
				row.createDiv({ cls: 'crosswalker-stack-count', text: this.counting ? 'Counting files...'
					: this.choices.get(sourceSlot!.entry.id) === 'skip' ? 'Skip: writes nothing.'
						: edges === undefined ? 'Could not count this file. The import can still run.'
							: `Writes about ${edges.toLocaleString()} crosswalk notes with ${sourceSlot!.entry.label}.` });
				continue;
			}
			const fill = this.recognition.mappingFills.find((item) => item.mapping.id === mapping.id);
			const source = fill?.source.path;
			const ready = mapping.kind === 'built-in' || !!source;
			row.createDiv({ cls: 'crosswalker-stack-muted', text: ready ? 'Ready' : 'Missing mapping file. Add the publisher export before importing.' });
			const planned = this.stackPlan?.mappings.find((item) => item.id === mapping.id);
			if (planned) {
				row.dataset.plannedNotes = String(planned.notes.count);
				row.dataset.plannedExact = String(planned.notes.exact);
				row.dataset.plannedRoot = planned.root;
			}
			row.createDiv({ cls: 'crosswalker-stack-count', text: this.counting ? 'Counting files...' : planned ? stackPlanRow(planned) : 'Count pending.' });
			if (this.revisiting) this.renderRunChoice(row, mappingKey(mapping), this.storedRun?.mappingSets[mappingKey(mapping)],
				mapping.kind === 'built-in' ? computeSourceByteDigest(new TextEncoder().encode(builtInMappingTsv()))
					: source && this.sourceDigests.get(source),
				effectiveSssomDigest(mapping.from, mapping.to, this.knownSets.get(this.storedRun?.mappingSets[mappingKey(mapping)]?.importSetId ?? '')?.recipeHashes),
				`sssom-${mapping.from}-to-${mapping.to}`, ready, mapping);
			const refreshSet = this.mappingRefreshSet(mapping);
			if (refreshSet) row.createDiv({ cls: 'crosswalker-stack-muted crosswalker-mapping-form-fixed', text: refreshFormText(refreshSet.mapping_form ?? 'notes') });
			else if (ready && (!this.revisiting || (this.choices.get(mappingKey(mapping)) ?? 'new') === 'new')) {
				renderMappingFormChoice(row, this.mappingFormFor(mapping), (form) => {
					this.mappingForms.set(mapping.id, form);
					this.updatePlan();
				});
			}
		}
		if (this.error) scroll.createDiv({ cls: 'crosswalker-stack-warning', text: this.error });
		if (this.indexing) scroll.createDiv({ cls: 'crosswalker-stack-muted', text: 'Waiting for the vault to index the notes just written...' });
		if (this.completed.length) scroll.createDiv({ text: `${plural(this.completed.reduce((sum, item) => sum + item.written, 0), 'framework note')} created or updated. ${plural(this.skipped, 'slot')} skipped. Remaining mappings will run next.` });
		root.createDiv({ cls: 'crosswalker-stack-total', attr: { 'data-count-ms': String(Math.round(this.reviewCountMs)) },
			text: this.counting ? 'Counting files...' : this.stackPlan ? stackPlanSummary(this.stackPlan) : 'Count pending.' });
		const footer = root.createDiv({ cls: 'crosswalker-stack-footer' });
		new Setting(footer).addButton((button) => button.setButtonText('Back').setDisabled(this.busy)
			.onClick(() => { this.error = ''; this.screen = 'recognize'; this.render(); }))
			.addButton((button) => button.setButtonText('Save build file').setDisabled(this.busy)
				.onClick(() => this.saveBuildFileDialog()))
			.addButton((button) => button.setButtonText(this.stackPlan && !stackPlanTotal(this.stackPlan) && !this.stackPlan.failed ? 'Nothing to write'
				: this.stackPlan ? `Import stack (${this.stackPlan.totals.newFiles.exact && this.stackPlan.totals.rewrites.exact && !this.stackPlan.failed ? '' : '~'}${stackPlanTotal(this.stackPlan).toLocaleString()} files)` : 'Counting files...').setCta()
				.setDisabled(this.busy || this.counting || !this.stackPlan || (!stackPlanTotal(this.stackPlan) && !this.stackPlan.failed))
				.onClick(() => this.confirmImport()));
	}

	private async saveDefinition(): Promise<boolean> {
		if (!this.stackLabel.trim()) {
			this.error = 'Stack name is empty. Enter a name before importing.';
			this.render(); return false;
		}
		const next = toDefinition(this.stackSelection, this.definition?.id, this.stackLabel.trim(), this.definition?.createdAt);
		const saved = replaceStackDefinition(this.plugin.settings.stacks, this.plugin.settings.stackRuns, next);
		this.plugin.settings.stacks = saved.stacks;
		this.plugin.settings.stackRuns = saved.stackRuns;
		await this.plugin.saveSettings();
		this.definition = next;
		return true;
	}

	private async recordFact(key: string, fact: SlotRunFact, mapping: boolean): Promise<void> {
		if (!this.definition) return;
		const previous = this.storedRun;
		const run: StackRunRecord = {
			stackId: this.definition.id, finishedAt: new Date().toISOString(), detail: this.stackSelection.detail,
			slotSets: { ...previous?.slotSets }, mappingSets: { ...previous?.mappingSets },
		};
		if (mapping) run.mappingSets[key] = fact;
		else run.slotSets[key] = fact;
		this.plugin.settings.stackRuns = [...this.plugin.settings.stackRuns.filter((entry) => entry.stackId !== run.stackId), run];
		await this.plugin.saveSettings();
	}

	private async importFrameworks(): Promise<void> {
		if (!await this.saveDefinition()) return;
		const missing = !this.revisiting && activeMappings(this.stackSelection).find((mapping) => mapping.kind === 'download' &&
			!this.mappingSets.some((item) => item.id === mapping.id) &&
			!this.recognition.mappingFills.some((fill) => fill.mapping.id === mapping.id && this.sourceFiles.has(fill.source.path)));
		if (missing) {
			this.error = `${missing.label} has no recognized source file. Add the publisher mapping export before importing the frameworks.`;
			this.render(); return;
		}
		this.skipped = this.revisiting
			? frameworkSlots(this.stackSelection).filter((slot) => this.choices.get(slot.entry.id) === 'skip'
				&& !this.completed.some((item) => item.label === slot.entry.label)).length
				+ activeMappings(this.stackSelection).filter((mapping) => mapping.kind !== 'from-slot'
					&& this.choices.get(mappingKey(mapping)) === 'skip').length
			: 0;
		this.busy = true; this.error = ''; this.runWarnings = []; this.render();
		const frameworkOrder = frameworkSlots(this.stackSelection);
		for (const [position, slot] of frameworkOrder.entries()) {
			if (this.completed.some((item) => item.label === slot.entry.label)) continue;
			const fill = this.recognition.fills.find((item) => item.slot.ontology === slot.ontology);
			const file = fill && this.sourceFiles.get(fill.source.path);
			const mode = this.revisiting ? this.choices.get(slot.entry.id) : 'new';
			if (mode === 'skip') {
				const fact = this.storedRun?.slotSets[slot.entry.id];
				this.completed.push({ label: slot.entry.label, written: 0, upToDate: 0, crosswalkLinks: 0, crosswalkLinksUpToDate: 0, setId: fact?.importSetId ?? null,
					folder: this.knownSets.get(fact?.importSetId ?? '')?.root ?? '', warnings: [] });
				continue;
			}
			if (!fill || !file) {
				if (this.revisiting) { this.runWarnings.push(`${slot.entry.label} needs its publisher file. Add the file and run again to import this slot.`); continue; }
				this.error = `${slot.entry.label} has no source file. Add its publisher export, then try again.`; break;
			}
			try {
				const fact = this.storedRun?.slotSets[slot.entry.id];
				const set = fact && this.knownSets.get(fact.importSetId);
				const sourceDigest = this.sourceDigests.get(fill.source.path);
				const recipeDigest = stackRecipeHash(slot, this.stackSelection.detail);
				const rootProblem = mode === 'refresh' ? refreshRootProblem(set) : null;
				if (rootProblem) { this.error = rootProblem; break; }
				const legal = slotRunChoices(fact, !!set, sourceDigest, recipeDigest,
					set ? refreshRootProblem(set) ?? refreshRecipeProblem(slot.entry.id, set.recipeIds, recipeDigest, set.recipeHashes) : null);
				if (this.revisiting && !legal.choices.includes(mode as RunChoice)) {
					this.error = `${slot.entry.label} import choice is no longer available. Review the stack again before importing.`; break;
				}
				const target = mode === 'refresh' ? set : undefined;
				const recordingBase = typeof this.plugin.createVaultExecutionRecording === 'function'
					? this.plugin.createVaultExecutionRecording(this.plugin.debug?.currentTraceId?.())
					: undefined;
				const outcome = await runRecognizedImport(this.app, this.plugin, {
					file, entry: slot.entry, table: fill.table, headerRow: fill.headerRow,
					destination: mode === 'refresh' ? target!.root! : this.destinationFor(fill),
					...(target && fact ? { refreshSetId: fact.importSetId, overwriteMode: 'replace' as const } : {}),
					sourceWhere: stackSourceWhere(slot.ontology, this.stackSelection.detail),
					parsedData: this.parsedFrameworks.get(slot.entry.id),
					...(recordingBase ? {
						executionRecording: {
							...recordingBase,
							operation: target && fact ? 'replay' : 'import',
							recipeSource: 'built-in',
						},
					} : {}),
				});
				if (!outcome.ok) {
					this.error = frameworkImportError(slot.entry.label, outcome.errors);
					if (outcome.approvalChanges) this.runWarnings.push(...approvalChangeLines(outcome.approvalChanges));
					break;
				}
				this.completed.push({ label: slot.entry.label, written: outcome.created + outcome.updated, upToDate: outcome.upToDate, crosswalkLinks: outcome.crosswalkEdges ?? 0, crosswalkLinksUpToDate: outcome.crosswalkLinksUpToDate ?? 0, setId: outcome.importSetId, folder: outcome.destination, warnings: outcome.warnings, conflicts: outcome.conflicts,
					coverage: [removedControlsText(outcome.leftControls ?? []) ?? [], outcome.withdrawn ? withdrawnControlsText(outcome.withdrawn, outcome.skippedChanges?.withdrawnKept) : [], outcome.approvalChanges ? approvalChangeLines(outcome.approvalChanges) : []].flat() });
				if (!await checkpointFrameworkOutcome(outcome, sourceDigest, recipeDigest, file.name,
					(fact) => this.recordFact(slot.entry.id, fact, false)))
					this.runWarnings.push(`${slot.entry.label} was imported, but its set could not be confirmed yet. Wait for vault indexing, then run again later to record it.`);
				// The next framework's set qualification reads the vault-wide metadata
				// index. Newly written notes may arrive after one `resolved` event, so
				// wait for this slot's actual output instead of treating lag as absence.
				this.indexing = true;
				this.render();
				let cold: number;
				try { cold = await waitForIndexedDestination(this.app, outcome.destination); }
				finally { this.indexing = false; this.render(); }
				if (cold > 0) {
					this.error = `${slot.entry.label} was imported, but its notes are still indexing. Wait for the vault index to finish, then retry the remaining frameworks.`;
					break;
				}
				// Inline crosswalks written before a later framework has concepts need
				// one identity-based refresh after that framework is indexed.
				if (outcome.importSetId && needsLateCrosswalkRefresh(
					(slot.entry.recipe.target.crosswalks ?? []).map((edge) => edge.to_ontology),
					frameworkOrder.slice(position + 1).filter((later) => this.choices.get(later.entry.id) !== 'skip')
						.map((later) => later.ontology))) {
					this.pendingFrameworkLinks.push({ slot, fill, file, setId: outcome.importSetId, folder: outcome.destination });
				}
				this.plugin.debug.info('stack', 'framework', `Stack framework: ${slot.ontology}`);
			} catch {
				this.error = `${slot.entry.label} could not be imported. Check the source and destination, then try again. Remaining frameworks were not started.`;
				break;
			}
			this.render();
		}
		// Refresh the original framework set, never infer an owner from its path,
		// publisher file, or label. This also leaves all-skip Run again untouched.
		while (!this.error && this.pendingFrameworkLinks.length) {
			const pending = this.pendingFrameworkLinks[0];
			const recordingBase = typeof this.plugin.createVaultExecutionRecording === 'function'
				? this.plugin.createVaultExecutionRecording(this.plugin.debug?.currentTraceId?.())
				: undefined;
			const outcome = await runRecognizedImport(this.app, this.plugin, {
				file: pending.file, entry: pending.slot.entry, table: pending.fill.table, headerRow: pending.fill.headerRow,
				destination: pending.folder, refreshSetId: pending.setId, overwriteMode: 'replace',
				sourceWhere: stackSourceWhere(pending.slot.ontology, this.stackSelection.detail),
				parsedData: this.parsedFrameworks.get(pending.slot.entry.id),
				...(recordingBase ? {
					executionRecording: {
						...recordingBase,
						operation: 'replay',
						recipeSource: 'built-in',
					},
				} : {}),
			});
			if (!outcome.ok) {
				this.error = frameworkImportError(`${pending.slot.entry.label} crosswalk links`, outcome.errors);
				break;
			}
			// This refresh rewrites the same notes, so its refusals replace the first import's.
			const item = this.completed.find((entry) => entry.label === pending.slot.entry.label);
			if (item) item.conflicts = outcome.conflicts;
			this.pendingFrameworkLinks.shift();
		}
		if (!this.error) {
			try {
				const available = activeMappings(this.stackSelection).filter((mapping) => {
					if (mapping.kind === 'from-slot') return true;
					if (this.revisiting && this.choices.get(mappingKey(mapping)) === 'skip') return false;
					const found = mapping.kind === 'built-in' || this.recognition.mappingFills.some((fill) =>
						fill.mapping.id === mapping.id && this.sourceFiles.has(fill.source.path));
					if (!found && this.revisiting) this.runWarnings.push(`${mapping.label} needs its mapping file. Add the file and run again to import this slot.`);
					return found;
				});
				const mappingChoices = new Map<string, { mode: RunChoice; setId?: string; folder?: string; form?: MappingForm }>();
				for (const mapping of available.filter((item) => item.kind !== 'from-slot')) {
					const key = mappingKey(mapping);
					const mode = this.revisiting ? this.choices.get(key) ?? 'new' : 'new';
					const fact = this.storedRun?.mappingSets[key];
					const set = fact && this.knownSets.get(fact.importSetId);
					const fill = this.recognition.mappingFills.find((item) => item.mapping.id === mapping.id);
					const digest = mapping.kind === 'built-in' ? computeSourceByteDigest(new TextEncoder().encode(builtInMappingTsv()))
						: fill && this.sourceDigests.get(fill.source.path);
					const hash = effectiveSssomDigest(mapping.from, mapping.to, set?.recipeHashes);
					const rootProblem = mode === 'refresh' ? refreshRootProblem(set) : null;
					if (rootProblem) throw new Error(rootProblem);
					const legal = mappingSlotRunChoices(mapping.from, mapping.to, fact, !!set, digest, hash,
						set ? refreshRootProblem(set) ?? refreshRecipeProblem(`sssom-${mapping.from}-to-${mapping.to}`, set.recipeIds, hash, set.recipeHashes) : null);
					if (this.revisiting && !legal.choices.includes(mode)) throw new Error(`${mapping.label} import choice is no longer available. Review the stack again before importing.`);
					mappingChoices.set(mapping.id, { mode, form: mode === 'refresh' && set ? set.mapping_form ?? 'notes' : this.mappingFormFor(mapping),
						...(mode === 'refresh' && set && fact ? { setId: fact.importSetId, folder: set.root ?? undefined } : {}) });
				}
				this.mappingSets = await importMappingSlots(available, this.recognition.mappingFills,
					this.sourceFiles, { ...stackMappingDependencies(this.app, this.plugin),
						onCompleted: async (record) => {
						this.mappingSets.push(record);
						if (record.sourceDigest && record.recipeDigest && record.sourceName)
							await this.recordFact(mappingKey({ from: available.find((item) => item.id === record.id)!.from,
								to: available.find((item) => item.id === record.id)!.to, id: record.id }),
								{ importSetId: record.setId, sourceDigest: record.sourceDigest,
									recipeDigest: record.recipeDigest, sourceName: record.sourceName }, true);
						} }, this.mappingSets, mappingChoices);
			} catch (err) {
				this.error = err instanceof Error ? err.message : 'A mapping import stopped. Check the mapping file and vault permissions, then try again.';
			}
		}
		this.busy = false;
		if (!this.error) {
			const ids = new Set([...this.completed.map((item) => item.setId), ...this.mappingSets.map((item) => item.setId)]);
			try {
				// Scoped discovery reads freshly written notes when metadata indexing lags.
				const roots = new Set([...this.completed.map((item) => item.folder), ...this.mappingSets.map((item) => item.folder)]);
				const discovered = (await Promise.all([...roots].map((folder) => discoverImportSets(this.app, folder))))
					.flat().filter((set) => ids.has(set.id));
				const byId = new Map(discovered.map((set) => [set.id, recordCountOf(set)]));
				this.discoveredSets = byId.size === ids.size ? byId.size : null;
				this.discoveredCounts = byId;
			} catch { this.discoveredSets = null; }
			this.screen = 'complete';
		}
		this.render();
	}

	private renderComplete(root: HTMLElement): void {
		root.createEl('h2', { text: 'Framework stack imported' });
		root.createEl('p', { text: `${plural(this.completed.length, 'framework set')} and ${plural(this.mappingSets.length, 'mapping set')}. ${plural(this.completed.reduce((sum, item) => sum + item.written, 0), 'framework note')} created or updated; ${plural(this.completed.reduce((sum, item) => sum + item.upToDate, 0), 'framework note')} already up to date. ${mappingCompletionText(this.mappingSets)}${plural(this.completed.reduce((sum, item) => sum + item.crosswalkLinks, 0), 'framework crosswalk link')} created or updated; ${plural(this.completed.reduce((sum, item) => sum + item.crosswalkLinksUpToDate, 0), 'framework crosswalk link')} already up to date. ${plural(this.skipped, 'slot')} skipped. ${this.discoveredSets === null ? 'Vault index is still loading; set counts cannot be confirmed yet.' : `${plural(this.discoveredSets, 'set')} confirmed in the vault.`}` });
		if (this.stackSelection.detail === 'top-levels' && this.completed.some((item) =>
			item.label === frameworkChoices().find((choice) => choice.ontology === 'nist-800-53')?.label ||
			item.label === frameworkChoices().find((choice) => choice.ontology === 'cri-profile')?.label)) {
			root.createEl('p', { text: 'Links to left-out enhancements or diagnostic statements stay unlinked on purpose. Import a new set with everything as notes to create those targets.' });
		}
		const scroll = root.createDiv({ cls: 'crosswalker-stack-scroll' });
		new Setting(scroll)
			.setName('Portable build file')
			.setDesc('Open or save a portable v0 .stack.json build file with all steps and conditions preserved.')
			.addButton((button) => button.setButtonText('Open build file').onClick(() => this.openBuildFileDialog()))
			.addButton((button) => button.setButtonText('Save build file').onClick(() => this.saveBuildFileDialog()));
		if (this.error) scroll.createDiv({ cls: 'crosswalker-stack-warning', text: this.error });
		scroll.createEl('h3', { text: 'Frameworks' });
		for (const item of this.completed) {
			const row = scroll.createDiv({ cls: 'crosswalker-stack-result' });
			row.createDiv({ cls: 'crosswalker-stack-choice-title', text: item.label });
			const count = item.setId ? this.discoveredCounts.get(item.setId) : undefined;
			row.createDiv({ cls: 'crosswalker-stack-muted', text: `${count === undefined ? 'Count pending' : plural(count, 'note')} (set ${item.setId})` });
			for (const message of item.warnings.slice(0, 5)) row.createDiv({ cls: 'crosswalker-stack-warning', text: `${message}. Check the source row and recipe layout before refreshing.` });
			for (const message of item.coverage ?? []) row.createDiv({ cls: 'crosswalker-stack-warning', text: message });
			for (const message of capConflictLines(item.conflicts ?? [])) row.createDiv({ cls: 'crosswalker-stack-warning', text: message });
			if (item.warnings.length > 5) row.createDiv({ cls: 'crosswalker-stack-warning', text: `${item.warnings.length - 5} more warnings. Check the source rows and recipe layout before refreshing.` });
		}
		scroll.createEl('h3', { text: 'Mappings' });
		for (const item of this.mappingSets) {
			const row = scroll.createDiv({ cls: 'crosswalker-stack-result' });
			row.createDiv({ cls: 'crosswalker-stack-choice-title', text: item.label });
			if (item.form === 'table') {
				const rows = this.discoveredCounts.get(item.setId) ?? item.rowCount ?? 0;
				row.dataset.mappingForm = 'table';
				row.createDiv({ cls: 'crosswalker-stack-muted', text: `1 mapping table, ${plural(rows, 'row')} (set ${item.setId})` });
				if (item.reviewCarried !== undefined || item.rowsDropped !== undefined) {
					const kept = item.reviewsKept ? `, ${plural(item.reviewsKept, 'mapping')} you worked on kept` : '';
					row.createDiv({ cls: 'crosswalker-stack-muted', text: `${plural(item.reviewCarried ?? 0, 'review')} carried, ${plural(item.rowsDropped ?? 0, 'row')} dropped${kept}` });
				}
			} else {
				const count = this.discoveredCounts.get(item.setId) ?? item.noteCount;
				row.createDiv({ cls: 'crosswalker-stack-muted', text: `${plural(count, 'mapping note')} (set ${item.setId})` });
			}
			if (item.duplicateRowsSkipped) row.createDiv({ cls: 'crosswalker-stack-muted', text: `${plural(item.duplicateRowsSkipped, 'duplicate row')} skipped` });
			for (const skip of item.sheetSkips ?? []) row.createDiv({ cls: 'crosswalker-stack-warning', text: `Sheet ${skip.sheet} skipped: ${skip.reason}. Choose a workbook with matching Focal/Reference columns to include it.` });
			for (const message of item.unresolved) row.createDiv({ cls: `crosswalker-stack-${message === MAPPING_SET_UPGRADED ? 'muted' : 'warning'}`, text: message });
		}
		for (const warning of this.runWarnings) scroll.createDiv({ cls: 'crosswalker-stack-warning', text: warning });
		if (this.error) scroll.createDiv({ cls: 'crosswalker-stack-warning', text: this.error });
		new Setting(root.createDiv({ cls: 'crosswalker-stack-footer' }))
			.addButton((button) => button.setButtonText('Reconnect mappings').setDisabled(this.busy || !this.mappingSets.length)
				.onClick(async () => {
					this.busy = true; this.error = ''; this.render();
					try {
						this.mappingSets = await reconnectMappings(this.mappingSets, stackMappingDependencies(this.app, this.plugin));
						const sets = await discoverImportSets(this.app);
						this.discoveredCounts = new Map(sets.map((set) => [set.id, recordCountOf(set)]));
					} catch (err) {
						this.error = err instanceof Error ? err.message : 'Mappings could not reconnect. Check the source files and vault permissions, then try again.';
					}
					this.busy = false; this.render();
				}))
			.addButton((button) => button.setButtonText('Done').onClick(() => this.close()));
	}
}
