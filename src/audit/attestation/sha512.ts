/**
 * Pure FIPS 180-4 SHA-512 over exact Uint8Array byte views.
 *
 * Used strictly as a browser-safe fallback for `@noble/ed25519` when
 * `globalThis.crypto.subtle.digest('SHA-512', ...)` is unavailable in minimal
 * runtimes (e.g., stripped test environments). Zero Node builtins, zero BigInt
 * literals (ES6-target compatible with tsconfig.json).
 */

// Initial hash values (first 64 bits of fractional parts of square roots of first 8 primes)
const H_HI = new Uint32Array([
	0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
	0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);
const H_LO = new Uint32Array([
	0xf3bcc908, 0x84caa73b, 0xfe94f82b, 0x5f1d36f1,
	0xade682d1, 0x2b3e6c1f, 0xfb41bd6b, 0x137e2179,
]);

// Round constants (first 64 bits of fractional parts of cube roots of first 80 primes)
const K_HI = new Uint32Array([
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
	0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
	0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
	0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
	0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
	0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
	0xca273ece, 0xd186b8c7, 0xeada7dd6, 0xf57d4f7f, 0x06f067aa, 0x0a637dc5, 0x113f9804, 0x1b710b35,
	0x28db77f5, 0x32caab7b, 0x3c9ebe0a, 0x431d67c4, 0x4cc5d4be, 0x597f299c, 0x5fcb6fab, 0x6c44198c,
]);
const K_LO = new Uint32Array([
	0xd728ae22, 0x23ef65cd, 0xec4d3b2f, 0x8189dbbc, 0xf348b538, 0xb605d019, 0xaf194f9b, 0xda6d8118,
	0xa3030242, 0x45706fbe, 0x4ee4b28c, 0xd5ffb4e2, 0xf27b896f, 0x3b1696b1, 0x25c71235, 0xcf692694,
	0x9ef14ad2, 0x384f25e3, 0x8b8cd5b5, 0x77ac9c65, 0x592b0275, 0x6ea6e483, 0xbd41fbd4, 0x831153b5,
	0xee66dfab, 0x2db43210, 0x98fb213f, 0xbeef0ee4, 0x3da88fc2, 0x930aa725, 0xe003826f, 0x0a0e6e70,
	0x46d22ffc, 0x5c26c926, 0x5ac42aed, 0x9d95b3df, 0x8baf63de, 0x3c77b2a8, 0x47edaee6, 0x1482353b,
	0x4cf10364, 0xbc423001, 0xd0f89791, 0x0654be30, 0xd6ef5218, 0x5565a910, 0x5771202a, 0x32bbd1b8,
	0xb8d2d0c8, 0x5141ab53, 0xdf8eeb99, 0xe19b48a8, 0xc5c95a63, 0xe3418acb, 0x7763e373, 0xd6b2b8a3,
	0x5defb2fc, 0x43172f60, 0xa1f0ab72, 0x1a6439ec, 0x23631e28, 0xde82bde9, 0xb2c67915, 0xe372532b,
	0xea26619c, 0x21c0c207, 0xcde0eb1e, 0xee6ed178, 0x72176fba, 0xa2c898a6, 0xbef90dae, 0x131c471b,
	0x23047d84, 0x40c72493, 0x15c9bebc, 0x9c100d4c, 0xcb3e42b6, 0xfc657e2a, 0x3ad6faec, 0x4a475817,
]);

function add64(ah: number, al: number, bh: number, bl: number): [number, number] {
	const lo = (al + bl) >>> 0;
	const carry = lo < (al >>> 0) ? 1 : 0;
	const hi = (ah + bh + carry) >>> 0;
	return [hi, lo];
}

function rotr64Hi(hi: number, lo: number, n: number): number {
	return n < 32 ? ((hi >>> n) | (lo << (32 - n))) >>> 0 : ((lo >>> (n - 32)) | (hi << (64 - n))) >>> 0;
}

function rotr64Lo(hi: number, lo: number, n: number): number {
	return n < 32 ? ((lo >>> n) | (hi << (32 - n))) >>> 0 : ((hi >>> (n - 32)) | (lo << (64 - n))) >>> 0;
}

/**
 * Compute a 64-byte FIPS 180-4 SHA-512 digest over an exact Uint8Array view.
 */
export function sha512Bytes(bytes: Uint8Array): Uint8Array {
	const byteLen = bytes.byteLength;
	const bitLen = byteLen * 8;
	if (!Number.isSafeInteger(bitLen)) {
		throw new RangeError('SHA-512 input is too large to represent its bit length safely.');
	}

	// Pad to a multiple of 128 bytes (1024-bit blocks): 0x80 + zeros + 128-bit big-endian bit length
	const totalLen = Math.ceil((byteLen + 1 + 16) / 128) * 128;
	const buf = new Uint8Array(totalLen);
	buf.set(bytes, 0);
	buf[byteLen] = 0x80;
	const view = new DataView(buf.buffer);
	// High 64 bits of 128-bit length are 0 for JS safe integer lengths
	const hiBits = Math.floor(bitLen / 0x100000000);
	const loBits = bitLen % 0x100000000;
	view.setUint32(totalLen - 8, hiBits, false);
	view.setUint32(totalLen - 4, loBits, false);

	const hHi = new Uint32Array(H_HI);
	const hLo = new Uint32Array(H_LO);
	const wHi = new Uint32Array(80);
	const wLo = new Uint32Array(80);

	for (let offset = 0; offset < totalLen; offset += 128) {
		for (let i = 0; i < 16; i++) {
			wHi[i] = view.getUint32(offset + i * 8, false);
			wLo[i] = view.getUint32(offset + i * 8 + 4, false);
		}
		for (let i = 16; i < 80; i++) {
			const xHi = wHi[i - 15];
			const xLo = wLo[i - 15];
			const s0Hi = (rotr64Hi(xHi, xLo, 1) ^ rotr64Hi(xHi, xLo, 8) ^ (xHi >>> 7)) >>> 0;
			const s0Lo = (rotr64Lo(xHi, xLo, 1) ^ rotr64Lo(xHi, xLo, 8) ^ ((xLo >>> 7) | (xHi << 25))) >>> 0;

			const yHi = wHi[i - 2];
			const yLo = wLo[i - 2];
			const s1Hi = (rotr64Hi(yHi, yLo, 19) ^ rotr64Hi(yHi, yLo, 61) ^ (yHi >>> 6)) >>> 0;
			const s1Lo = (rotr64Lo(yHi, yLo, 19) ^ rotr64Lo(yHi, yLo, 61) ^ ((yLo >>> 6) | (yHi << 26))) >>> 0;

			let [sumHi, sumLo] = add64(wHi[i - 16], wLo[i - 16], s0Hi, s0Lo);
			[sumHi, sumLo] = add64(sumHi, sumLo, wHi[i - 7], wLo[i - 7]);
			[sumHi, sumLo] = add64(sumHi, sumLo, s1Hi, s1Lo);
			wHi[i] = sumHi;
			wLo[i] = sumLo;
		}

		let aHi = hHi[0], aLo = hLo[0];
		let bHi = hHi[1], bLo = hLo[1];
		let cHi = hHi[2], cLo = hLo[2];
		let dHi = hHi[3], dLo = hLo[3];
		let eHi = hHi[4], eLo = hLo[4];
		let fHi = hHi[5], fLo = hLo[5];
		let gHi = hHi[6], gLo = hLo[6];
		let hhHi = hHi[7], hhLo = hLo[7];

		for (let i = 0; i < 80; i++) {
			const S1Hi = (rotr64Hi(eHi, eLo, 14) ^ rotr64Hi(eHi, eLo, 18) ^ rotr64Hi(eHi, eLo, 41)) >>> 0;
			const S1Lo = (rotr64Lo(eHi, eLo, 14) ^ rotr64Lo(eHi, eLo, 18) ^ rotr64Lo(eHi, eLo, 41)) >>> 0;
			const chHi = ((eHi & fHi) ^ (~eHi & gHi)) >>> 0;
			const chLo = ((eLo & fLo) ^ (~eLo & gLo)) >>> 0;

			let [t1Hi, t1Lo] = add64(hhHi, hhLo, S1Hi, S1Lo);
			[t1Hi, t1Lo] = add64(t1Hi, t1Lo, chHi, chLo);
			[t1Hi, t1Lo] = add64(t1Hi, t1Lo, K_HI[i], K_LO[i]);
			[t1Hi, t1Lo] = add64(t1Hi, t1Lo, wHi[i], wLo[i]);

			const S0Hi = (rotr64Hi(aHi, aLo, 28) ^ rotr64Hi(aHi, aLo, 34) ^ rotr64Hi(aHi, aLo, 39)) >>> 0;
			const S0Lo = (rotr64Lo(aHi, aLo, 28) ^ rotr64Lo(aHi, aLo, 34) ^ rotr64Lo(aHi, aLo, 39)) >>> 0;
			const majHi = ((aHi & bHi) ^ (aHi & cHi) ^ (bHi & cHi)) >>> 0;
			const majLo = ((aLo & bLo) ^ (aLo & cLo) ^ (bLo & cLo)) >>> 0;
			const [t2Hi, t2Lo] = add64(S0Hi, S0Lo, majHi, majLo);

			hhHi = gHi; hhLo = gLo;
			gHi = fHi; gLo = fLo;
			fHi = eHi; fLo = eLo;
			[eHi, eLo] = add64(dHi, dLo, t1Hi, t1Lo);
			dHi = cHi; dLo = cLo;
			cHi = bHi; cLo = bLo;
			bHi = aHi; bLo = aLo;
			[aHi, aLo] = add64(t1Hi, t1Lo, t2Hi, t2Lo);
		}

		[hHi[0], hLo[0]] = add64(hHi[0], hLo[0], aHi, aLo);
		[hHi[1], hLo[1]] = add64(hHi[1], hLo[1], bHi, bLo);
		[hHi[2], hLo[2]] = add64(hHi[2], hLo[2], cHi, cLo);
		[hHi[3], hLo[3]] = add64(hHi[3], hLo[3], dHi, dLo);
		[hHi[4], hLo[4]] = add64(hHi[4], hLo[4], eHi, eLo);
		[hHi[5], hLo[5]] = add64(hHi[5], hLo[5], fHi, fLo);
		[hHi[6], hLo[6]] = add64(hHi[6], hLo[6], gHi, gLo);
		[hHi[7], hLo[7]] = add64(hHi[7], hLo[7], hhHi, hhLo);
	}

	const out = new Uint8Array(64);
	const outView = new DataView(out.buffer);
	for (let i = 0; i < 8; i++) {
		outView.setUint32(i * 8, hHi[i], false);
		outView.setUint32(i * 8 + 4, hLo[i], false);
	}
	return out;
}
