import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path, { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Metafile } from 'esbuild';
import {
  assertBundleIsLoadable,
  assertPublishableLayout,
  buildNodeBundle,
  CHUNK_DIR,
  externalPackages,
  outputScripts,
} from '@noemata/dev-config/util/esbuild_node_bundle.ts';
import { SERVER_BUILD_META } from '@noemata/noemata-app/server/build_paths.ts';
import { installedScopeSiblings } from '@noemata/dev-config/util/installed_scope_siblings.ts';
import { readCatalog } from '@noemata/dev-config/util/read_catalog.ts';
import { parseIntegrationPackage } from '@noemata/integration-sdk';
import { copyIntegrationAssets } from '@noemata/integrations/build_dist.ts';
import { DEMO_PACKAGE } from './src/demo/package_dir.ts';
import { VENDORED_PACKAGE } from './src/integrations/vendored.ts';

/**
 * Builds the publishable `noemata` package into `apps/noemata-cli/.build/dist/`.
 *
 * The published package is a single, self-contained tarball:
 * - `main.js` — the CLI bundled to JS, with the workspace source and its whole
 *   third-party tree inlined except the few packages that cannot survive
 *   bundling (`UNBUNDLABLE_PACKAGES`), which stay external and become the
 *   generated manifest's runtime `dependencies`.
 * - `vendor/app/.build/` — the prebuilt Noemata UI: the app's esbuild server
 *   bundle plus the Vite client assets. `noemata compose up --prod` spawns the server
 *   bundle as a child `node` process and `tryResolveProdServerEntry` finds it
 *   here (see `src/services/noemata/start.ts`).
 * - a generated `package.json` whose `dependencies` are every npm package the
 *   bundles leave external, pinned to the pnpm catalog versions.
 *
 * Run via `pnpm --filter noemata build:dist` (or `pnpm cli:dist`), which first builds the app
 * (`pnpm --filter @noemata/noemata-app build`) so its `.build` tree — and the
 * server bundle's esbuild metafile — exist before this script reads them.
 * Publishing runs `build:release` instead, which passes `--release` here and to the
 * tray build, so the package must contain a notarized tray app.
 */

const rootDir = import.meta.dirname;
const repoRoot = resolve(rootDir, '../..');
const appDir = resolve(repoRoot, 'apps/noemata-app');
const appBuildDir = resolve(appDir, '.build');
const appServerMeta = resolve(appDir, SERVER_BUILD_META);
const outDir = resolve(rootDir, '.build/dist');

/**
 * Packages resolved at runtime by name through `createRequire(...).resolve()`,
 * which esbuild cannot see as static imports (the specifier is a method-call
 * argument), so they never appear in a metafile and must be listed explicitly:
 * - `pino-pretty`: pino loads it in a worker thread by absolute path. See
 *   `packages/telemetry/src/server/logging/server_logger_provider.ts`.
 */
const RUNTIME_RESOLVED_DEPS = ['pino-pretty'];

/**
 * External packages whose same-scope dependencies the published manifest pins
 * to the versions installed here. `@earendil-works/pi-coding-agent` declares
 * its sibling packages with caret ranges, and a sibling release newer than the
 * agent fails at import (`pi-codemode@1.8.0` lacks an export that
 * `pi-coding-agent@1.1.0` reads). npm resolves those ranges to the pinned
 * versions.
 */
const SIBLING_PINNED_DEPS = ['@earendil-works/pi-coding-agent'];

/**
 * Repository-root files every published tarball carries: the bundles inline
 * third-party packages, whose licenses require their notices to ship with them.
 */
const LICENSE_FILES = ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES'] as const;

interface PackageJSON {
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly author?: string;
  readonly license?: string;
  readonly homepage?: string;
  readonly repository?: Readonly<Record<string, string>>;
  readonly bugs?: string;
  readonly engines?: Readonly<Record<string, string>>;
}

function readPackageJSON(path: string): PackageJSON {
  return JSON.parse(readFileSync(path, 'utf8')) as PackageJSON;
}

