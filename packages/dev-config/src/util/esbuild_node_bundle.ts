import { readFileSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { basename, dirname, extname, resolve } from 'node:path';
import { build, type Message, type Metafile } from 'esbuild';
import { isUnbundlable } from './bundle_externals.ts';
import { latin1Comments } from './latin1_comments.ts';

/** The package name for a bare import specifier (`react-dom/server` → `react-dom`). */
function packageNameOf(specifier: string): string {
  return specifier.startsWith('@') ? specifier.split('/', 2).join('/') : specifier.split('/', 1)[0];
}

const NODE_BUILTINS = new Set(builtinModules);

function isNodeBuiltin(specifier: string): boolean {
  return specifier.startsWith('node:') || NODE_BUILTINS.has(packageNameOf(specifier));
}

/** Returns bare package names left external in an esbuild metafile. */
export function externalPackages(metafile: Metafile): Set<string> {
  const names = new Set<string>();
  for (const output of Object.values(metafile.outputs)) {
    for (const { external, path } of output.imports) {
      if (!external || isNodeBuiltin(path) || path.startsWith('.') || path.startsWith('/')) {
        continue;
      }
      names.add(packageNameOf(path));
    }
  }
  return names;
}

const REQUIRE_SHIM_BANNER =
  "import { createRequire as __noemataCreateRequire } from 'node:module'; " +
  'const require = __noemataCreateRequire(import.meta.url);';

export interface BuildNodeBundleOptions {
  readonly entryPoint: string;
  /** Entry output path. Shared chunks and WASM sidecars use the same directory. */
  readonly outfile: string;
  readonly define?: Readonly<Record<string, string>>;
  /** Prepend a `#!/usr/bin/env node` shebang to make the entry directly executable. */
  readonly shebang?: boolean;
  /** Emits dynamic-import subgraphs as sibling chunks. Package the full output directory when enabled. */
  readonly splitting?: boolean;
}

/** Subdirectory used for split-build chunks. */
export const CHUNK_DIR = 'chunks';

/**
 * Bundles a Node entry as Node 24 ESM with source maps and a `createRequire` shim,
 * with only Latin-1 characters in comments (see {@link latin1Comments}).
 * Returns the esbuild metafile.
 */
export async function buildNodeBundle(options: BuildNodeBundleOptions): Promise<Metafile> {
  const { entryPoint, outfile, define, shebang = false, splitting = false } = options;
  // esbuild requires `outdir` when splitting is enabled.
  const extension = extname(outfile);
  const result = await build({
    entryPoints: { [basename(outfile, extension)]: entryPoint },
    outdir: dirname(outfile),
    outExtension: { '.js': extension },
    splitting,
    chunkNames: `${CHUNK_DIR}/[name]-[hash]`,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    // Compact emitted syntax while preserving names for stack traces and source-map debugging.
    minifySyntax: true,
    // Prefer ESM entries so esbuild can follow imports in legacy packages without `exports` maps.
    mainFields: ['module', 'main'],
    sourcemap: true,
    metafile: true,
    logLevel: 'info',
    define,
    plugins: [
      {
        name: 'externalize-packages',
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /^[^./]/ }, (args) => {
            const name = packageNameOf(args.path);
            if (name.startsWith('@noemata/')) {
              return null;
            }
            return isUnbundlable(name) ? { path: args.path, external: true } : null;
          });
        },
      },
    ],
    banner: {
      js: shebang ? `#!/usr/bin/env node\n${REQUIRE_SHIM_BANNER}` : REQUIRE_SHIM_BANNER,
    },
  });
  assertNoIndirectRequires(result.warnings);
  for (const script of outputScripts(result.metafile, process.cwd())) {
    const source = readFileSync(script, 'utf8');
    const rewritten = latin1Comments(source);
    if (rewritten !== source) {
      writeFileSync(script, rewritten);
    }
  }
  return result.metafile;
}

/** Throws when esbuild reports indirect `require` calls that cannot resolve from the bundle. */
function assertNoIndirectRequires(warnings: readonly Message[]): void {
  const indirect = warnings.filter((warning) => warning.id === 'indirect-require');
  if (indirect.length === 0) {
    return;
  }
  throw new Error(
    `The bundle contains ${indirect.length} unresolvable \`require\` call(s), which throw at runtime:\n` +
      indirect.map((warning) => `  - ${warning.location?.file ?? warning.text}`).join('\n') +
      '\nEither the package needs to resolve to its ESM build, or it must be added to ' +
      '`UNBUNDLABLE_PACKAGES` (packages/dev-config/src/util/bundle_externals.ts).',
  );
}

/** Returns emitted JavaScript files, including split chunks. */
export function outputScripts(metafile: Pick<Metafile, 'outputs'>, cwd: string): string[] {
  return Object.keys(metafile.outputs)
    .filter((output) => /\.[cm]?js$/.test(output))
    .map((output) => resolve(cwd, output));
}

/** Throws when a script lands outside the entry path or {@link CHUNK_DIR}. */
export function assertPublishableLayout(
  metafile: Pick<Metafile, 'outputs'>,
  { cwd, outfile, app }: { cwd: string; outfile: string; app: string },
): void {
  const entry = resolve(cwd, outfile);
  const chunkDir = resolve(dirname(entry), CHUNK_DIR);
  const stray = outputScripts(metafile, cwd).filter(
    (script) => script !== entry && !script.startsWith(`${chunkDir}/`),
  );
  if (stray.length === 0) {
    return;
  }
  throw new Error(
    `The ${app} bundle emitted ${stray.length} script(s) outside its entry and \`${CHUNK_DIR}/\`:\n` +
      stray.map((script) => `  - ${script}`).join('\n') +
      `\nThese scripts fall outside the published \`files\` list (${basename(entry)} and \`${CHUNK_DIR}/\`). ` +
      'Restore `chunkNames`, or widen `files` to match the new layout.',
  );
}

