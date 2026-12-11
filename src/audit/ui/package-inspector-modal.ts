/**
 * Package Inspector and Creation Modal — browser-safe UI for inspecting,
 * verifying, creating, optionally signing (per-operation ephemeral key only),
 * and deriving FRE 902(13) drafts from Crosswalker Package Manifest ZIPs.
 *
 * Security & Gate 3 D8 invariants:
 * - Zero Node builtins; uses browser File API + pure `src/audit/*` modules.
 * - Signing keys are strictly per-operation only: decoded into an ephemeral
 *   `Uint8Array`, zeroed immediately after creating the sealed handle, disposed
 *   in `finally`, and cleared from DOM inputs immediately. Private keys are
 *   NEVER persisted in vault files, plugin settings, localStorage, or logs.
 * - Verification always surfaces three strictly separate axes:
 *   `Inventory intact`, `Signature valid`, and `Signer trusted`.
 */

import { App, Modal, Notice, Setting, TFile, TFolder } from 'obsidian';
import {
	canonicalJsonString,
	DEFAULT_EXECUTIONS_DIR,
	isReservedManifestPath,
	isValidExecutionId,
	isValidSha256Digest,
	validateSafeRelativePath,
	type ExecutionId,
	type ExecutionRecordSummary,
	type PackageArtifactRole,
	type PackageKind,
	type PackageManifest,
	type PublicKeyDescriptor,
	type Sha256Digest,
} from '../contracts';
import {
	AuditEventEmitter,
	createObsidianVaultExecutionAdapter,
	VaultAuditEventSink,
	VaultExecutionStore,
} from '../execution';
import {
	buildPackageManifest,
	createMemoryByteReader,
	createPackageZip,
	verifyPackageZip,
	type PackageArtifactInput,
	type VerifyPackageZipResult,
} from '../package';
import {
	buildFre90213CertificationDraftFromReader,
	createEd25519SigningKeyHandleFromSeed,
	createPublicKeyDescriptor,
	ED25519_PUBLIC_KEY_BYTE_LENGTH,
	ED25519_SEED_BYTE_LENGTH,
	Ed25519Signer,
	PinnedKeyTrustAnchor,
	signPackageManifest,
} from '../attestation';
import { ExportFolderPickerModal } from '../../export/folder-picker-modal';
import { downloadBlob } from '../../import/stack/stack-build-file-modals';
import { copyTextWithFallback } from '../../utils/clipboard';

export type PackageModalTab = 'inspect' | 'create';

