import { App, Modal, Notice, Setting, stringifyYaml, TFile } from 'obsidian';
import { ExportFolderPickerModal } from '../../export/folder-picker-modal';
import { VaultImportFilePicker } from '../../ui/vault-file-picker';
import { buildStackDownload, needsCli, resolveStackInputs, type InputChoices, type StackInputFile } from './stack-browser-build';
import { downloadBlob } from './stack-build-file-modals';
import { StackFileError, type StackBuildPlan } from './stack-file-contract';
import { STEP_KIND_LABELS, summarizeStackStep } from './stack-file-session';

/** This dialog owns the choices and File handles; closing it discards them. */
export class StackDownloadModal extends Modal {
	private readonly choices: InputChoices = { folders: {}, files: new Map() };
	private readonly abort = new AbortController();
	private busy = false;
	private error = '';

	constructor(app: App, private readonly plan: StackBuildPlan) { super(app); }

	onOpen(): void { this.render(); }
	onClose(): void {
		this.abort.abort();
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
			new Setting(root).addButton((b) => b.setButtonText('Cancel').onClick(() => this.close()));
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
		new Setting(root).addButton((b) => b.setButtonText('Cancel').onClick(() => this.close()))
			.addButton((b) => b.setButtonText('Build and download').setCta().setDisabled(blocked || rows.some((r) => r.problem)).onClick(() => this.build()));
	}

	private async build(): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		this.render();
		try {
			const blob = await buildStackDownload(this.plan, this.choices, this.lookup, this.abort.signal, stringifyYaml);
			if (this.abort.signal.aborted) return;
			downloadBlob(this.contentEl, blob, `${this.plan.stack.id}-vault.zip`);
			new Notice('Vault download started. Extract it into a new folder.');
			this.close();
		} catch (error) {
			if (this.abort.signal.aborted) return;
			this.busy = false;
			this.error = error instanceof StackFileError ? error.message : 'Could not prepare the download. Check the selected files and download permissions, then try again.';
			this.render();
		}
	}
}
