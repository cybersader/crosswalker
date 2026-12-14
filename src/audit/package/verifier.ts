/**
 * Package Manifest inventory, carrier completeness, detached Ed25519 signature,
 * and trust-anchor verifier implementing `VerifierPort`.
 *
 * Strictly separates the three trust verdicts:
 * - `inventory_intact` (`intact` | `corrupted`)
 * - `signature_valid` (`valid` | `invalid` | `unsigned` | `unsupported`)
 * - `signer_trusted` (`trusted` | `untrusted` | `unknown` | `not_applicable`)
 *
 * Pure browser-safe module: zero Node builtins, zero Obsidian runtime imports.
 */

import {
	CANONICAL_JSON_PROFILE,
	PACKAGE_MANIFEST_FILENAME,
	canonicalJsonBytes,
	findDuplicatePaths,
	sha256DigestBytes,
	validatePackageManifest,
	validateSafeRelativePath,
	type PackageManifest,
	type PackageVerificationReport,
	type PublicKeyDescriptor,
	type SignatureStatus,
	type SignerTrustStatus,
	type VerifierPort,
	type VerifyPackageInput,
} from '../contracts';
import {
	ED25519_PUBLIC_KEY_BYTE_LENGTH,
	computePublicKeyFingerprint,
	verifyEd25519Signature,
	type Ed25519BackendMode,
} from '../attestation/ed25519';
import { isEnumerableByteReader } from './inventory';

export interface PackageVerifyInput extends VerifyPackageInput {
	/**
	 * Optional explicit list of all paths present in the staged carrier.
	 * When omitted, `PackageVerifier` automatically uses `reader.listPaths()`
	 * if `reader` implements `EnumerableByteReaderPort`.
	 *
	 * Any file present in the carrier other than declared `manifest.artifacts`,
	 * `manifestPath`, and (when signed) `manifest.signature.signature_path` is
	 * rejected as an unlisted extra file.
	 */
	carrierPaths?: readonly string[];
}

export interface PackageVerifierOptions {
	/** Ed25519 backend mode (`auto` default, or `webcrypto` / `noble` for explicit selection). */
	ed25519Backend?: Ed25519BackendMode;
}

/**
 * Browser-safe `VerifierPort` implementation verifying package inventory
 * integrity, carrier completeness, detached Ed25519 signatures over canonical
 * UTF-8 manifest bytes, and independent signer trust anchors.
 */
export class PackageVerifier implements VerifierPort {
	private readonly ed25519Backend: Ed25519BackendMode;

	constructor(options: PackageVerifierOptions = {}) {
		this.ed25519Backend = options.ed25519Backend ?? 'auto';
	}

	async verifySignature(
		canonicalBytes: Uint8Array,
		signatureBytes: Uint8Array,
		publicKey: PublicKeyDescriptor,
	): Promise<boolean> {
		return verifyEd25519Signature(canonicalBytes, signatureBytes, publicKey, {
			backend: this.ed25519Backend,
		});
	}

