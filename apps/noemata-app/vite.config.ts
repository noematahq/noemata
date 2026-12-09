import path, { resolve } from 'node:path';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig, searchForWorkspaceRoot } from 'vite';
import ViteReact from '@vitejs/plugin-react-swc';
import babel from '@rolldown/plugin-babel';
import ViteFastify from '@fastify/vite/plugin';
import { compressAssets } from './compress_assets.ts';
import { RUNTIME_CACHING } from './service_worker_caching.ts';

const rootDir = import.meta.dirname;

const workspaceRoot = searchForWorkspaceRoot(rootDir);

/**
 * pnpm resolves some runtime-fetched dependencies (e.g. `@fontsource` font
 * files) through its global content-addressable store, which lives outside the
 * repo. Vite's dev server only serves files under `server.fs.allow`, so derive
 * the store root from a store-resident font file and allow it.
 *
 * Resolution is anchored at `packages/ui` (where the fonts are declared, since
 * pnpm does not hoist them into the app) and uses the `files/*` subpath that the
 * browser actually requests. Returns `undefined` on any failure (e.g. a hoisted
 * install where the file is already under the workspace root), leaving the dev
 * server to start regardless.
 */
function pnpmStoreRoot(): string | undefined {
  try {
    const require = createRequire(path.join(workspaceRoot, 'packages/ui/'));
    const real = realpathSync(
      require.resolve('@fontsource/google-sans-code/files/google-sans-code-math-400-normal.woff2'),
    );
    const marker = `${path.sep}store${path.sep}`;
    const index = real.indexOf(marker);
    return index === -1 ? undefined : real.slice(0, index + marker.length - 1);
  } catch {
    return undefined;
  }
}

const fsAllow = [workspaceRoot, pnpmStoreRoot()].filter(
  (entry): entry is string => entry !== undefined,
);