function parseHexKeyBytes(hex: string, expectedBytes: number, label: string): Uint8Array {
	const cleaned = hex.trim().replace(/^0x/i, '');
	if (cleaned.length !== expectedBytes * 2 || !/^[0-9a-fA-F]+$/.test(cleaned)) {
		throw new Error(`${label} must be ${expectedBytes} raw bytes or ${expectedBytes * 2} hexadecimal characters.`);
	}
	const out = new Uint8Array(expectedBytes);
	for (let i = 0; i < expectedBytes; i++) {
		out[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
	}
	return out;
}

async function readKeyBytesFromBrowserFile(
	file: File,
	expectedBytes: number,
	label: string,
): Promise<Uint8Array> {
	const raw = new Uint8Array(await file.arrayBuffer());
	try {
		if (raw.byteLength === expectedBytes) {
			const out = new Uint8Array(expectedBytes);
			out.set(raw);
			return out;
		}
		const text = new TextDecoder('utf-8').decode(raw).trim();
		return parseHexKeyBytes(text, expectedBytes, label);
	} finally {
		raw.fill(0);
	}
}

function inferVaultArtifactRole(
	app: App,
	file: TFile,
): { role: PackageArtifactRole; media_type?: string; curie?: string; identity?: string; execution_id?: ExecutionId } {
	const path = file.path;
	const lower = path.toLowerCase();
	const execMatch = /(?:^|\/)(exec-[A-Za-z0-9][A-Za-z0-9_-]{5,122})\.json$/.exec(path);
	if (execMatch && isValidExecutionId(execMatch[1])) {
		return { role: 'execution-record', media_type: 'application/json', identity: execMatch[1] };
	}
	if (lower.endsWith('.stack.json')) return { role: 'stack', media_type: 'application/json' };
	if (lower.endsWith('.mapping-set.json')) return { role: 'mapping-set', media_type: 'application/json' };
	if (lower.endsWith('.sssom.tsv') || lower.endsWith('.typed-mappings.tsv')) {
		return { role: 'mapping-table', media_type: 'text/tab-separated-values' };
	}
	if (lower.startsWith('_crosswalker/import-recipes/') || /(?:^|\/)recipe-.*\.json$/i.test(path)) {
		return { role: 'recipe', media_type: 'application/json' };
	}
	if (lower.endsWith('.base') || lower.startsWith('_crosswalker/queries/')) {
		return { role: 'query', media_type: lower.endsWith('.md') ? 'text/markdown' : 'text/yaml' };
	}
	if (/(?:^|\/)license(?:\.[^/]*)?$/i.test(path)) {
		return { role: 'license', media_type: lower.endsWith('.md') ? 'text/markdown' : 'text/plain' };
	}
	if (lower.endsWith('.md')) {
		const fm = app.metadataCache.getFileCache(file)?.frontmatter;
		if (fm && typeof fm === 'object') {
			const kind = typeof fm.kind === 'string' ? fm.kind : '';
			const curie = typeof fm.curie === 'string' && fm.curie.trim().length > 0 ? fm.curie : undefined;
			const cw = fm._crosswalker && typeof fm._crosswalker === 'object'
				? (fm._crosswalker as Record<string, unknown>)
				: undefined;
			const execId = typeof cw?.execution_id === 'string' && isValidExecutionId(cw.execution_id)
				? cw.execution_id
				: undefined;
			let role: PackageArtifactRole = 'documentation';
			if (kind === 'crosswalk-edge') role = 'crosswalk-edge';
			else if (kind === 'junction-note') role = 'junction-note';
			else if (kind === 'concept' || curie) role = 'concept-note';
			return {
				role,
				media_type: 'text/markdown',
				...(curie ? { curie } : {}),
				...(execId ? { execution_id: execId } : {}),
			};
		}
		return { role: 'documentation', media_type: 'text/markdown' };
	}
	if (lower.endsWith('.json')) return { role: 'asset', media_type: 'application/json' };
	return { role: 'asset' };
}

export interface PackageInspectorModalOptions {
	/**
	 * Opt-in Gate 3 D8 setting governing whether detached Ed25519 signing
	 * controls are enabled on the Create tab. Defaults to `false`.
	 */
	enablePackageSigning?: boolean;
}

export class PackageInspectorModal extends Modal {
	private activeTab: PackageModalTab;
	private readonly signingAllowedBySettings: boolean;

	// Inspect tab state
	private loadedZipName = '';
	private loadedZipBytes: Uint8Array | null = null;
	private publicKeyHexInput = '';
	private publicKeyFileBytes: Uint8Array | null = null;
	private publicKeyFileName = '';
	private trustedFingerprintsText = '';
	private verifyResult: VerifyPackageZipResult | null = null;
	private inspectError = '';
	private inspecting = false;
	private loadRequestSeq = 0;
	private verifyRequestSeq = 0;

	// Create tab state
	private packageId = 'vault-package';
	private packageVersion = '1.0.0';
	private packageTitle = 'Vault package';
	private packageKind: PackageKind = 'release';
	private packagePublisher = '';
	private packageLicense = '';
	private selectedFolders: string[] = [];
	private availableExecutions: readonly ExecutionRecordSummary[] = [];
	private selectedExecutionIds = new Set<ExecutionId>();
	private enableSigning = false;
	private keyIdInput = '';
	private ephemeralKeyFile: File | null = null;
	private createError = '';
	private creating = false;

	// Ephemeral password-masked input reference (never stored in state/settings!)
	private hexSeedInputEl: HTMLInputElement | null = null;

	private readonly store: VaultExecutionStore;

	constructor(
		app: App,
		initialTab: PackageModalTab = 'inspect',
		options: PackageInspectorModalOptions = {},
	) {
		super(app);
		this.activeTab = initialTab;
		this.signingAllowedBySettings = options.enablePackageSigning === true;
		this.store = new VaultExecutionStore(createObsidianVaultExecutionAdapter(app.vault));
	}

	onOpen(): void {
		this.modalEl.addClass('crosswalker-audit-modal');
		this.titleEl.setText('Packages and audit snapshots');
		void this.loadExecutions();
		this.render();
	}

	onClose(): void {
		// Clear any ephemeral key references immediately on close.
		if (this.hexSeedInputEl) {
			this.hexSeedInputEl.value = '';
			this.hexSeedInputEl = null;
		}
		this.ephemeralKeyFile = null;
		this.loadedZipBytes = null;
		this.publicKeyFileBytes = null;
		this.contentEl.empty();
	}

	private async loadExecutions(): Promise<void> {
		try {
			this.availableExecutions = await this.store.list({ limit: 100 });
			if (this.activeTab === 'create') this.render();
		} catch {
			this.availableExecutions = [];
		}
	}

	private render(): void {
		const root = this.contentEl;
		root.empty();
		this.hexSeedInputEl = null;

		const tabBar = root.createDiv({ cls: 'crosswalker-audit-tabs' });
		const inspectBtn = tabBar.createEl('button', {
			cls: 'crosswalker-audit-tab' + (this.activeTab === 'inspect' ? ' is-active' : ''),
			text: 'Inspect and verify',
		});
		inspectBtn.addEventListener('click', () => {
			this.activeTab = 'inspect';
			this.render();
		});

		const createBtn = tabBar.createEl('button', {
			cls: 'crosswalker-audit-tab' + (this.activeTab === 'create' ? ' is-active' : ''),
			text: 'Create package',
		});
		createBtn.addEventListener('click', () => {
			this.activeTab = 'create';
			this.render();
		});

		if (this.activeTab === 'inspect') {
			this.renderInspectTab(root);
		} else {
			this.renderCreateTab(root);
		}
	}

	// =========================================================================
	// Tab 1: Inspect and verify
	// =========================================================================

	private renderInspectTab(root: HTMLElement): void {
		root.createEl('p', {
			cls: 'crosswalker-audit-subtitle',
			text: 'Open or drop a package .zip file to verify its SHA-256 inventory, optional detached Ed25519 signature, and optional signer trust anchor. Unsigned packages prove inventory integrity and version history only.',
		});

		const dropZone = root.createDiv({ cls: 'crosswalker-audit-dropzone' });
		dropZone.createDiv({
			cls: 'crosswalker-audit-dropzone-label',
			text: this.loadedZipName ? `Loaded package: ${this.loadedZipName}` : 'Drop a .zip package file here or choose a file',
		});

		const fileInput = dropZone.createEl('input', { type: 'file', attr: { accept: '.zip' } });
		fileInput.hidden = true;
		fileInput.addEventListener('change', () => {
			const file = fileInput.files?.[0];
			if (file) void this.loadZipFile(file);
		});

		dropZone.addEventListener('dragover', (evt) => {
			evt.preventDefault();
			dropZone.addClass('is-dragover');
		});
		dropZone.addEventListener('dragleave', () => {
			dropZone.removeClass('is-dragover');
		});
		dropZone.addEventListener('drop', (evt) => {
			evt.preventDefault();
			dropZone.removeClass('is-dragover');
			const file = evt.dataTransfer?.files?.[0];
			if (file) void this.loadZipFile(file);
		});

		new Setting(dropZone)
			.setName('Package archive')
			.setDesc('Select a local .zip archive from your device.')
			.addButton((btn) =>
				btn.setButtonText('Choose zip file').setCta().onClick(() => fileInput.click()),
			);

		new Setting(root).setName('Optional signature and trust verification').setHeading();

		const pubFileInput = root.createEl('input', { type: 'file' });
		pubFileInput.hidden = true;
		pubFileInput.addEventListener('change', () => {
			const file = pubFileInput.files?.[0];
			if (!file) return;
			void (async () => {
				try {
					this.publicKeyFileBytes = await readKeyBytesFromBrowserFile(
						file,
						ED25519_PUBLIC_KEY_BYTE_LENGTH,
						'Ed25519 public key',
					);
					this.publicKeyFileName = file.name;
					this.publicKeyHexInput = '';
					this.inspectError = '';
					if (this.loadedZipBytes) await this.runVerification();
					else this.render();
				} catch (error) {
					this.inspectError = error instanceof Error ? error.message : String(error);
					this.render();
				}
			})();
		});

		new Setting(root)
			.setName('Public key (optional)')
			.setDesc(
				this.publicKeyFileName
					? `Loaded key file: ${this.publicKeyFileName}. Required only when verifying a signed package.`
					: 'Paste a 64-character hex Ed25519 public key or choose a public key file.',
			)
			.addText((text) => {
				text
					.setPlaceholder('64 hex characters')
					.setValue(this.publicKeyHexInput)
					.onChange((val) => {
						this.publicKeyHexInput = val.trim();
						if (this.publicKeyHexInput) {
							this.publicKeyFileBytes = null;
							this.publicKeyFileName = '';
						}
					});
			})
			.addButton((btn) => btn.setButtonText('Choose key file').onClick(() => pubFileInput.click()));

		new Setting(root)
			.setName('Trusted key fingerprints (optional)')
			.setDesc('One sha256-... fingerprint per line. Used only to evaluate signer trust independently of signature validity.')
			.addTextArea((area) => {
				area
					.setPlaceholder('sha256-...')
					.setValue(this.trustedFingerprintsText)
					.onChange((val) => {
						this.trustedFingerprintsText = val;
					});
			});

		if (this.loadedZipBytes) {
			new Setting(root)
				.setName('Re-run verification')
				.addButton((btn) =>
					btn.setButtonText('Verify package').setCta().onClick(() => {
						void this.runVerification();
					}),
				);
		}

		if (this.inspecting) {
			root.createEl('p', { text: 'Verifying package...' });
		}

		if (this.inspectError) {
			root.createDiv({ cls: 'crosswalker-audit-error', text: this.inspectError });
		}

		if (this.verifyResult) {
			this.renderVerificationResults(root, this.verifyResult);
		}
	}

	private async loadZipFile(file: File): Promise<void> {
		const loadSeq = ++this.loadRequestSeq;
		// Invalidate any in-flight verification immediately so stale verdicts never render under the new file.
		this.verifyRequestSeq += 1;
		this.loadedZipName = file.name;
		this.loadedZipBytes = null;
		this.verifyResult = null;
		this.inspectError = '';
		this.inspecting = true;
		this.render();
		try {
			const buf = await file.arrayBuffer();
			if (loadSeq !== this.loadRequestSeq) return;
			this.loadedZipBytes = new Uint8Array(buf);
			await this.runVerification();
		} catch (error) {
			if (loadSeq !== this.loadRequestSeq) return;
			this.inspectError = error instanceof Error ? error.message : String(error);
			this.verifyResult = null;
			this.inspecting = false;
			this.render();
		}
	}

	private async runVerification(): Promise<void> {
		const zipBytes = this.loadedZipBytes;
		if (!zipBytes) return;
		const reqSeq = ++this.verifyRequestSeq;
		const publicKeyFileBytesSnapshot = this.publicKeyFileBytes ? new Uint8Array(this.publicKeyFileBytes) : null;
		const publicKeyHexSnapshot = this.publicKeyHexInput;
		const trustedFingerprintsSnapshot = this.trustedFingerprintsText;

		this.inspecting = true;
		this.inspectError = '';
		this.verifyResult = null;
		this.render();
		try {
			let publicKey: PublicKeyDescriptor | undefined;
			if (publicKeyFileBytesSnapshot) {
				publicKey = createPublicKeyDescriptor(publicKeyFileBytesSnapshot);
			} else if (publicKeyHexSnapshot.length > 0) {
				const bytes = parseHexKeyBytes(
					publicKeyHexSnapshot,
					ED25519_PUBLIC_KEY_BYTE_LENGTH,
					'Ed25519 public key',
				);
				publicKey = createPublicKeyDescriptor(bytes);
			}

			const fingerprints: Sha256Digest[] = [];
			for (const rawLine of trustedFingerprintsSnapshot.split(/\r?\n/)) {
				const trimmed = rawLine.trim();
				if (!trimmed) continue;
				if (!isValidSha256Digest(trimmed)) {
					throw new Error(`Invalid trusted key fingerprint "${trimmed}". Expected sha256-<64 lowercase hex>.`);
				}
				fingerprints.push(trimmed);
			}
			const trustAnchor = fingerprints.length > 0 ? new PinnedKeyTrustAnchor(fingerprints) : undefined;

			const result = await verifyPackageZip({
				zipBytes,
				publicKey,
				trustAnchor,
			});
			if (reqSeq !== this.verifyRequestSeq) return;
			this.verifyResult = result;
		} catch (error) {
			if (reqSeq !== this.verifyRequestSeq) return;
			this.inspectError = error instanceof Error ? error.message : String(error);
			this.verifyResult = null;
		} finally {
			if (reqSeq === this.verifyRequestSeq) {
				this.inspecting = false;
				this.render();
			}
		}
	}

	private renderVerificationResults(root: HTMLElement, result: VerifyPackageZipResult): void {
		const { report, manifest, reader } = result;

		new Setting(root).setName('Verification verdicts').setHeading();

		const axes = root.createDiv({ cls: 'crosswalker-audit-axes' });
		this.renderAxis(axes, 'Inventory intact', report.inventory_intact, report.inventory_status);
		this.renderAxis(axes, 'Signature valid', report.signature_valid, report.signature_status);
		this.renderAxis(axes, 'Signer trusted', report.signer_trusted, report.signer_trust_status);

		const postureNotice = root.createDiv({ cls: 'crosswalker-audit-posture' });
		if (!report.inventory_intact) {
			postureNotice.setText('Package integrity failed. Do not rely on or distribute this archive.');
			postureNotice.addClass('is-error');
		} else if (report.signature_status === 'unsigned') {
			postureNotice.setText('Unsigned package: SHA-256 inventory integrity and version history verified, but no cryptographic signature or signer identity is present.');
			postureNotice.addClass('is-warn');
		} else if (!report.signature_valid) {
			postureNotice.setText('Detached signature verification failed. Supply the matching Ed25519 public key or treat this archive as tampered.');
			postureNotice.addClass('is-error');
		} else if (!report.signer_trusted) {
			postureNotice.setText('Signature is cryptographically valid, but signer trust is not established under any pinned trust anchor.');
			postureNotice.addClass('is-warn');
		} else {
			postureNotice.setText('Inventory intact, detached Ed25519 signature valid, and signer matched the pinned trust anchor.');
			postureNotice.addClass('is-ok');
		}

		if (report.errors.length > 0) {
			const ul = root.createEl('ul', { cls: 'crosswalker-audit-errors' });
			for (const err of report.errors) ul.createEl('li', { text: err });
		}
		if (report.warnings.length > 0) {
			const ul = root.createEl('ul', { cls: 'crosswalker-audit-warnings' });
			for (const warn of report.warnings) ul.createEl('li', { text: warn });
		}

		if (!manifest) return;

		new Setting(root).setName('Manifest details').setHeading();
		const kv = root.createDiv({ cls: 'crosswalker-audit-kv-grid' });
		this.addKv(kv, 'Package ID', manifest.package_id, true);
		this.addKv(kv, 'Version', manifest.package_version, true);
		this.addKv(kv, 'Kind', manifest.package_kind);
		this.addKv(kv, 'Title', manifest.title);
		this.addKv(kv, 'Created', manifest.created_at, true);
		if (manifest.publisher) this.addKv(kv, 'Publisher', manifest.publisher);
		if (manifest.license) this.addKv(kv, 'License', manifest.license);
		this.addKv(kv, 'Artifacts', String(manifest.artifacts.length));
		this.addKv(kv, 'Referenced executions', manifest.executions.length > 0 ? manifest.executions.join(', ') : 'None');
		if (manifest.signature) {
			this.addKv(kv, 'Public key fingerprint', manifest.signature.public_key_fingerprint, true);
			if (manifest.signature.key_id) this.addKv(kv, 'Key ID', manifest.signature.key_id, true);
		}

		new Setting(root).setName(`Artifacts (${manifest.artifacts.length})`).setHeading();
		const list = root.createEl('ul', { cls: 'crosswalker-audit-items' });
		for (const art of manifest.artifacts.slice(0, 60)) {
			list.createEl('li', {
				text: `[${art.role}] ${art.path} (${art.sha256})`,
			});
		}
		if (manifest.artifacts.length > 60) {
			root.createEl('p', {
				cls: 'crosswalker-audit-subtitle',
				text: `Showing 60 of ${manifest.artifacts.length} artifacts. Export the manifest JSON for the full inventory.`,
			});
		}

		const canDraftFre = report.inventory_intact
			&& (!manifest.signature || report.signature_valid)
			&& reader !== null;

		new Setting(root).setName('Export').setHeading();
		const exportRow = new Setting(root)
			.setName('Manifest and certification draft')
			.setDesc('Export the canonical manifest JSON or derive an FRE 902(13) certification draft from verified evidence.');
		exportRow.settingEl.addClass('crosswalker-audit-export-setting');

		exportRow.addButton((btn) =>
			btn.setButtonText('Export manifest JSON').onClick(() => {
				const json = `${canonicalJsonString(manifest)}\n`;
				const blob = new Blob([json], { type: 'application/json' });
				downloadBlob(this.contentEl, blob, `${manifest.package_id}-${manifest.package_version}-manifest.json`);
				new Notice('Exported package manifest JSON.');
			}),
		);

		exportRow.addButton((btn) =>
			btn.setButtonText('Copy manifest JSON').onClick(() => {
				void (async () => {
					const json = canonicalJsonString(manifest);
					const outcome = await copyTextWithFallback(this.app, json, 'Package manifest JSON');
					if (outcome === 'copied') new Notice('Copied canonical manifest JSON.');
				})();
			}),
		);

		exportRow.addButton((btn) =>
			btn
				.setButtonText('Export FRE 902(13) Markdown')
				.setDisabled(!canDraftFre)
				.onClick(() => {
					void this.exportFreDraft(manifest, result, 'md');
				}),
		);

		exportRow.addButton((btn) =>
			btn
				.setButtonText('Export FRE 902(13) plain text')
				.setDisabled(!canDraftFre)
				.onClick(() => {
					void this.exportFreDraft(manifest, result, 'txt');
				}),
		);
	}

	private async exportFreDraft(
		manifest: PackageManifest,
		result: VerifyPackageZipResult,
		format: 'md' | 'txt',
	): Promise<void> {
		if (!result.reader) {
			new Notice('Cannot export FRE 902(13) draft: package reader is unavailable.', 6000);
			return;
		}
		try {
			const draft = await buildFre90213CertificationDraftFromReader({
				manifest,
				verification: result.report,
				reader: result.reader,
			});
			const content = format === 'md' ? draft.markdown : draft.plain_text;
			const ext = format === 'md' ? 'md' : 'txt';
			const blob = new Blob([content], { type: format === 'md' ? 'text/markdown' : 'text/plain' });
			downloadBlob(
				this.contentEl,
				blob,
				`${manifest.package_id}-${manifest.package_version}-fre-902-13.${ext}`,
			);
			new Notice(`Exported FRE 902(13) draft (.${ext}). Human review and signature remain required.`);
		} catch (error) {
			new Notice(error instanceof Error ? error.message : String(error), 8000);
		}
	}

	private renderAxis(parent: HTMLElement, label: string, ok: boolean, status: string): void {
		const row = parent.createDiv({ cls: 'crosswalker-audit-axis' });
		row.createSpan({ cls: 'crosswalker-audit-axis-label', text: label });
		const isErrorStatus = !ok && (
			status === 'corrupted'
			|| status === 'invalid'
			|| status === 'missing_manifest'
			|| status === 'tampered'
		);
		const stateCls = ok ? 'is-ok' : (isErrorStatus ? 'is-error' : 'is-not-ok');
		row.createSpan({
			cls: `crosswalker-audit-axis-val ${stateCls}`,
			text: `${ok ? 'Yes' : 'No'} (${status})`,
		});
	}

	// =========================================================================
	// Tab 2: Create package or audit snapshot
	// =========================================================================

	private renderCreateTab(root: HTMLElement): void {
		root.createEl('p', {
			cls: 'crosswalker-audit-subtitle',
			text: 'Stage selected vault folders and execution receipts into a deterministic .zip package with a validated package-manifest.json. Signing is strictly opt-in.',
		});

		new Setting(root).setName('Package metadata').setHeading();

		new Setting(root)
			.setName('Package ID')
			.setDesc('Lowercase identifier such as my-framework-release.')
			.addText((text) =>
				text.setValue(this.packageId).onChange((v) => {
					this.packageId = v.trim();
				}),
			);

		new Setting(root)
			.setName('Version')
			.setDesc('Semantic version string such as 1.0.0.')
			.addText((text) =>
				text.setValue(this.packageVersion).onChange((v) => {
					this.packageVersion = v.trim();
				}),
			);

		new Setting(root)
			.setName('Title')
			.addText((text) =>
				text.setValue(this.packageTitle).onChange((v) => {
					this.packageTitle = v;
				}),
			);

		new Setting(root)
			.setName('Package kind')
			.setDesc('Release distributes curated sets; audit snapshot captures a point-in-time record.')
			.addDropdown((dd) =>
				dd
					.addOption('release', 'Release')
					.addOption('audit-snapshot', 'Audit snapshot')
					.setValue(this.packageKind)
					.onChange((v) => {
						this.packageKind = v as PackageKind;
					}),
			);

		new Setting(root)
			.setName('Publisher (optional)')
			.addText((text) =>
				text.setValue(this.packagePublisher).onChange((v) => {
					this.packagePublisher = v.trim();
				}),
			);

		new Setting(root)
			.setName('License (optional)')
			.addText((text) =>
				text.setValue(this.packageLicense).onChange((v) => {
					this.packageLicense = v.trim();
				}),
			);

		new Setting(root).setName('Vault content to include').setHeading();

		new Setting(root)
			.setName('Selected folders')
			.setDesc(
				this.selectedFolders.length === 0
					? 'No folders added yet.'
					: this.selectedFolders.map((f) => f || '/ (vault root)').join(', '),
			)
			.addButton((btn) =>
				btn.setButtonText('Add folder').onClick(() => {
					new ExportFolderPickerModal(this.app, (folder: TFolder) => {
						const p = folder.isRoot() ? '' : folder.path;
						if (!this.selectedFolders.includes(p)) {
							this.selectedFolders.push(p);
							this.render();
						}
					}, 'Choose a vault folder to stage into the package').open();
				}),
			)
			.addButton((btn) =>
				btn
					.setButtonText('Clear folders')
					.setDisabled(this.selectedFolders.length === 0)
					.onClick(() => {
						this.selectedFolders = [];
						this.render();
					}),
			);

		const execHeading = new Setting(root)
			.setName(`Execution receipts (${this.selectedExecutionIds.size} selected)`)
			.setHeading();
		if (this.availableExecutions.length === 0) {
			root.createEl('p', {
				cls: 'crosswalker-audit-subtitle',
				text: 'No recorded execution receipts found under _crosswalker/executions/.',
			});
		} else {
			const execList = root.createDiv({ cls: 'crosswalker-audit-exec-picker' });
			for (const item of this.availableExecutions.slice(0, 25)) {
				const label = execList.createEl('label', { cls: 'crosswalker-audit-checkbox-row' });
				const cb = label.createEl('input', { type: 'checkbox' });
				cb.checked = this.selectedExecutionIds.has(item.execution_id);
				cb.addEventListener('change', () => {
					if (cb.checked) this.selectedExecutionIds.add(item.execution_id);
					else this.selectedExecutionIds.delete(item.execution_id);
					execHeading.setName(`Execution receipts (${this.selectedExecutionIds.size} selected)`);
				});
				label.createSpan({
					text: `${item.execution_id} (${item.operation}, ${item.status}, ${item.finished_at})`,
				});
			}
		}

		new Setting(root).setName('Optional detached Ed25519 signature').setHeading();
		if (!this.signingAllowedBySettings) {
			this.enableSigning = false;
			this.ephemeralKeyFile = null;
			root.createEl('p', {
				cls: 'crosswalker-audit-subtitle',
				text: 'Detached signing is disabled in Settings > Advanced > Audit and attestation. Packages created here are unsigned (run history and SHA-256 integrity manifest only). Enable package signing with per-operation key input in Settings to sign packages.',
			});
		} else {
			new Setting(root)
				.setName('Sign manifest with an ephemeral key')
				.setDesc('Off by default. Private keys are used for this single operation only, zeroed immediately afterward, and never saved to vault files, settings, browser storage, or logs.')
				.addToggle((toggle) =>
					toggle.setValue(this.enableSigning).onChange((val) => {
						this.enableSigning = val;
						if (!val) {
							this.ephemeralKeyFile = null;
						}
						this.render();
					}),
				);
		}

		if (this.signingAllowedBySettings && this.enableSigning) {
			const keyFileInput = root.createEl('input', { type: 'file' });
			keyFileInput.hidden = true;
			keyFileInput.addEventListener('change', () => {
				this.ephemeralKeyFile = keyFileInput.files?.[0] ?? null;
				this.render();
			});

			new Setting(root)
				.setName('Key ID (optional)')
				.setDesc('Public label recorded in manifest.signature.key_id.')
				.addText((text) =>
					text.setValue(this.keyIdInput).onChange((v) => {
						this.keyIdInput = v.trim();
					}),
				);

			const seedSetting = new Setting(root)
				.setName('Per-operation Ed25519 seed')
				.setDesc(
					this.ephemeralKeyFile
						? `Selected key file: ${this.ephemeralKeyFile.name} (read once and zeroed after signing).`
						: 'Choose a 32-byte raw or 64-character hex seed file, or enter a 64-character hex seed for this operation only.',
				);
			seedSetting.addText((text) => {
				text.inputEl.type = 'password';
				text.inputEl.autocomplete = 'off';
				text.setPlaceholder('64 hex characters (ephemeral)');
				this.hexSeedInputEl = text.inputEl;
			});
			seedSetting.addButton((btn) =>
				btn.setButtonText('Choose key file').onClick(() => keyFileInput.click()),
			);
		}

		if (this.createError) {
			root.createDiv({ cls: 'crosswalker-audit-error', text: this.createError });
		}

		new Setting(root)
			.addButton((btn) =>
				btn
					.setButtonText(this.creating ? 'Building package...' : 'Create and download zip')
					.setCta()
					.setDisabled(this.creating)
					.onClick(() => {
						void this.createAndDownloadPackage();
					}),
			);
	}

	private async createAndDownloadPackage(): Promise<void> {
		if (this.creating) return;
		this.creating = true;
		this.createError = '';

		// Capture ephemeral hex input before re-rendering clears the DOM field.
		const ephemeralHexSeed = this.hexSeedInputEl?.value.trim() ?? '';
		if (this.hexSeedInputEl) this.hexSeedInputEl.value = '';
		const ephemeralKeyFile = this.ephemeralKeyFile;
		this.ephemeralKeyFile = null;

		this.render();
		try {
			const staged = new Map<string, Uint8Array>();
			const artifactInputs: PackageArtifactInput[] = [];
			const executionIds: ExecutionId[] = [];

			const allFiles = this.app.vault.getFiles();
			for (const folderPrefix of this.selectedFolders) {
				const prefix = folderPrefix ? `${folderPrefix}/` : '';
				for (const file of allFiles) {
					if (prefix && !file.path.startsWith(prefix)) continue;
					if (file.path.startsWith('.') || file.path.includes('/.')) continue;
					if (isReservedManifestPath(file.path)) continue;
					if (!validateSafeRelativePath(file.path).valid) continue;
					if (staged.has(file.path)) continue;
					const raw = await this.app.vault.readBinary(file);
					const bytes = raw instanceof Uint8Array ? new Uint8Array(raw) : new Uint8Array(raw);
					staged.set(file.path, bytes);
					const meta = inferVaultArtifactRole(this.app, file);
					artifactInputs.push({
						path: file.path,
						role: meta.role,
						...(meta.media_type ? { media_type: meta.media_type } : {}),
						...(meta.curie ? { curie: meta.curie } : {}),
						...(meta.identity ? { identity: meta.identity } : {}),
						...(meta.execution_id ? { execution_id: meta.execution_id } : {}),
					});
					if (meta.role === 'execution-record' && meta.identity && isValidExecutionId(meta.identity)) {
						executionIds.push(meta.identity);
					}
				}
			}

			for (const execId of this.selectedExecutionIds) {
				const relPath = `${DEFAULT_EXECUTIONS_DIR}/${execId}.json`;
				executionIds.push(execId);
				if (!staged.has(relPath)) {
					const rawText = await this.app.vault.adapter.read(relPath);
					const bytes = new TextEncoder().encode(rawText);
					staged.set(relPath, bytes);
					artifactInputs.push({
						path: relPath,
						role: 'execution-record',
						media_type: 'application/json',
						identity: execId,
					});
				}
			}

			if (staged.size === 0) {
				throw new Error('Select at least one non-empty vault folder or execution receipt before creating a package.');
			}

			const reader = createMemoryByteReader(staged);
			let manifest = await buildPackageManifest({
				package_id: this.packageId,
				package_version: this.packageVersion,
				package_kind: this.packageKind,
				title: this.packageTitle.trim() || this.packageId,
				...(this.packagePublisher ? { publisher: this.packagePublisher } : {}),
				...(this.packageLicense ? { license: this.packageLicense } : {}),
				artifacts: artifactInputs,
				reader,
				executions: executionIds,
			});

			let signatureBytes: Uint8Array | undefined;
			if (this.enableSigning) {
				let seed: Uint8Array;
				if (ephemeralKeyFile) {
					seed = await readKeyBytesFromBrowserFile(
						ephemeralKeyFile,
						ED25519_SEED_BYTE_LENGTH,
						'Ed25519 secret seed',
					);
				} else if (ephemeralHexSeed.length > 0) {
					seed = parseHexKeyBytes(
						ephemeralHexSeed,
						ED25519_SEED_BYTE_LENGTH,
						'Ed25519 secret seed',
					);
				} else {
					throw new Error('Signing is enabled, but no ephemeral Ed25519 seed file or hex key was provided.');
				}

				const keyPair = await (async () => {
					try {
						return await createEd25519SigningKeyHandleFromSeed(
							seed,
							this.keyIdInput ? { keyId: this.keyIdInput } : {},
						);
					} finally {
						seed.fill(0);
					}
				})();

				try {
					const signer = new Ed25519Signer();
					const signed = await signPackageManifest({
						manifest,
						signer,
						key: keyPair.handle,
					});
					manifest = signed.manifest;
					signatureBytes = signed.signatureBytes;
				} finally {
					keyPair.dispose();
				}
			}

			const zipBytes = createPackageZip({
				manifest,
				files: staged,
				...(signatureBytes ? { signatureBytes } : {}),
			});

			const zipBuffer = new ArrayBuffer(zipBytes.byteLength);
			new Uint8Array(zipBuffer).set(zipBytes);
			const blob = new Blob([zipBuffer], { type: 'application/zip' });
			const filename = `${manifest.package_id}-${manifest.package_version}.zip`;
			downloadBlob(this.contentEl, blob, filename);

			// Emit durable execution-keyed audit event if executions are referenced.
			if (manifest.executions.length > 0) {
				try {
					const emitter = new AuditEventEmitter({
						sink: new VaultAuditEventSink(this.app.vault.adapter),
					});
					const primaryExec = manifest.executions[0];
					if (manifest.signature) {
						await emitter.emitPackageSigned({
							execution_id: primaryExec,
							details: {
								package_id: manifest.package_id,
								package_version: manifest.package_version,
								public_key_fingerprint: manifest.signature.public_key_fingerprint,
							},
						});
					}
					await emitter.emitManifestPublished({
						execution_id: primaryExec,
						details: {
							package_id: manifest.package_id,
							package_version: manifest.package_version,
							package_kind: manifest.package_kind,
							artifact_count: manifest.artifacts.length,
							signed: Boolean(manifest.signature),
						},
					});
				} catch {
					// Non-fatal: package download already started.
				}
			}

			new Notice(
				manifest.signature
					? `Downloaded signed package ${filename} (ephemeral signing key disposed).`
					: `Downloaded unsigned package ${filename} (integrity manifest only; not signed).`,
				6000,
			);
		} catch (error) {
			this.createError = error instanceof Error ? error.message : String(error);
		} finally {
			this.creating = false;
			this.render();
		}
	}

	private addKv(parent: HTMLElement, label: string, value: string, mono = false): void {
		const row = parent.createDiv({ cls: 'crosswalker-audit-kv-row' });
		row.createSpan({ cls: 'crosswalker-audit-kv-label', text: label });
		row.createSpan({ cls: 'crosswalker-audit-kv-val' + (mono ? ' mono' : ''), text: value });
	}
}
