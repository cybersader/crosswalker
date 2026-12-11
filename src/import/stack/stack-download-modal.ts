import { App, Modal, Notice, Setting, TFile } from 'obsidian';
import { createCallbackReceiptStore } from '../../audit/execution';
import type { ExecutionId, ExecutionStatus } from '../../audit/contracts';
import { ExportFolderPickerModal } from '../../export/folder-picker-modal';
import { VaultImportFilePicker } from '../../ui/vault-file-picker';
import { buildStackDownload, needsCli, resolveStackInputs, type InputChoices, type StackInputFile } from './stack-browser-build';
import { downloadBlob } from './stack-build-file-modals';
import { StackFileError, type StackBuildPlan } from './stack-file-contract';
import { STEP_KIND_LABELS, summarizeStackStep } from './stack-file-session';

/** This dialog owns the choices and File handles; closing it discards them. */
export class StackDownloadModal extends Modal {
	private readonly choices: InputChoices = { folders: {}, files: new Map() };
	private abort: AbortController | null = null;
	private busy = false;
	private error = '';
	private lastReceipt: { executionId: ExecutionId; status: ExecutionStatus; canonicalJson: string } | null = null;
	private lastCompletedZipName = '';
	private isOpen = false;

	constructor(app: App, private readonly plan: StackBuildPlan) { super(app); }

	onOpen(): void {
		this.isOpen = true;
		this.render();
	}
	onClose(): void {
		this.isOpen = false;
		this.abort?.abort();
		this.abort = null;
		this.choices.files.clear();
		this.contentEl.empty();
	}

	private vaultInput(file: TFile): StackInputFile {
		const path = file.path;
		const available = () => file.path === path && this.app.vault.getAbstractFileByPath(path) === file;
		return { path, available, text: () => {
			if (!available()) throw new StackFileError(`The file at ${path} has changed. Choose the input again.`);
			return this.app.vault.read(file);
		} };
	}
	private lookup = (path: string) => {
		const file = this.app.vault.getAbstractFileByPath(path);
		return file instanceof TFile ? this.vaultInput(file) : undefined;
	};

