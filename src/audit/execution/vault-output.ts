import type { App } from 'obsidian';
import type { ExecutionRecorder, RecordWrittenOutputParams } from './recorder';

/** Read the persisted bytes, not the metadata cache or a decoded text approximation. */
export async function recordVaultOutput(
	app: App, recorder: ExecutionRecorder | undefined,
	output: Omit<RecordWrittenOutputParams, 'bytes'>, intended: string,
): Promise<void> {
	if (!recorder) return;
	const file = app.vault.getFileByPath(output.path);
	let bytes: Uint8Array;
	try {
		if (!file) throw new Error('Missing output');
		bytes = new Uint8Array(await app.vault.readBinary(file));
	} catch {
		throw new Error(`Could not verify ${output.path} after writing. Check that the file is readable and try again.`);
	}
	recorder.recordObservedOutput({ ...output, bytes }, intended);
}
