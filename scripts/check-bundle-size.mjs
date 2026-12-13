import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';

// Decimal 1.20 MB target from PR #144 (1,158,948 bytes on 2026-12-11).
const MAX_DOWNLOAD_BYTES = 1_200_000;

let totalRaw = 0;
let totalGzip = 0;
for (const file of ['main.js', 'styles.css', 'manifest.json']) {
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
if (totalGzip > MAX_DOWNLOAD_BYTES) {
	console.error(`Download exceeds ${MAX_DOWNLOAD_BYTES} bytes by ${totalGzip - MAX_DOWNLOAD_BYTES} bytes. Check the file sizes above, reduce the bundle and rerun bun run build && bun run check:bundle-size.`);
	process.exitCode = 1;
}
