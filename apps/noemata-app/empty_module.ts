/**
 * Empty module used as a browser-build alias target (see `vite.config.ts`).
 *
 * `handlebars` statically `require('source-map')` in its code generator to emit
 * compiled-template source maps — useless at runtime in the browser, but the
 * `require` is bundled regardless of the runtime guard around it (~26 kB). It's
 * wrapped in try/catch with a built-in `SourceNode` fallback, so resolving
 * `source-map` to this empty module is safe: Handlebars compiles templates the
 * same, just without source maps we never request.
 */
export {};