function readMetafile(path: string): Metafile {
  return JSON.parse(readFileSync(path, 'utf8')) as Metafile;
}

/** The pnpm catalog (`pnpm-workspace.yaml`) — the repo's dependency-version source of truth. */

/**
 * Copy the shipped integrations package's assets into
 * `outDir/integrations/<package name>`, where the bundled CLI resolves the
 * package directory (`src/integrations/package_dir.ts`); the code itself is
 * bundled through the static imports in `src/integrations/vendored.ts`.
 * Without this the published CLI ships no integration content.
 */
function copyShippedIntegrations(): void {
  const packageJsonPath = fileURLToPath(import.meta.resolve(`${VENDORED_PACKAGE}/package.json`));
  const target = join(outDir, 'integrations', VENDORED_PACKAGE);
  const pkg = parseIntegrationPackage(JSON.parse(readFileSync(packageJsonPath, 'utf8')));
  cpSync(packageJsonPath, join(target, 'package.json'));
  copyIntegrationAssets(pkg, path.dirname(packageJsonPath), target);
}

/**
 * Copy the `@noemata/demo` package's data (`package.json`, `k8s/`, `shop/`,
 * `frames/`) into `outDir/integrations/@noemata/demo`, where
 * `resolveVendoredPackageDir` finds it; `noemata demo` applies the overlay and
 * the rendered shop from there.
 */
function copyDemoPackage(): void {
  const packageJsonPath = fileURLToPath(import.meta.resolve(`${DEMO_PACKAGE}/package.json`));
  const source = path.dirname(packageJsonPath);
  const target = join(outDir, 'integrations', DEMO_PACKAGE);
  cpSync(packageJsonPath, join(target, 'package.json'));
  for (const dir of ['k8s', 'shop', 'frames'] as const) {
    cpSync(join(source, dir), join(target, dir), { recursive: true });
  }
}

/**
 * Copy the macOS tray app into the CLI bundle. A build on another platform
 * omits the app, so `noemata tray install` reports that it is missing. With
 * `--release`, the build fails on another platform or when Gatekeeper doesn't
 * accept the app as notarized.
 */
function vendorTrayApp(release: boolean): void {
  if (process.platform !== 'darwin') {
    if (release) {
      throw new Error(
        'A release build must run on macOS, because the package includes the tray app.',
      );
    }
    process.stdout.write('Not on macOS: the package does not include the tray app.\n');
    return;
  }
  const source = resolve(repoRoot, 'apps/tray/.build/Noemata.app');
  if (!existsSync(source)) {
    throw new Error(
      `Tray app not found at ${source}. Run \`pnpm --filter @noemata/tray build:app\` first.`,
    );
  }
  const target = join(outDir, 'vendor/tray/Noemata.app');
  cpSync(source, target, { recursive: true, verbatimSymlinks: true });
  if (release) {
    assertNotarized(target);
  }
}

/** Fail unless Gatekeeper accepts {@link app} as a notarized Developer ID app with a stapled ticket. */
function assertNotarized(app: string): void {
  const assessment = spawnSync('spctl', ['--assess', '--type', 'execute', '-vv', app], {
    encoding: 'utf8',
  });
  const stapled = spawnSync('xcrun', ['stapler', 'validate', app], { encoding: 'utf8' });
  if (
    assessment.status !== 0 ||
    !assessment.stderr.includes('source=Notarized Developer ID') ||
    stapled.status !== 0
  ) {
    throw new Error(
      `The tray app at ${app} is not notarized.\n${assessment.stderr}${stapled.stdout}${stapled.stderr}`,
    );
  }
}

