/**
 * Compile-time build flags defined by `esbuild.config.mjs`.
 *
 * In production builds (`bun run build`), esbuild replaces `__DEBUG__` with
 * `false` and strips dead branches (`minifySyntax: true`). Outside esbuild
 * (Jest, CLI, Bun), always check `typeof __DEBUG__ !== 'undefined' ? __DEBUG__ : true`.
 */
declare const __DEBUG__: boolean;
