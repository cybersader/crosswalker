/**
 * Run History Modal — browse, filter, inspect, and export terminal Execution
 * Records stored under `_crosswalker/executions/<execution-id>.json`.
 *
 * Strictly browser-safe (Obsidian API + pure `src/audit/*` modules only).
 * Gate 3 D8 truthfulness: unsigned records represent run history and version
 * history, never cryptographically authenticated audit evidence.
 */

import { App, Modal, Notice, Setting } from 'obsidian';
import {
	EXECUTION_OPERATIONS,
	EXECUTION_STATUSES,
	serializeExecutionRecord,
	type ExecutionId,
	type ExecutionOperation,
	type ExecutionRecord,
	type ExecutionRecordSummary,
	type ExecutionStatus,
} from '../contracts';
import {
	createObsidianVaultExecutionAdapter,
	VaultExecutionStore,
} from '../execution';
import { formatExecutionGitCommitMessage } from '../attestation';
import { copyTextWithFallback } from '../../utils/clipboard';
import { downloadBlob } from '../../import/stack/stack-build-file-modals';

export interface RunHistoryModalOptions {
	/** Opt-in Gate 3 D8 setting governing Git commit summary actions. Defaults to `false`. */
	enableGitAuditSummary?: boolean;
}

export class RunHistoryModal extends Modal {
	private readonly store: VaultExecutionStore;
	private readonly enableGitAuditSummary: boolean;
	private summaries: readonly ExecutionRecordSummary[] = [];
	private selectedId: ExecutionId | null = null;
	private selectedRecord: ExecutionRecord | null = null;
	private operationFilter: ExecutionOperation | 'all' = 'all';
	private statusFilter: ExecutionStatus | 'all' = 'all';
	private loading = false;
	private loadError = '';

	constructor(app: App, store?: VaultExecutionStore, options: RunHistoryModalOptions = {}) {
		super(app);
		this.store = store ?? new VaultExecutionStore(createObsidianVaultExecutionAdapter(app.vault));
		this.enableGitAuditSummary = options.enableGitAuditSummary === true;
	}