/** The identifier the `define` below substitutes; see {@link assertVersionEmbedded}. */
const VERSION_DEFINE = '__NOEMATA_CLI_VERSION__';
/** The SDK version the bundle checks integration packages' peer ranges against. */
const SDK_VERSION_DEFINE = '__NOEMATA_SDK_VERSION__';
/** Git commit SHA embedded at build time for `noemata.build.id`. */
const BUILD_ID_DEFINE = '__NOEMATA_BUILD_ID__';
const sdkVersion = readPackageJSON(
  resolve(repoRoot, 'packages/integration-sdk/package.json'),
).version;

/**
 * Fail the build if the version `define` didn't apply. esbuild substitutes the
 * identifier wherever it appears, so surviving it means the bundle carries none
 * of `published_bundle.ts`'s answers: `getCliVersion()` would read a
 * `package.json` that isn't there, and — because `IS_PUBLISHED_BUNDLE` would be
 * `false` — an install placed inside a Noemata checkout would resolve dev mode.
 * Nothing else catches this, since no check executes the bundle (its runtime
 * dependencies aren't installed beside it).
 *
 * Scans every emitted script: the build splits, so `version.ts` is as likely to
 * be hoisted into a shared chunk as to sit in the entry.
 */
function assertVersionEmbedded(metafile: Metafile, version: string): void {
  const scripts = outputScripts(metafile, process.cwd()).map((file) => readFileSync(file, 'utf8'));
  if (scripts.some((source) => source.includes(VERSION_DEFINE))) {
    throw new Error(
      `CLI bundle still references \`${VERSION_DEFINE}\`: the esbuild \`define\` did not apply.`,
    );
  }
  if (!scripts.some((source) => source.includes(JSON.stringify(version)))) {
    throw new Error(`CLI bundle does not embed version ${version}.`);
  }
}

/**
 * Bundle the CLI entry into `outDir/main.js` (plus `outDir/chunks/`) and return
 * its esbuild metafile.
 *
 * `splitting` is what makes `main.ts`'s per-command `await import()` boundaries
 * real. Inlined, every invocation evaluated the whole command surface; split,
 * the entry is a few KB of dispatch and a run loads only the command it takes —
 * `noemata --version` drops from 142 MB to 48 MB of peak RSS, a hair above bare
 * `node -e ''`.
 */
async function bundleCli(version: string): Promise<Metafile> {
  const outfile = join(outDir, 'main.js');
  const buildId = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const metafile = await buildNodeBundle({
    entryPoint: fileURLToPath(new URL('./src/main.ts', import.meta.url)),
    outfile,
    // Embed the version so `getCliVersion()` needs no runtime manifest read,
    // and so `published_bundle.ts` can tell an install from the source tree.
    define: {
      [VERSION_DEFINE]: JSON.stringify(version),
      [SDK_VERSION_DEFINE]: JSON.stringify(sdkVersion),
      [BUILD_ID_DEFINE]: JSON.stringify(buildId),
    },
    shebang: true,
    splitting: true,
  });
  assertBundleIsLoadable(metafile, { cwd: process.cwd(), app: 'CLI' });
  assertPublishableLayout(metafile, { cwd: process.cwd(), outfile, app: 'CLI' });
  assertVersionEmbedded(metafile, version);
  // Make the bundled entry directly executable (npm also sets this on the bin
  // symlink, but this keeps `./main.js` runnable straight from the tarball).
  chmodSync(outfile, 0o755);
  return metafile;
}

/**
 * Vendor the prebuilt UI under `outDir/vendor/app/`, preserving the layout
 * `NOEMATA_UI_ROOT_DIR` expects (`.build/server` beside `.build/client`).
 *
 * Drops what only the build needs: sourcemaps, the esbuild metafile, and
 * `vite.config.json` — the cached Vite config that only `@fastify/vite` read,
 * which the production server no longer uses.
 */
function vendorApp(): void {
  const excluded = ['.map', '/meta.json', '/vite.config.json'];
  cpSync(appBuildDir, join(outDir, 'vendor/app/.build'), {
    recursive: true,
    filter: (src) => !excluded.some((suffix) => src.endsWith(suffix)),
  });
}

