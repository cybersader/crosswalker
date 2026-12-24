import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { RELEASE_DIR, RELEASE_FILES } from './production-assets.mjs';

// Decimal 1.20 MB target from PR #144 (1,158,948 bytes on 2026-12-11).
const MAX_DOWNLOAD_BYTES = 1_200_000;

// Measure the staged install files (minified styles.css), not the authored root stylesheet.
let totalRaw = 0;
let totalGzip = 0;
for (const name of RELEASE_FILES) {
	const file = join(RELEASE_DIR, name);
	try {
		const raw = statSync(file).size;
		// Match the original named-file gzip -9 streams, including filename headers.
		// Node's zlib produces different sizes even at the same compression level.
		const gzip = execFileSync('gzip', ['-9c', file], { maxBuffer: raw + 65536 }).length;
		console.log(`${file}: ${raw} raw, ${gzip} gzip bytes`);
		totalRaw += raw;
		totalGzip += gzip;
	} catch {
		console.error(`Cannot measure ${file}. Check that GNU gzip is on PATH and run bun run build first.`);
		process.exit(1);
	}
}
console.log(`Total: ${totalRaw} raw, ${totalGzip} gzip bytes`);
// Keep the stylesheet saving from silently disappearing, e.g. a copy of the authored file.
if (statSync(join(RELEASE_DIR, 'styles.css')).size >= statSync('styles.css').size) {
	console.error(`${join(RELEASE_DIR, 'styles.css')} is not smaller than the authored styles.css. Run bun run build so the release stylesheet is minified.`);
	process.exitCode = 1;
}
if (totalGzip > MAX_DOWNLOAD_BYTES) {
	console.error(`Download exceeds ${MAX_DOWNLOAD_BYTES} bytes by ${totalGzip - MAX_DOWNLOAD_BYTES} bytes. Check the file sizes above, reduce the bundle and rerun bun run build && bun run check:bundle-size.`);
	process.exitCode = 1;
}