	onOpen(): void {
		this.modalEl.addClass('crosswalker-audit-modal');
		this.titleEl.setText('Run history');
		void this.refresh();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private async refresh(): Promise<void> {
		this.loading = true;
		this.loadError = '';
		this.render();
		try {
			this.summaries = await this.store.list({
				...(this.operationFilter !== 'all' ? { operation: this.operationFilter } : {}),
				...(this.statusFilter !== 'all' ? { status: this.statusFilter } : {}),
			});
			if (this.selectedId && !this.summaries.some((s) => s.execution_id === this.selectedId)) {
				this.selectedId = null;
				this.selectedRecord = null;
			}
			if (!this.selectedId && this.summaries.length > 0) {
				await this.selectExecution(this.summaries[0].execution_id, false);
			}
		} catch (error) {
			this.loadError = error instanceof Error ? error.message : String(error);
		} finally {
			this.loading = false;
			this.render();
		}
	}

	private async selectExecution(id: ExecutionId, rerender = true): Promise<void> {
		this.selectedId = id;
		this.selectedRecord = null;
		this.loadError = '';
		try {
			this.selectedRecord = await this.store.get(id);
		} catch (error) {
			this.loadError = error instanceof Error ? error.message : String(error);
		}
		if (rerender) this.render();
	}

	private render(): void {
		const root = this.contentEl;
		root.empty();

		root.createEl('p', {
			cls: 'crosswalker-audit-subtitle',
			text: 'Inspect recorded imports, replays, exports, and stack builds stored under _crosswalker/executions/. Unsigned receipts provide run history and version history, not cryptographic authentication.',
		});

		const filterBar = root.createDiv({ cls: 'crosswalker-audit-filters' });

		new Setting(filterBar)
			.setName('Operation')
			.addDropdown((dropdown) => {
				dropdown.addOption('all', 'All operations');
				for (const op of EXECUTION_OPERATIONS) {
					dropdown.addOption(op, op);
				}
				dropdown.setValue(this.operationFilter);
				dropdown.onChange((value) => {
					this.operationFilter = value as ExecutionOperation | 'all';
					void this.refresh();
				});
			});

		new Setting(filterBar)
			.setName('Status')
			.addDropdown((dropdown) => {
				dropdown.addOption('all', 'All statuses');
				for (const status of EXECUTION_STATUSES) {
					dropdown.addOption(status, status);
				}
				dropdown.setValue(this.statusFilter);
				dropdown.onChange((value) => {
					this.statusFilter = value as ExecutionStatus | 'all';
					void this.refresh();
				});
			});

		if (this.loading) {
			root.createEl('p', { text: 'Loading run history...' });
			return;
		}

		if (this.loadError) {
			root.createDiv({ cls: 'crosswalker-audit-error', text: this.loadError });
		}

		if (this.summaries.length === 0) {
			root.createEl('p', {
				cls: 'crosswalker-audit-empty',
				text: 'No execution records match the current filter.',
			});
			return;
		}

		const layout = root.createDiv({ cls: 'crosswalker-audit-split' });
		const listEl = layout.createDiv({ cls: 'crosswalker-audit-list' });
		const detailEl = layout.createDiv({ cls: 'crosswalker-audit-detail' });

		for (const item of this.summaries) {
			const row = listEl.createEl('button', {
				cls: 'crosswalker-audit-row' + (item.execution_id === this.selectedId ? ' is-selected' : ''),
			});
			const head = row.createDiv({ cls: 'crosswalker-audit-row-head' });
			head.createSpan({ cls: 'crosswalker-audit-op', text: item.operation });
			head.createSpan({ cls: `crosswalker-audit-badge status-${item.status}`, text: item.status });
			row.createDiv({ cls: 'crosswalker-audit-id mono', text: item.execution_id });
			row.createDiv({ cls: 'crosswalker-audit-time', text: item.finished_at });
			row.addEventListener('click', () => {
				void this.selectExecution(item.execution_id);
			});
		}

		if (!this.selectedRecord) {
			detailEl.createEl('p', { text: 'Select a run from the list to inspect its details.' });
			return;
		}

		this.renderDetail(detailEl, this.selectedRecord);
	}

	private renderDetail(container: HTMLElement, record: ExecutionRecord): void {
		new Setting(container).setName('Execution summary').setHeading();

		const meta = container.createDiv({ cls: 'crosswalker-audit-kv-grid' });
		this.addKv(meta, 'Execution ID', record.execution_id, true);
		if (record.parent_execution_id) {
			this.addKv(meta, 'Parent execution ID', record.parent_execution_id, true);
		}
		this.addKv(meta, 'Operation', record.operation);
		this.addKv(meta, 'Status', record.status);
		this.addKv(meta, 'Started', record.started_at, true);
		this.addKv(meta, 'Finished', record.finished_at, true);
		if (record.destination) this.addKv(meta, 'Destination', record.destination, true);
		if (record.import_set_id) this.addKv(meta, 'Import set ID', record.import_set_id, true);
		if (record.producer) {
			this.addKv(
				meta,
				'Producer',
				`${record.producer.kind} / ${record.producer.name}${record.producer.version ? ` ${record.producer.version}` : ''}`,
			);
		}
		this.addKv(
			meta,
			'Write policy',
			`target=${record.write_policy.target_kind}, overwrite=${record.write_policy.overwrite_mode}`,
		);
		if (record.trace_id) this.addKv(meta, 'Trace ID', record.trace_id, true);

		if (record.recipe) {
			new Setting(container).setName('Recipe').setHeading();
			const recipeGrid = container.createDiv({ cls: 'crosswalker-audit-kv-grid' });
			this.addKv(recipeGrid, 'Recipe ID', record.recipe.id, true);
			this.addKv(recipeGrid, 'Recipe document digest', record.recipe.recipe_document_digest, true);
			if (record.recipe.source) this.addKv(recipeGrid, 'Recipe source', record.recipe.source);
		}

		new Setting(container).setName(`Inputs (${record.inputs.length})`).setHeading();
		if (record.inputs.length === 0) {
			container.createEl('p', { text: 'No inputs recorded.' });
		} else {
			const ul = container.createEl('ul', { cls: 'crosswalker-audit-items' });
			for (const inp of record.inputs) {
				const size = inp.byte_length !== undefined ? `, ${inp.byte_length} bytes` : '';
				const pathPart = inp.path ? ` (${inp.path})` : '';
				ul.createEl('li', {
					text: `[${inp.role}] ${inp.label}${pathPart}: ${inp.sha256}${size}`,
				});
			}
		}

		new Setting(container).setName('Outputs').setHeading();
		if (record.outputs.state === 'not_reached') {
			container.createEl('p', {
				text: `Outputs not reached${record.outputs.reason ? `: ${record.outputs.reason}` : '.'}`,
			});
		} else {
			let created = 0;
			let updated = 0;
			let kept = 0;
			let deleted = 0;
			for (const item of record.outputs.items) {
				if (item.action === 'created') created++;
				else if (item.action === 'updated') updated++;
				else if (item.action === 'kept') kept++;
				else if (item.action === 'deleted') deleted++;
			}
			container.createEl('p', {
				text: `Recorded ${record.outputs.items.length} outputs: ${created} created, ${updated} updated, ${kept} kept, ${deleted} deleted.`,
			});
			const ul = container.createEl('ul', { cls: 'crosswalker-audit-items' });
			for (const item of record.outputs.items.slice(0, 50)) {
				const digest = item.action === 'deleted' ? '(deleted)' : item.sha256;
				ul.createEl('li', { text: `[${item.action}] ${item.path}: ${digest}` });
			}
			if (record.outputs.items.length > 50) {
				container.createEl('p', {
					cls: 'crosswalker-audit-subtitle',
					text: `Showing 50 of ${record.outputs.items.length} outputs. Export JSON for the full list.`,
				});
			}
		}

		new Setting(container).setName('Validation and diagnostics').setHeading();
		container.createEl('p', {
			text: `Validation: ${record.validation.status} (checked ${record.validation.checked_count}, passed ${record.validation.passed_count}, failed ${record.validation.failed_count}).`,
		});

		if (record.warnings.length > 0) {
			const warnList = container.createEl('ul', { cls: 'crosswalker-audit-warnings' });
			for (const warn of record.warnings) {
				warnList.createEl('li', { text: `Warning [${warn.code}]: ${warn.message}` });
			}
		}
		if (record.errors.length > 0) {
			const errList = container.createEl('ul', { cls: 'crosswalker-audit-errors' });
			for (const err of record.errors) {
				errList.createEl('li', { text: `Error [${err.code}]: ${err.message}` });
			}
		}

		new Setting(container).setName('Actions').setHeading();
		const actions = new Setting(container)
			.setName('Export or copy record')
			.setDesc(
				this.enableGitAuditSummary
					? 'Copy canonical JSON, download the receipt file, or copy a deterministic Git commit summary.'
					: 'Copy canonical JSON or download the receipt file. Enable Git commit summaries under Settings > Advanced > Audit and attestation to copy commit summaries.',
			);
		actions.settingEl.addClass('crosswalker-audit-export-setting');

		actions.addButton((btn) =>
			btn.setButtonText('Copy JSON').onClick(() => {
				void (async () => {
					const json = serializeExecutionRecord(record);
					const outcome = await copyTextWithFallback(this.app, json, `Execution record ${record.execution_id}`);
					if (outcome === 'copied') {
						new Notice(`Copied canonical JSON for ${record.execution_id}.`);
					}
				})();
			}),
		);

		actions.addButton((btn) =>
			btn.setButtonText('Download JSON').onClick(() => {
				const json = `${serializeExecutionRecord(record)}\n`;
				const blob = new Blob([json], { type: 'application/json' });
				downloadBlob(this.contentEl, blob, `${record.execution_id}.json`);
				new Notice(`Downloaded ${record.execution_id}.json.`);
			}),
		);

		if (this.enableGitAuditSummary) {
			actions.addButton((btn) =>
				btn
					.setButtonText(record.status === 'succeeded' ? 'Copy Git commit summary' : 'Copy non-succeeded Git summary')
					.onClick(() => {
						void (async () => {
							try {
								const msg = formatExecutionGitCommitMessage(record, {
									allowNonSucceeded: record.status !== 'succeeded',
								});
								const outcome = await copyTextWithFallback(
									this.app,
									msg,
									`Git commit summary for ${record.execution_id}`,
								);
								if (outcome === 'copied') {
									new Notice(`Copied Git commit summary for ${record.execution_id}.`);
								}
							} catch (error) {
								new Notice(error instanceof Error ? error.message : String(error), 8000);
							}
						})();
					}),
			);
		}
	}

	private addKv(parent: HTMLElement, label: string, value: string, mono = false): void {
		const row = parent.createDiv({ cls: 'crosswalker-audit-kv-row' });
		row.createSpan({ cls: 'crosswalker-audit-kv-label', text: label });
		row.createSpan({ cls: 'crosswalker-audit-kv-val' + (mono ? ' mono' : ''), text: value });
	}
}