/**
 * The runtime `dependencies` for the published package: every npm package the
 * CLI and server bundles leave external, plus the runtime-resolved ones, each
 * pinned to its pnpm catalog version, and the installed versions of the
 * `SIBLING_PINNED_DEPS` siblings. Throws if a dependency is not catalogued.
 */
function resolveRuntimeDependencies(cliMeta: Metafile, appMeta: Metafile): Record<string, string> {
  const catalog = readCatalog(repoRoot);
  const names = new Set([
    ...externalPackages(cliMeta),
    ...externalPackages(appMeta),
    ...RUNTIME_RESOLVED_DEPS,
  ]);
  const catalogued = [...names].map((name): [string, string] => {
    const version = catalog[name];
    if (version === undefined) {
      throw new Error(
        `Runtime dependency \`${name}\` has no entry in the pnpm catalog ` +
          `(pnpm-workspace.yaml); add it so the published version stays pinned.`,
      );
    }
    return [name, version];
  });
  const siblings = SIBLING_PINNED_DEPS.filter((name) => names.has(name)).flatMap((name) =>
    Object.entries(installedScopeSiblings(name, appDir)),
  );
  // A catalogued version wins over the installed version of the same package.
  return Object.fromEntries([...siblings, ...catalogued].sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * The published `package.json`. Identity/runtime metadata is inherited from the
 * source manifest (single source of truth); only what differs for the artifact
 * is overridden — the bin/files point at the bundled output, and
 * workspace/dev dependencies and scripts give way to the resolved runtime deps.
 */
function buildPublishManifest(cliPkg: PackageJSON, dependencies: Record<string, string>) {
  return {
    name: cliPkg.name,
    version: cliPkg.version,
    description: cliPkg.description,
    author: cliPkg.author,
    license: cliPkg.license,
    homepage: cliPkg.homepage,
    repository: cliPkg.repository,
    bugs: cliPkg.bugs,
    type: 'module',
    engines: cliPkg.engines,
    bin: { noemata: './main.js' },
    // `chunks` is the split CLI's lazily-imported command surface — dropping it
    // would leave `main.js` throwing on its first `import()`. `assertPublishableLayout`
    // fails the build if a script ever lands outside these two.
    files: [
      'main.js',
      'main.js.map',
      CHUNK_DIR,
      'vendor',
      'integrations',
      'README.md',
      ...LICENSE_FILES,
    ],
    dependencies,
  };
}

/** Write the generated `package.json` and copy the README and the license files into `outDir`. */
function writePublishOutputs(manifest: ReturnType<typeof buildPublishManifest>): void {
  writeFileSync(join(outDir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  cpSync(resolve(rootDir, 'README.md'), join(outDir, 'README.md'));
  for (const file of LICENSE_FILES) {
    cpSync(resolve(repoRoot, file), join(outDir, file));
  }
}

function logSummary(manifest: ReturnType<typeof buildPublishManifest>): void {
  const lines = [
    `Built publishable \`${manifest.name}@${manifest.version}\` in ${outDir}`,
    `Runtime dependencies (${Object.keys(manifest.dependencies).length}):`,
    ...Object.entries(manifest.dependencies).map(([name, range]) => `  ${name} ${range}`),
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

if (!existsSync(appServerMeta)) {
  throw new Error(
    `Noemata UI build not found at ${appBuildDir}. Run \`pnpm --filter @noemata/noemata-app build\` ` +
      'first (or use `pnpm cli:dist` / `pnpm --filter noemata build:dist`, which does it for you).',
  );
}

const cliPkg = readPackageJSON(resolve(rootDir, 'package.json'));

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const cliMeta = await bundleCli(cliPkg.version);
vendorApp();
vendorTrayApp(process.argv.includes('--release'));
copyShippedIntegrations();
copyDemoPackage();

const dependencies = resolveRuntimeDependencies(cliMeta, readMetafile(appServerMeta));
const manifest = buildPublishManifest(cliPkg, dependencies);
writePublishOutputs(manifest);
logSummary(manifest);