	async verifyPackage(input: PackageVerifyInput): Promise<PackageVerificationReport> {
		const errors: string[] = [];
		const warnings: string[] = [];
		let inventoryOk = true;
		const affected = new Set<string>();

		const manifestPath = input.manifestPath ?? PACKAGE_MANIFEST_FILENAME;
		const manifestPathCheck = validateSafeRelativePath(manifestPath);
		if (!manifestPathCheck.valid) {
			inventoryOk = false;
			errors.push(`Invalid manifestPath ${JSON.stringify(manifestPath)}: ${manifestPathCheck.reason}`);
		}

		// 1. Validate Package Manifest schema and semantic invariants (including custom manifestPath collisions).
		const manifestValidation = validatePackageManifest(input.manifest, { manifestPath });
		if (!manifestValidation.valid) {
			inventoryOk = false;
			for (const err of manifestValidation.errors) {
				errors.push(`Manifest validation error: ${err}`);
			}
		}

		const manifestObj = (
			input.manifest && typeof input.manifest === 'object' && !Array.isArray(input.manifest)
				? input.manifest
				: null
		);

		// 2. Verify every declared payload artifact exists and matches sha256 and optional byte_length.
		const allowedPaths = new Set<string>();
		if (manifestPathCheck.valid) {
			allowedPaths.add(manifestPath);
		}

		const artifacts = manifestObj && Array.isArray(manifestObj.artifacts) ? manifestObj.artifacts : [];
		const seenArtifactLower = new Map<string, string>();
		for (const artifact of artifacts) {
			if (!artifact || typeof artifact !== 'object') {
				inventoryOk = false;
				continue;
			}
			const pathCheck = validateSafeRelativePath(artifact.path);
			if (!pathCheck.valid) {
				inventoryOk = false;
				continue;
			}
			allowedPaths.add(artifact.path);
			const lower = artifact.path.toLowerCase();
			const prior = seenArtifactLower.get(lower);
			if (prior !== undefined && prior !== artifact.path) {
				affected.add(prior).add(artifact.path);
				inventoryOk = false;
				errors.push(
					`Case-colliding artifact paths "${prior}" and "${artifact.path}" are not allowed in portable packages.`,
				);
			}
			seenArtifactLower.set(lower, artifact.path);

			const bytes = await input.reader.readBytes(artifact.path);
			if (bytes === null) {
				affected.add(artifact.path);
				inventoryOk = false;
				errors.push(`Missing payload artifact: "${artifact.path}"`);
				continue;
			}

			const actualDigest = sha256DigestBytes(bytes);
			if (actualDigest !== artifact.sha256) {
				affected.add(artifact.path);
				inventoryOk = false;
				errors.push(
					`SHA-256 mismatch for artifact "${artifact.path}": expected ${artifact.sha256}, actual ${actualDigest}`,
				);
			}

			if (artifact.byte_length !== undefined && bytes.byteLength !== artifact.byte_length) {
				affected.add(artifact.path);
				inventoryOk = false;
				errors.push(
					`Byte length mismatch for artifact "${artifact.path}": expected ${artifact.byte_length}, actual ${bytes.byteLength}`,
				);
			}
		}

		const sigMeta = manifestObj && manifestObj.signature && typeof manifestObj.signature === 'object'
			? manifestObj.signature
			: undefined;

		if (sigMeta && typeof sigMeta.signature_path === 'string' && validateSafeRelativePath(sigMeta.signature_path).valid) {
			allowedPaths.add(sigMeta.signature_path);
		}

		// 3. Carrier completeness check (reject extra unlisted files and unsafe/escaping carrier paths).
		let carrierPaths: readonly string[] | undefined = input.carrierPaths;
		if (carrierPaths === undefined && isEnumerableByteReader(input.reader)) {
			carrierPaths = await input.reader.listPaths();
		}

		if (carrierPaths !== undefined) {
			const dupCarrierPaths = findDuplicatePaths(carrierPaths);
			if (dupCarrierPaths.length > 0) {
				inventoryOk = false;
				for (const dup of dupCarrierPaths) {
					affected.add(dup);
					errors.push(`Duplicate path in package carrier: "${dup}"`);
				}
			}

			const seenCarrierLower = new Map<string, string>();
			for (const carrierPath of carrierPaths) {
				const check = validateSafeRelativePath(carrierPath);
				if (!check.valid) {
					inventoryOk = false;
					errors.push(`Unsafe path in package carrier ${JSON.stringify(carrierPath)}: ${check.reason}`);
					continue;
				}
				const lower = carrierPath.toLowerCase();
				const prior = seenCarrierLower.get(lower);
				if (prior !== undefined && prior !== carrierPath) {
					affected.add(prior).add(carrierPath);
					inventoryOk = false;
					errors.push(
						`Case-colliding paths in package carrier: "${prior}" and "${carrierPath}"`,
					);
				}
				seenCarrierLower.set(lower, carrierPath);

				if (!allowedPaths.has(carrierPath)) {
					affected.add(carrierPath);
					inventoryOk = false;
					errors.push(`Unexpected unlisted file in package carrier: "${carrierPath}"`);
				}
			}
		}

		// 4. Independent detached cryptographic signature evaluation.
		let signatureValid = false;
		let signatureStatus: SignatureStatus = 'unsigned';
		let signerTrusted = false;
		let signerTrustStatus: SignerTrustStatus = 'not_applicable';

		if (!sigMeta) {
			signatureValid = false;
			signatureStatus = 'unsigned';
			signerTrusted = false;
			signerTrustStatus = 'not_applicable';
			if (input.signatureBytes && input.signatureBytes.byteLength > 0) {
				warnings.push('Detached signature bytes were supplied, but manifest.signature is absent; package is treated as unsigned.');
			}
		} else {
			const sigEval = await this.evaluateDetachedSignature(manifestObj as PackageManifest, input);
			signatureValid = sigEval.signatureValid;
			signatureStatus = sigEval.signatureStatus;
			for (const err of sigEval.errors) {
				errors.push(err);
			}

			// 5. Independent trust-anchor evaluation (only meaningful when signature is valid).
			if (signatureValid && input.publicKey) {
				if (input.trustAnchor) {
					signerTrustStatus = await input.trustAnchor.evaluateTrust(input.publicKey);
					signerTrusted = signerTrustStatus === 'trusted';
					if (signerTrustStatus === 'untrusted') {
						warnings.push('Signature is cryptographically valid, but signer key is untrusted by the configured trust anchor.');
					} else if (signerTrustStatus === 'unknown') {
						warnings.push('Signature is cryptographically valid, but signer trust status is unknown.');
					}
				} else {
					signerTrustStatus = 'unknown';
					signerTrusted = false;
					warnings.push('Signature is cryptographically valid, but no trust anchor was provided to evaluate signer trust.');
				}
			} else {
				signerTrustStatus = 'not_applicable';
				signerTrusted = false;
			}
		}

		return {
			inventory_intact: inventoryOk,
			...(affected.size ? { affected_files: [...affected].sort() } : {}),
			signature_valid: signatureValid,
			signer_trusted: signerTrusted,
			inventory_status: inventoryOk ? 'intact' : 'corrupted',
			signature_status: signatureStatus,
			signer_trust_status: signerTrustStatus,
			errors,
			warnings,
		};
	}