// TODO: client sourcemaps. Two things block them today, both verified:
//  1. `build.sourcemap` is silently discarded — `@fastify/vite` merges its own
//     client-environment defaults (which pin `sourcemap` to dev-only) over the
//     top-level build options. `environments: { client: { build: { sourcemap } } }`
//     is what takes.
//  2. `vendorApp()` in `apps/noemata-cli/build_cli.ts` strips `.map` from the
//     vendored UI while the chunks keep their `//# sourceMappingURL`, so every
//     map 404s from the tarball. Its filter also matches only the bare `.map`,
//     so the `.map.br`/`.map.gz` siblings — nearly all of the bytes — ship
//     anyway: the cost without the benefit.
// Wants to be opt-in either way: maps take the client build from 29 MB to 87 MB
// and the distributable from 69 MB to 145 MB.
export default defineConfig({
  root: resolve(rootDir, 'src/browser'),
  resolve: {
    alias: {
      // `handlebars` (the @expr/handlebars compiler) bundles `require('source-map')`
      // for codegen source maps it never produces in-browser. Stub it out; the
      // compiler falls back to its built-in SourceNode. See empty_module.ts.
      'source-map': resolve(rootDir, 'empty_module.ts'),
    },
  },
  server: {
    fs: {
      allow: fsAllow,
    },
  },
  build: {
    emptyOutDir: true,
    outDir: resolve(rootDir, '.build'),
    target: 'esnext',
    rollupOptions: {
      output: {
        // The entry-aware groups below split the module graph by entry-set, which
        // can place mutually-importing modules in different chunks. A chunk cycle
        // executes one chunk's whole body before the other, so top-level code can
        // observe a not-yet-initialized import — a production-only crash (e.g.
        // `createStructuredQuerySchema` reading an undefined `QUERY_JOIN_TAGS`).
        // The cure is to keep each import cycle inside a single chunk, where
        // rolldown orders modules correctly: the `workspace` and `rxjs` groups
        // below pin the two cyclic regions. (`output.strictExecutionOrder` would
        // fix ordering generally, but its async init wrappers deadlock on the
        // frames schema cycle once any top-level await is involved: cycle
        // members await each other's init promises forever.)
        // Guarded by `verify_chunk_execution.ts` (the `build:client` post-step).
        codeSplitting: {
          groups: [
            {
              // All workspace `packages/*` code in one chunk. The frames
              // block↔expression schema union is one large import cycle; sliced
              // across entry-aware chunks it produces chunk cycles. Workspace
              // packages import only each other and npm code — never app code —
              // so this chunk cannot be part of a chunk cycle. Heavy per-block
              // UI stays lazy: block components live in `src/browser` and reach
              // these modules one-way.
              name: 'workspace',
              test: (id: string) => !id.includes('node_modules') && /[\\/]packages[\\/]/.test(id),
              priority: 2,
            },
            {
              // rxjs is internally cyclic; split across entry-aware vendor
              // chunks it crashed with `Class extends value undefined` when a
              // chunk cycle executed the wrong half first.
              name: 'rxjs',
              test: /node_modules[\\/](?:rxjs|tslib)[\\/]/,
              priority: 3,
            },
            {
              // React + emotion + Chakra form one tightly-coupled runtime: Chakra's
              // styled factory dereferences emotion (`tag.__emotion_real`) and its
              // component modules call `chakra(...)`/`withProvider(...)` at module-eval
              // time. Left to the `entriesAware` vendor group below, that runtime gets
              // fragmented across per-entry subchunks whose eval order isn't
              // guaranteed, so a consumer can observe an as-yet-undefined import. In
              // production (where Chakra's friendly dev guard is stripped) that surfaces
              // as `Cannot read properties of undefined (reading '__emotion_real')`.
              // Keep it in one deterministic, non-split chunk. `next-themes`
              // rides along: it is tiny and needed at boot (the theme provider).
              name: 'react-vendor',
              test: /node_modules[\\/](?:@emotion|@chakra-ui|react|react-dom|scheduler|use-sync-external-store|next-themes)[\\/]/,
              priority: 3,
            },
            {
              // Vite's synthetic module-preload helper (`\0vite/preload-helper.js`,
              // the `__vitePreload` wrapper behind every dynamic `import()`) is
              // imported by the eager entry and by every async boundary alike —
              // pin it to its own tiny deterministic chunk so no grouping
              // decision can fold it into a heavyweight neighbor.
              name: 'preload-helper',
              // Matches Vite's virtual id `\0vite/preload-helper.js`; the `vite/`
              // segment keeps it from catching an unrelated `*-preload-helper`.
              test: /vite[\\/]preload-helper/,
              priority: 4,
            },
            {
              name: 'lodash',
              test: /node_modules[\\/]lodash/,
              priority: 2,
            },
            // Merging joins subgroups with different entry sets. Larger vendor
            // thresholds can pull lazy dependencies into the initial load and
            // produce chunk cycles; verify_chunk_execution guards the result.
            {
              name: 'vendor',
              test: /node_modules/,
              priority: 1,
              entriesAware: true,
              entriesAwareMergeThreshold: 1024,
            },
            {
              name: 'app',
              entriesAware: true,
              // Merging different entry sets creates a cycle between the entry,
              // client context, and agent attachment hooks.
              entriesAwareMergeThreshold: 0,
            },
          ],
        },
        // Keep index.html at a single `<script type="module">`.
        //
        // Vite inlines an entry chunk whose body is nothing but side-effect
        // imports: instead of one script tag plus `modulepreload` links, it
        // emits one script tag per imported chunk. The groups above hoist every
        // module out of the entry, so it is always inlined — 40+ script tags,
        // i.e. 40+ independent module graph roots. Safari mis-evaluates that
        // shape: while one root is suspended on a top-level await, it runs the
        // later roots' bodies anyway, and those observe imports from the
        // suspended chunk as
        // still-uninitialized — a production-only `undefined is not an object
        // (evaluating 't.subnames')` where `frame_url.ts` reads
        // `timerangeStateCodec.subnames`. Chromium and Firefox defer the
        // dependents per spec. One root restores that order everywhere, because
        // within a single graph an async dependency is awaited before any
        // dependent body runs.
        //
        // Any statement is enough to make Vite's `isEntirelyImport` heuristic
        // false; `verify_chunk_execution.ts` asserts the emitted HTML really
        // does carry one module script, so a Vite change that defeats this
        // fails the build rather than Safari.
        footer: (chunk) =>
          chunk.isEntry && chunk.facadeModuleId?.endsWith('.html') ? 'export{};' : '',
      },
    },
  },
  cacheDir: '.cache',
  worker: { format: 'es' },
  plugins: [
    ViteFastify({ spa: true }),
    ViteReact({
      disableOxcRecommendation: true,
    }),
    babel({
      include: /\.[jt]sx?$/,
      exclude: [/node_modules/, /packages\/frames\/src\/shared\//],
      plugins: ['babel-plugin-react-compiler'],
    }),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: false,
      pwaAssets: {
        disabled: false,
        config: path.resolve(rootDir, 'pwa_assets.config.ts'),
      },
      manifest: {
        name: 'noemata-app',
        short_name: 'noemata-app',
        description: 'noemata-app',
        theme_color: '#ffffff',
      },
      // Emit `crossorigin="use-credentials"` on `<link rel="manifest">`. Browsers
      // otherwise fetch the manifest without cookies, so behind an authenticating
      // proxy (e.g. Cloudflare Access) it is redirected to the login origin and the
      // response is blocked by CORS.
      useCredentials: true,
      workbox: {
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        // Precache only the small, stable PWA shell (install/favicon icons, ~70 kB)
        // so an installed app has them offline. Everything else — the hashed JS/CSS
        // chunks, which are mostly lazy (graph engine, plotting libs, the full icon
        // set) and would pull ~5 MB on install — is cached on first use instead (see
        // the `assets` runtime rule below). The pattern is root-only, so it excludes
        // `assets/**` chunks and the data-injected `index.html`.
        //
        // `manifest.webmanifest` is deliberately NOT globbed: vite-plugin-pwa already
        // injects it into the precache manifest, so globbing it too adds a second entry
        // for the same URL with a different revision. Workbox then throws
        // `add-to-cache-list-conflicting-entries` from `precacheAndRoute`, which aborts
        // SW setup *after* `clientsClaim()` but *before* any `registerRoute()` — leaving
        // an active, controlling worker that silently caches nothing at all.
        globPatterns: ['*.{ico,png,svg}'],
        navigateFallback: undefined,
        runtimeCaching: RUNTIME_CACHING,
      },
      devOptions: {
        enabled: false,
        navigateFallback: 'index.html',
        suppressWarnings: true,
        type: 'module',
      },
    }),
    compressAssets(),
  ],
});
