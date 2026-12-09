import type { KnipConfig } from 'knip';
import workspaceInputs from './workspace_inputs.json' with { type: 'json' };

const config: KnipConfig = {
  $schema: 'https://unpkg.com/knip@6/schema.json',
  // Structural false positives that are consumed by tooling rather than
  // imported from source: nested ESLint flat configs, tsd type-level tests,
  // and the pnpm/Claude Code hook entry points.
  ignore: ['**/eslint.config.mjs', '**/*.test_d.ts', '.claude/hooks/**'],
  // Spawned external CLIs, not npm binaries.
  ignoreBinaries: ['brew', 'mkcert', 'openssl', 'gcloud', 'kubectl', 'helm'],
  // `prettier` is invoked as a CLI by prettier_check.mts, `typescript-native` by
  // type_check.mts, and `@playwright/mcp` is launched via .mcp.json — none is
  // imported from source.
  ignoreDependencies: ['prettier', 'typescript-native', '@playwright/mcp'],
  // Most packages expose `./src/*` wildcards, which makes each source file an
  // entry. Without this option, unused exports in entry files go unreported.
  includeEntryExports: true,
  // The packages build declarations, which need a named export for every type
  // an exported declaration's inferred type refers to.
  ignoreExportsUsedInFile: { interface: true, type: true },
  ignoreIssues: {
    // Declaration emit requires these types to be named through package entrypoints.
    'packages/cwd/src/shared/file_system/index.ts': ['types'],
    'packages/telemetry/src/shared/index.ts': ['types'],
    'packages/telemetry/src/shared/metrics/index.ts': ['types'],
    'packages/tinyschema/src/oats/index.ts': ['types'],
    // Generated from a pinned ClickHouse build; the generators emit the full catalog.
    'packages/clickhouse-sql/artifacts/*.ts': ['exports'],
    'packages/clickhouse/src/shared/db/clickhouse_functions/index.ts': ['exports'],
    // The PWA assets generator reads the config's default export.
    'apps/noemata-app/pwa_assets.config.ts': ['exports'],
    // Cloudflare Pages finds each function by its handler export name.
    'apps/website/functions/**/*.ts': ['exports'],
  },
  workspaces: {
    '.': {
      // ESLint and pnpm hooks import these workspaces by relative path from ignored files.
      ignoreDependencies: ['@noemata/dev-config', '@noemata/workspace'],
      // `test_run.mts` passes the two-pass configs with `-c`.
      vitest: { config: ['vitest.config.ts', 'vitest.*.config.ts'] },
    },
    'packages/clickhouse': {
      // Benchmarks run by hand (`node packages/clickhouse/scripts/bench_in_memory.ts`).
      entry: ['scripts/*.ts'],
    },
    // Published packages: their entry exports are public API.
    'packages/integration-sdk': { includeEntryExports: false },
    'packages/integration-docker': { includeEntryExports: false },
    'packages/integrations': { includeEntryExports: false },
    'packages/instrumentations/vitest': {
      includeEntryExports: false,
      // The reporter test runs these modules in a nested Vitest, which finds them by glob.
      ignore: ['src/fixtures/*.fixture.ts'],
    },
    'packages/demo': {
      // Shipped as data; `render` is run by hand after a chart or values change.
      includeEntryExports: false,
      entry: ['src/render_shop.ts'],
    },
    // The README documents the barrel as the package API.
    'packages/mimesis': { includeEntryExports: false },
    'packages/clickhouse-sql': {
      // The gate and corpus scripts are run by hand (`node --expose-gc scripts/measure.ts`),
      // which knip's script parser does not follow.
      entry: ['scripts/*.ts'],
    },
    'apps/dev-cli': {
      entry: ['src/**/*.ts', 'checks/*.mts'],
    },
    'projects/*': {
      // The development projects hold no source: their dependencies are the
      // integration packages the CLI resolves from their `node_modules` when it
      // loads integrations.
      ignoreDependencies: ['@noemata/integration-.*'],
    },
    'apps/noemata-app': {
      // Entry points (server `start.ts` + Vite `index.html` → `main.tsx`) are
      // auto-detected. `empty_module.ts` (source-map alias) and
      // `pwa_assets.config.ts` are referenced from vite.config.ts as strings,
      // which knip can't follow, so list them explicitly.
      entry: ['empty_module.ts', 'pwa_assets.config.ts'],
      // These are never imported from source: they are direct dependencies only
      // so the prod server bundle leaves them external — they are the
      // `UNBUNDLABLE_PACKAGES` it reaches (packages/dev-config/src/util/
      // bundle_externals.ts), and Node resolves them from this app's own
      // `node_modules`. Removing one builds a server that dies at startup;
      // `assertBundleIsLoadable` fails the build if that happens again. The
      // `@fontsource` woff2 is a deep asset import knip can't resolve.
      ignoreDependencies: [
        '@parcel/watcher',
        'pino',
        'pino-pretty',
        '@grpc/grpc-js',
        'sodium-native',
        '@anthropic-ai/claude-agent-sdk',
        '@earendil-works/pi-coding-agent',
      ],
    },
    'apps/website': {
      // `starlight.css` is referenced from astro.config.mjs `customCss`.
      entry: ['functions/**/*.ts', 'src/styles/starlight.css'],
    },
    'packages/watcher': {
      // These hook modules are loaded at runtime via `--import` in
      // process_reloader.ts, not imported from source.
      entry: ['src/init_hooks.ts', 'src/module_hook.ts'],
    },
    'packages/telemetry': {
      // `pino-pretty` is resolved at runtime via createRequire().resolve(),
      // not imported (see server_logger_provider.ts).
      ignoreDependencies: ['pino-pretty'],
    },
    'packages/dev-config': {
      entry: [
        'src/eslint/plugins/noemata/noemata_plugin.ts',
        'src/eslint/plugins/noemata/rules/*.ts',
        'src/vitest/*.ts',
      ],
      // `happy-dom` is referenced by name as the vitest browser environment.
      ignoreDependencies: ['happy-dom'],
    },
  },
  ignoreWorkspaces: [
    'packages/template-browser',
    'packages/template-mixed',
    'packages/template-node',
    'packages/template-shared',
  ],
};

export default ({
  strict,
  production,
}: {
  strict?: boolean;
  production?: boolean;
}): KnipConfig => ({
  ...config,
  includeEntryExports: strict || production ? false : config.includeEntryExports,
  ignore: [
    ...(config.ignore ?? []),
    ...(strict || production
      ? [
          '**/*.{test,test_d,stories}.*',
          '**/{testing,__mocks__,scripts,eslint,vitest}/**',
          '**/{vitest,test_setup}*.ts',
          '**/*{_test_,_fixtures.}*',
          'apps/*/*.{ts,tsx,mts,js,mjs}',
          'packages/*/*.{ts,tsx,mts,js,mjs}',
          'apps/dev-cli/checks/**',
          'dev-docs/**',
          ...workspaceInputs.development_sources,
        ]
      : []),
  ],
});
