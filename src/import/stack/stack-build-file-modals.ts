/**
 * Browser/OpenClast-safe Obsidian UI helpers for opening and saving portable
 * v0 `.stack.json` build files (vault files + browser file picker/download).
 *
 * Intentionally free of Node `fs`/`path` imports.
 */
import { App, FuzzySuggestModal, Modal, Notice, Setting, TFile } from 'obsidian';
import { copyTextWithFallback } from '../../utils/clipboard';
import { plural } from '../../utils/plural';
import { StackFileError, type StackFile } from './stack-file-contract';
import {
	isStackBuildFileName,
	normalizeVaultStackFilePath,
	openStackBuildFile,
	type PreparedStackBuildFileSave,
	type StackBuildFileSession,
} from './stack-file-session';

/** List all `.stack.json` files currently present in the vault, sorted by path. */
export function listVaultStackFiles(app: App): TFile[] {
	return app.vault
		.getFiles()
		.filter((file) => isStackBuildFileName(file.path))
		.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Write a validated `.stack.json` payload to a vault-relative path, creating
 * missing parent folders as needed. Uses Obsidian's vault API only (no Node fs/path).
 */
export async function writeBuildFileToVault(app: App, rawVaultPath: string, json: string): Promise<string> {
	const targetPath = normalizeVaultStackFilePath(rawVaultPath);
	const segments = targetPath.split('/');
	for (let i = 1; i < segments.length; i++) {
		const folderPath = segments.slice(0, i).join('/');
		const existingParent = app.vault.getAbstractFileByPath(folderPath);
		if (!existingParent) {
			await app.vault.createFolder(folderPath);
		} else if (existingParent instanceof TFile) {
			throw new StackFileError(`Cannot create folder "${folderPath}" because a file already exists at that path. Choose another vault path.`);
		}
	}

	const existing = app.vault.getAbstractFileByPath(targetPath);
	if (existing instanceof TFile) {
		await app.vault.modify(existing, json);
		return targetPath;
	}
	if (existing) {
		throw new StackFileError(`A folder already exists at "${targetPath}". Choose a file path ending in .stack.json.`);
	}
	await app.vault.create(targetPath, json);
	return targetPath;
}

/** Trigger a browser download for a `.stack.json` build file without touching Node fs. */
export function downloadBuildFile(container: HTMLElement, json: string, fileName: string): void {
	downloadBlob(container, new Blob([json], { type: 'application/json' }), fileName);
}

export function downloadBlob(container: HTMLElement, blob: Blob, fileName: string): void {
	const url = URL.createObjectURL(blob);
	const link = container.createEl('a', { attr: { href: url, download: fileName } });
	link.click();
	link.remove();
	window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Fuzzy picker over `.stack.json` build files in the vault. */
export class VaultStackFilePicker extends FuzzySuggestModal<TFile> {
	constructor(app: App, private readonly onChoose: (file: TFile) => void) {
		super(app);
		this.setPlaceholder('Search .stack.json build files in this vault');
	}

	getItems(): TFile[] {
		return listVaultStackFiles(this.app);
	}

	getItemText(file: TFile): string {
		return file.path;
	}

	onChooseItem(file: TFile): void {
		this.onChoose(file);
	}
}

/** Modal to open a portable v0 `.stack.json` build file from the vault or device file picker. */
export class OpenBuildFileModal extends Modal {
	private error = '';

	constructor(
		app: App,
		private readonly onLoaded: (session: StackBuildFileSession) => void,
	) {
		super(app);
		this.modalEl.addClass('crosswalker-build-file-modal');
	}

	onOpen(): void {
		this.render();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private render(): void {
		const root = this.contentEl;
		root.empty();
		this.titleEl.setText('Open build file');
		root.createEl('p', {
			cls: 'crosswalker-stack-muted',
			text: 'Open a portable v0 .stack.json build file from this vault or your device. Legacy stack preset JSON files stay in Import a stack.',
		});

		const vaultFiles = listVaultStackFiles(this.app);
		new Setting(root).setName('From this vault').setHeading();
		new Setting(root)
			.setName('Vault build files')
			.setDesc(vaultFiles.length
				? `${plural(vaultFiles.length, '.stack.json file')} available in this vault.`
				: 'No .stack.json files were found in this vault yet.')
			.addButton((button) => button
				.setButtonText('Browse vault files')
				.setDisabled(vaultFiles.length === 0)
				.onClick(() => {
					new VaultStackFilePicker(this.app, (file) => {
						void this.loadVaultFile(file);
					}).open();
				}));

		new Setting(root).setName('From your device').setHeading();
		const pickerBox = root.createDiv({ cls: 'crosswalker-build-file-picker' });
		pickerBox.createSpan({ text: 'Choose a .stack.json file: ' });
		const input = pickerBox.createEl('input', {
			type: 'file',
			attr: { accept: '.stack.json,.json', 'aria-label': 'Choose build file' },
		});
		input.addEventListener('change', () => {
			const file = input.files?.[0];
			if (file) void this.loadExternalFile(file);
		});

		if (this.error) {
			root.createDiv({ cls: 'crosswalker-stack-warning', text: this.error });
		}

		new Setting(root.createDiv({ cls: 'crosswalker-stack-footer' }))
			.addButton((button) => button.setButtonText('Cancel').onClick(() => this.close()));
	}

	private async loadVaultFile(file: TFile): Promise<void> {
		try {
			const contents = await this.app.vault.read(file);
			const session = openStackBuildFile(contents, {
				sourceName: file.name,
				vaultPath: file.path,
				origin: 'vault',
			});
			this.close();
			this.onLoaded(session);
		} catch (error) {
			this.error = error instanceof Error ? error.message : 'Could not open this build file. Check its JSON syntax and try again.';
			this.render();
		}
	}

	private async loadExternalFile(file: File): Promise<void> {
		try {
			const contents = await file.text();
			const session = openStackBuildFile(contents, {
				sourceName: file.name,
				origin: 'external',
			});
			this.close();
			this.onLoaded(session);
		} catch (error) {
			this.error = error instanceof Error ? error.message : 'Could not open this build file. Check its JSON syntax and try again.';
			this.render();
		}
	}
}

/** Modal to save a validated v0 `.stack.json` build file to the vault or browser download. */
export class SaveBuildFileModal extends Modal {
	private vaultPath: string;
	private error = '';
	private saving = false;

	constructor(
		app: App,
		private readonly prepared: PreparedStackBuildFileSave,
		defaultVaultPath: string | undefined,
		private readonly onSaved: (result: { stack: StackFile; vaultPath?: string }) => void,
	) {
		super(app);
		this.vaultPath = defaultVaultPath ?? `Stacks/${prepared.suggestedFileName}`;
		this.modalEl.addClass('crosswalker-build-file-modal');
	}

	onOpen(): void {
		this.render();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private render(): void {
		const root = this.contentEl;
		root.empty();
		this.titleEl.setText('Save build file');
		root.createEl('p', {
			cls: 'crosswalker-stack-muted',
			text: 'Exports a portable v0 .stack.json build file with logical input references only. Host paths, source bytes, and vault run history are never included.',
		});

		new Setting(root).setName('Save to this vault').setHeading();
		new Setting(root)
			.setName('Vault path')
			.setDesc('Relative path inside this vault ending in .stack.json.')
			.addText((text) => text
				.setPlaceholder(`Stacks/${this.prepared.suggestedFileName}`)
				.setValue(this.vaultPath)
				.onChange((value) => { this.vaultPath = value; }))
			.addButton((button) => button
				.setButtonText('Save to vault')
				.setCta()
				.setDisabled(this.saving)
				.onClick(() => { void this.saveToVault(); }));

		new Setting(root).setName('Download or copy').setHeading();
		new Setting(root)
			.setName('Portable file')
			.setDesc(`Download ${this.prepared.suggestedFileName} or copy its JSON text.`)
			.addButton((button) => button
				.setButtonText('Download file')
				.setDisabled(this.saving)
				.onClick(() => {
					try {
						downloadBuildFile(root, this.prepared.json, this.prepared.suggestedFileName);
						this.onSaved({ stack: this.prepared.stack });
						new Notice(`Downloaded build file: ${this.prepared.suggestedFileName}`);
						this.close();
					} catch {
						this.error = 'Could not download this build file. Check download permissions, then try again.';
						this.render();
					}
				}))
			.addButton((button) => button
				.setButtonText('Copy JSON')
				.setDisabled(this.saving)
				.onClick(() => {
					void (async () => {
						const outcome = await copyTextWithFallback(this.app, this.prepared.json, 'Build file JSON');
						if (outcome === 'copied') new Notice('Build file JSON copied to clipboard.');
					})();
				}));

		if (this.error) {
			root.createDiv({ cls: 'crosswalker-stack-warning', text: this.error });
		}

		new Setting(root.createDiv({ cls: 'crosswalker-stack-footer' }))
			.addButton((button) => button.setButtonText('Close').onClick(() => this.close()));
	}

	private async saveToVault(): Promise<void> {
		this.saving = true;
		this.error = '';
		this.render();
		try {
			const writtenPath = await writeBuildFileToVault(this.app, this.vaultPath, this.prepared.json);
			this.onSaved({ stack: this.prepared.stack, vaultPath: writtenPath });
			new Notice(`Saved build file to ${writtenPath}.`);
			this.close();
		} catch (error) {
			this.error = error instanceof Error ? error.message : 'Could not save the build file to the vault. Check the path and permissions, then try again.';
			this.saving = false;
			this.render();
		}
	}
}