	private render(): void {
		const root = this.contentEl;
		root.empty();
		this.titleEl.setText('Preview stack build');
		root.createEl('p', { text: `Build ${this.plan.stack.label} as a zip download. Nothing is copied into this vault. Extract the download into a new folder, not an existing vault.` });
		if (this.busy) {
			root.createEl('p', { text: 'Preparing your download…' });
			new Setting(root).addButton((b) => b.setButtonText('Cancel').onClick(() => {
				// Abort the build without closing the modal so the isolated
				// cancellation receipt remains downloadable (zero active-vault writes).
				this.abort?.abort();
			}));
			return;
		}
		const rows = resolveStackInputs(this.plan, this.choices, this.lookup);
		if (rows.length) {
			new Setting(root).setName('Input folders').setHeading();
			root.createEl('p', { text: 'Choose folders to match full paths, or choose a file for an individual input. A file chosen for one row replaces its folder match.' });
			for (const key of ['sources', 'repo'] as const) {
				if (!rows.some((r) => r.input.root === key)) continue;
				const selected = this.choices.folders[key];
				new Setting(root).setName(key === 'sources' ? 'Folder containing Frameworks' : 'Repository folder')
					.setDesc(selected === undefined ? 'No folder selected' : selected || '/ (vault root)')
					.addButton((b) => b.setButtonText('Choose folder').onClick(() => {
						new ExportFolderPickerModal(this.app, (folder) => {
							this.choices.folders[key] = folder.isRoot() ? '' : folder.path;
							this.render();
						}, 'Choose a root folder for stack inputs').open();
					}));
			}
			new Setting(root).setName('Input checklist').setHeading();
			for (const { input, file, problem } of rows) {
				const row = root.createDiv({ cls: 'crosswalker-stack-result', attr: { 'data-stack-input': input.path } });
				row.createDiv({ cls: 'crosswalker-stack-choice-title', text: input.path });
				row.createDiv({ text: `${input.required ? 'Required' : 'Optional'}: ${problem ?? file?.path ?? 'Not supplied'}` });
				const bind = (files: StackInputFile[]) => {
					this.choices.files.set(input.path, files);
					this.error = '';
					this.render();
				};
				const fromDevice = (files: FileList | null) => {
					if (files?.length) bind(Array.from(files, (f) => ({ path: f.webkitRelativePath || f.name, text: () => f.text(), available: () => true })));
				};
				row.addEventListener('dragover', (e) => e.preventDefault());
				row.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); fromDevice(e.dataTransfer?.files ?? null); });
				const picker = row.createEl('input', { type: 'file' });
				picker.hidden = true;
				picker.addEventListener('change', () => fromDevice(picker.files));
				const actions = new Setting(row).setDesc('Drop one file here or choose its location.')
					.addButton((b) => b.setButtonText('Choose file').onClick(() => picker.click()))
					.addButton((b) => b.setButtonText('Browse vault').onClick(() => {
						new VaultImportFilePicker(this.app, (f) => bind([this.vaultInput(f)]), 'stack-input').open();
					}));
				if (this.choices.files.has(input.path)) actions.addButton((b) => b.setButtonText('Reset choice').onClick(() => {
					this.choices.files.delete(input.path);
					this.render();
				}));
			}
		}
		new Setting(root).setName('Build order').setHeading();
		const list = root.createEl('ol');
		for (const s of this.plan.steps) {
			list.createEl('li', { text: `${STEP_KIND_LABELS[s.kind]}: ${summarizeStackStep(s.step, s.index).title}${needsCli(s) ? ' (command line only)' : ''}` });
		}
		const blocked = this.plan.steps.some(needsCli);
		if (blocked) root.createEl('p', { cls: 'crosswalker-stack-warning', text: 'This build needs the command line. Use cw stack build for the whole file; no steps will be skipped.' });
		if (this.error) root.createEl('p', { cls: 'crosswalker-stack-warning', text: this.error });
		if (this.lastCompletedZipName && !this.error) {
			root.createEl('p', { text: `Downloaded ${this.lastCompletedZipName}. Nothing was written to your active vault.` });
		}
		if (this.lastReceipt) {
			const receipt = this.lastReceipt;
			new Setting(root)
				.setName('Isolated execution receipt')
				.setDesc(`Recorded ${receipt.executionId} (${receipt.status}) in memory without writing to the active vault.`)
				.addButton((b) =>
					b.setButtonText(
						receipt.status === 'succeeded'
							? 'Download receipt JSON'
							: receipt.status === 'cancelled'
								? 'Download cancellation receipt JSON'
								: 'Download failure receipt JSON',
					).onClick(() => {
						const blob = new Blob([`${receipt.canonicalJson}\n`], { type: 'application/json' });
						downloadBlob(this.contentEl, blob, `${receipt.executionId}.json`);
						new Notice(`Downloaded ${receipt.executionId}.json.`);
					}),
				);
		}
		new Setting(root).addButton((b) => b.setButtonText(this.lastCompletedZipName ? 'Close' : 'Cancel').onClick(() => this.close()))
			.addButton((b) => b.setButtonText('Build and download').setCta().setDisabled(blocked || rows.some((r) => r.problem)).onClick(() => { void this.build(); }));
	}

	private async build(): Promise<void> {
		if (this.busy) return;
		const controller = new AbortController();
		this.abort = controller;
		this.busy = true;
		this.error = '';
		this.lastReceipt = null;
		this.lastCompletedZipName = '';
		this.render();
		let capturedReceipt: { executionId: ExecutionId; canonicalJson: string } | null = null;
		const receiptStore = createCallbackReceiptStore('browser-download', (executionId, canonicalJson) => {
			capturedReceipt = { executionId, canonicalJson };
			return `${executionId}.json`;
		});
		let finalizedStatus: ExecutionStatus = 'failed';
		try {
			const blob = await buildStackDownload(
				this.plan,
				this.choices,
				this.lookup,
				controller.signal,
				undefined,
				{
					store: receiptStore,
					receiptDestination: 'separate-file',
					onFinalized: (finalized) => {
						finalizedStatus = finalized.record.status;
					},
				},
			);
			if (this.abort === controller) this.abort = null;
			this.busy = false;
			if (capturedReceipt) {
				const rec: { executionId: ExecutionId; canonicalJson: string } = capturedReceipt;
				this.lastReceipt = { ...rec, status: finalizedStatus };
			}
			if (controller.signal.aborted) {
				this.error = 'Build cancelled before download. Nothing was written to your active vault.';
				if (this.isOpen) this.render();
				return;
			}
			const zipName = `${this.plan.stack.id}-vault.zip`;
			downloadBlob(this.contentEl, blob, zipName);
			this.lastCompletedZipName = zipName;
			new Notice('Vault download started. Extract it into a new folder.');
			if (this.isOpen) this.render();
		} catch (error) {
			if (this.abort === controller) this.abort = null;
			this.busy = false;
			if (capturedReceipt) {
				const rec: { executionId: ExecutionId; canonicalJson: string } = capturedReceipt;
				this.lastReceipt = { ...rec, status: controller.signal.aborted ? 'cancelled' : finalizedStatus };
			}
			this.error = controller.signal.aborted
				? 'Build cancelled before download. Nothing was written to your active vault.'
				: error instanceof StackFileError
					? error.message
					: 'Could not prepare the download. Check the selected files and download permissions, then try again.';
			if (this.isOpen) this.render();
		}
	}
}
