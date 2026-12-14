/**
 * Public barrel for v0.1.8 browser-safe package manifest assembly, verification,
 * and deterministic ZIP carrier helpers.
 *
 * Guaranteed browser-safe (zero Node builtins, zero Obsidian runtime imports).
 */

export * from './inventory';
export * from './verifier';
export * from './archive';
export * from './classify-artifact';