	private async evaluateDetachedSignature(
		manifest: PackageManifest,
		input: PackageVerifyInput,
	): Promise<{ signatureValid: boolean; signatureStatus: SignatureStatus; errors: string[] }> {
		const sigMeta = manifest.signature!;
		const errors: string[] = [];

		const declaredAlgorithm: string = sigMeta.algorithm;
		if (declaredAlgorithm !== 'ed25519') {
			errors.push(`Unsupported signature algorithm "${declaredAlgorithm}"; only "ed25519" is supported.`);
			return { signatureValid: false, signatureStatus: 'unsupported', errors };
		}

		const declaredCanonicalization: string = sigMeta.canonicalization;
		if (declaredCanonicalization !== CANONICAL_JSON_PROFILE) {
			errors.push(
				`Unsupported signature canonicalization profile "${declaredCanonicalization}"; expected "${CANONICAL_JSON_PROFILE}".`,
			);
			return { signatureValid: false, signatureStatus: 'unsupported', errors };
		}

		let resolvedSigBytes: Uint8Array | null;
		if (input.signatureBytes !== undefined) {
			resolvedSigBytes = input.signatureBytes;
		} else if (validateSafeRelativePath(sigMeta.signature_path).valid) {
			resolvedSigBytes = await input.reader.readBytes(sigMeta.signature_path);
		} else {
			resolvedSigBytes = null;
		}

		if (!resolvedSigBytes) {
			errors.push(`Missing detached signature bytes at "${sigMeta.signature_path}".`);
			return { signatureValid: false, signatureStatus: 'invalid', errors };
		}

		if (!input.publicKey) {
			errors.push('Signed PackageManifest requires a PublicKeyDescriptor to verify the detached signature.');
			return { signatureValid: false, signatureStatus: 'invalid', errors };
		}

		if (input.publicKey.algorithm !== 'ed25519') {
			errors.push(
				`Unsupported public key algorithm "${String(input.publicKey.algorithm)}"; expected "ed25519".`,
			);
			return { signatureValid: false, signatureStatus: 'unsupported', errors };
		}

		if (
			!(input.publicKey.public_key_bytes instanceof Uint8Array)
			|| input.publicKey.public_key_bytes.byteLength !== ED25519_PUBLIC_KEY_BYTE_LENGTH
		) {
			errors.push(
				`Invalid Ed25519 public key byte length; expected ${ED25519_PUBLIC_KEY_BYTE_LENGTH} bytes.`,
			);
			return { signatureValid: false, signatureStatus: 'invalid', errors };
		}

		const derivedFingerprint = computePublicKeyFingerprint(input.publicKey.public_key_bytes);
		if (derivedFingerprint !== input.publicKey.public_key_fingerprint) {
			errors.push(
				`Public key descriptor fingerprint mismatch: descriptor declares ${input.publicKey.public_key_fingerprint}, but public_key_bytes hash to ${derivedFingerprint}.`,
			);
			return { signatureValid: false, signatureStatus: 'invalid', errors };
		}

		if (input.publicKey.public_key_fingerprint !== sigMeta.public_key_fingerprint) {
			errors.push(
				`Public key fingerprint mismatch: manifest expects ${sigMeta.public_key_fingerprint}, but supplied public key has ${input.publicKey.public_key_fingerprint}.`,
			);
			return { signatureValid: false, signatureStatus: 'invalid', errors };
		}

		let canonicalBytes: Uint8Array;
		try {
			canonicalBytes = canonicalJsonBytes(manifest);
		} catch (err) {
			errors.push(
				`Failed to serialize PackageManifest into canonical UTF-8 JSON for signature verification: ${err instanceof Error ? err.message : String(err)}`,
			);
			return { signatureValid: false, signatureStatus: 'invalid', errors };
		}

		const valid = await this.verifySignature(canonicalBytes, resolvedSigBytes, input.publicKey);
		if (!valid) {
			errors.push('Detached Ed25519 signature verification failed against canonical manifest bytes.');
			return { signatureValid: false, signatureStatus: 'invalid', errors };
		}

		return { signatureValid: true, signatureStatus: 'valid', errors };
	}
}