/** The subset of a `package.json` that signals a package is a native addon. */
export interface NativeAddonManifest {
  readonly gypfile?: boolean;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
}

/**
 * A platform-specific prebuilt-binary sub-package, named `<base>-<os>[-<arch>…]`
 * (e.g. `@parcel/watcher-darwin-arm64`, `@parcel/watcher-linux-x64-glibc`). The
 * modern prebuild convention declares one per platform as an optional dependency.
 */
const PLATFORM_PACKAGE = /-(darwin|linux|win32|freebsd|openbsd|netbsd|android|sunos|aix)(?:-|$)/;

/** Detects native addons from a `gypfile` or platform-specific optional dependencies. */
export function isNativeAddonPackage(manifest: NativeAddonManifest): boolean {
  if (manifest.gypfile === true) {
    return true;
  }
  return Object.keys(manifest.optionalDependencies ?? {}).some((name) =>
    PLATFORM_PACKAGE.test(name),
  );
}

/** Finds inlined native addons. */
export function inlinedNativeAddons(
  metafile: Pick<Metafile, 'inputs'>,
  { cwd }: { cwd: string },
): string[] {
  const packageDirs = new Map<string, string>();
  for (const { name, dir } of inlinedInputs(metafile, { cwd })) {
    packageDirs.set(name, dir);
  }
  const addons: string[] = [];
  for (const [name, dir] of packageDirs) {
    let manifest: NativeAddonManifest;
    try {
      manifest = JSON.parse(
        readFileSync(resolve(dir, 'package.json'), 'utf8'),
      ) as NativeAddonManifest;
    } catch {
      continue;
    }
    if (isNativeAddonPackage(manifest)) {
      addons.push(name);
    }
  }
  return addons.sort();
}

/** One third-party source file that a bundle inlined, with its owning package. */
interface InlinedInput {
  /** Bare package name, e.g. `pino` or `@parcel/watcher`. */
  readonly name: string;
  /** Absolute path of the package's root directory. */
  readonly dir: string;
  /** Absolute path of the inlined source file. */
  readonly file: string;
}

/** Returns inlined third-party source files with their package names and paths. */
function inlinedInputs(
  metafile: Pick<Metafile, 'inputs'>,
  { cwd }: { cwd: string },
): InlinedInput[] {
  const segment = '/node_modules/';
  const inputs: InlinedInput[] = [];
  for (const input of Object.keys(metafile.inputs)) {
    const absolute = resolve(cwd, input);
    const lastNodeModules = absolute.lastIndexOf(segment);
    if (lastNodeModules === -1) {
      continue;
    }
    const tail = absolute.slice(lastNodeModules + segment.length).split('/');
    const name = tail[0].startsWith('@') ? `${tail[0]}/${tail[1]}` : tail[0];
    if (name.startsWith('@noemata/')) {
      continue;
    }
    inputs.push({
      name,
      dir: absolute.slice(0, lastNodeModules + segment.length) + name,
      file: absolute,
    });
  }
  return inputs;
}

/** Matches free `__dirname` and `__filename` identifiers. */
const CJS_PATH_GLOBAL = /(?<![\w$.])(?:__dirname|__filename)(?![\w$])/;

/** Finds inlined packages that use CommonJS path globals in emitted JavaScript, including split chunks. */
export function inlinedDirnameDependents(
  metafile: Pick<Metafile, 'inputs' | 'outputs'>,
  { cwd }: { cwd: string },
): string[] {
  const emitted = outputScripts(metafile, cwd);
  if (!emitted.some((file) => CJS_PATH_GLOBAL.test(readFileSync(file, 'utf8')))) {
    return [];
  }
  const names = new Set<string>();
  for (const { name, file } of inlinedInputs(metafile, { cwd })) {
    if (names.has(name)) {
      continue;
    }
    let source: string;
    try {
      source = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    if (CJS_PATH_GLOBAL.test(source)) {
      names.add(name);
    }
  }
  return [...names].sort();
}

/** Throws when a bundle inlines a native addon or a package that uses CommonJS path globals. */
export function assertBundleIsLoadable(
  metafile: Pick<Metafile, 'inputs' | 'outputs'>,
  { cwd, app }: { cwd: string; app: string },
): void {
  const hostile = [
    ...inlinedNativeAddons(metafile, { cwd }).map((name) => ({
      name,
      why: 'native addon — its platform `.node` binary cannot load from inside a bundle',
    })),
    ...inlinedDirnameDependents(metafile, { cwd }).map((name) => ({
      name,
      why: 'references `__dirname`/`__filename`, which do not exist in an ES module',
    })),
  ];
  if (hostile.length === 0) {
    return;
  }
  throw new Error(
    `The ${app} bundle inlined ${hostile.length} package(s) that cannot be bundled:\n` +
      hostile.map(({ name, why }) => `  - ${name}: ${why}`).join('\n') +
      '\nAdd each to `UNBUNDLABLE_PACKAGES` (packages/dev-config/src/util/bundle_externals.ts) ' +
      'with the reason, declare it in that app\'s package.json "dependencies" (use "catalog:") ' +
      'so Node can resolve it. List it in knip.json "ignoreDependencies" to prevent pruning.',
  );
}
