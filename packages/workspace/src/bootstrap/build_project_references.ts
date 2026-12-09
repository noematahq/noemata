import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { format } from 'node:util';
import type { Logger } from '@noemata/telemetry/logger';
import { ROOT_DIR } from '../constants.ts';
import type { PnpmLockfile } from './types.ts';

async function readLockfileFromDisk(): Promise<PnpmLockfile> {
  // Dynamic import so .pnpmfile.mjs (which runs before deps are installed)
  // never eagerly resolves the yaml package.
  const { parse } = await import('yaml');
  const lockfilePath = path.join(ROOT_DIR, 'pnpm-lock.yaml');
  const raw = fs.readFileSync(lockfilePath, 'utf8');
  return parse(raw) as PnpmLockfile;
}

function readJsonFile(filePath: string) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeJsonFile(filePath: string, data: unknown): boolean {
  const content = `${JSON.stringify(data, null, 2)}\n`;
  const exists = fs.existsSync(filePath);
  if (exists && fs.readFileSync(filePath, 'utf8') === content) {
    return false;
  }

  // .pnpmfile.mjs loads this module before node_modules exists, so this
  // bootstrap write must use Node built-ins only — it cannot share
  // @noemata/std's writeFileSyncIfChanged. The permissions come from a `chmod`
  // because the process umask masks `open`'s mode argument.
  const mode = exists ? fs.statSync(filePath).mode & 0o7777 : undefined;
  const temporaryPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    fs.writeFileSync(temporaryPath, content, { encoding: 'utf8', flag: 'wx' });
    if (mode !== undefined) {
      fs.chmodSync(temporaryPath, mode);
    }
    fs.renameSync(temporaryPath, filePath);
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
  return true;
}

function normalizeRefPath(refPath: string): string {
  return refPath.replace(/\\/g, '/');
}

function toBuildRefPath(refPath: string): string {
  const normalized = normalizeRefPath(refPath);
  // Most of the repo references explicitly point at `tsconfig.json`.
  if (normalized.endsWith('/tsconfig.json'))
    return normalized.replace(/\/tsconfig\.json$/, '/tsconfig.build.json');
  if (normalized.endsWith('tsconfig.json'))
    return normalized.replace(/tsconfig\.json$/, 'tsconfig.build.json');
  return normalized;
}

function toPosixRelativePath(fromDir: string, toFile: string): string {
  const relPath = normalizeRefPath(path.relative(fromDir, toFile));
  if (relPath.startsWith('.')) {
    return relPath;
  }
  return `./${relPath}`;
}

function getWorkspaceDependencyPathsFromLockfile(importer: any, importerDir: string): string[] {
  const sections = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
  const results = new Set<string>();

  for (const section of sections) {
    const deps = importer?.[section];
    if (!deps || typeof deps !== 'object') continue;

    for (const dep of Object.values(deps)) {
      if (!dep || typeof dep !== 'object') continue;
      const version = (dep as { version?: unknown }).version;
      if (typeof version !== 'string') continue;
      if (!version.startsWith('link:')) continue;
      const relPath = version.replace(/^link:/, '');
      results.add(path.resolve(importerDir, relPath));
    }
  }

  return [...results];
}

function getWorkspacePackageMap(importers: string[]): Map<string, string> {
  const map = new Map<string, string>();

  for (const importer of importers) {
    if (importer === '.') continue;
    const importerDir = path.join(ROOT_DIR, importer);
    const packageJsonPath = path.join(importerDir, 'package.json');
    if (!fs.existsSync(packageJsonPath)) continue;

    const pkg = readJsonFile(packageJsonPath);
    if (pkg?.name && typeof pkg.name === 'string') {
      map.set(pkg.name, importerDir);
    }
  }

  return map;
}

/**
 * A workspace package can opt out of the shared `tsc -b` project-reference graph
 * by setting `"tsProjectReferences": false` in its package.json. This is for
 * packages with their own TypeScript toolchain — e.g. the Astro website, which
 * is type-checked by `astro check` (run on demand, not by `pnpm all`) and whose
 * `astro:*` virtual modules `tsc` cannot resolve. Opted-out packages get no generated `tsconfig.build.json` and
 * are never referenced by the root build config.
 */
function optsOutOfProjectReferences(importerDir: string): boolean {
  const packageJsonPath = path.join(importerDir, 'package.json');
  if (!fs.existsSync(packageJsonPath)) {
    return false;
  }
  const pkg = readJsonFile(packageJsonPath);
  return pkg?.tsProjectReferences === false;
}

function getWorkspaceDependencyDirsFromManifest(
  importerDir: string,
  workspaceMap: Map<string, string>,
): string[] {
  const packageJsonPath = path.join(importerDir, 'package.json');
  if (!fs.existsSync(packageJsonPath)) return [];

  const pkg = readJsonFile(packageJsonPath);
  const sections = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
  const results = new Set<string>();

  for (const section of sections) {
    const deps = pkg?.[section];
    if (!deps || typeof deps !== 'object') continue;

    for (const [depName, depVersion] of Object.entries(deps)) {
      if (typeof depVersion !== 'string') continue;
      if (!depVersion.startsWith('workspace:')) continue;
      const targetDir = workspaceMap.get(depName);
      if (targetDir) results.add(targetDir);
    }
  }

  return [...results];
}

function ensureBuildTsconfigRecursive(
  tsconfigPath: string,
  buildConfigs: Map<string, Record<string, unknown>>,
  visited = new Set<string>(),
) {
  const absTsconfigPath = path.resolve(tsconfigPath);
  if (visited.has(absTsconfigPath)) return;
  visited.add(absTsconfigPath);

  if (!fs.existsSync(absTsconfigPath)) return;

  const tsconfigDir = path.dirname(absTsconfigPath);
  const buildPath = path.join(tsconfigDir, 'tsconfig.build.json');

  const original = readJsonFile(absTsconfigPath);
  const originalRefs = Array.isArray(original?.references) ? original.references : [];

  const rewrittenRefs = originalRefs
    .map((ref: any) => {
      if (!ref?.path || typeof ref.path !== 'string') return ref;
      const newPath = toBuildRefPath(ref.path);
      return { ...ref, path: newPath };
    })
    .filter(Boolean);

  // Re-entrant generation may see workspace references appended by a package
  // processed earlier in this run. Seed from the in-memory config so those
  // references accumulate, while stale references from a previous run on disk
  // are excluded.
  const existing = buildConfigs.get(buildPath);
  const existingBuildRefs: any[] = Array.isArray(existing?.references) ? existing.references : [];

  const mergedRefs: any[] = [];
  const seenRefPaths = new Set<string>();
  for (const ref of [...rewrittenRefs, ...existingBuildRefs]) {
    if (!ref?.path || typeof ref.path !== 'string') continue;
    if (seenRefPaths.has(ref.path)) continue;
    seenRefPaths.add(ref.path);
    mergedRefs.push(ref);
  }

  const buildTsconfig = {
    ...original,
    // Keep your checked-in `tsconfig.json` as the editing config; build config extends it.
    extends: [
      './tsconfig.json',
      toPosixRelativePath(
        tsconfigDir,
        path.join(ROOT_DIR, 'packages/dev-config/src/ts/tsconfig.base.build.json'),
      ),
    ],
    // Include references if the editing config declared any, or if a prior pass
    // already appended cross-package references we must preserve.
    ...(mergedRefs.length > 0 ? { references: mergedRefs } : {}),
    compilerOptions: {
      rootDir: toPosixRelativePath(tsconfigDir, ROOT_DIR),
      outDir: toPosixRelativePath(
        tsconfigDir,
        path.join(ROOT_DIR, '.build', path.relative(ROOT_DIR, tsconfigDir)),
      ),
      tsBuildInfoFile: toPosixRelativePath(
        tsconfigDir,
        path.join(ROOT_DIR, '.build', path.relative(ROOT_DIR, tsconfigDir), '.tsbuildinfo'),
      ),
    },
  };

  buildConfigs.set(buildPath, buildTsconfig);

  // Recurse into referenced projects (so nested `src/*/tsconfig.build.json` exists).
  for (const ref of rewrittenRefs) {
    if (!ref?.path || typeof ref.path !== 'string') continue;
    const refBuildAbs = path.resolve(tsconfigDir, ref.path);
    const refEditingAbs = refBuildAbs.replace(/tsconfig\.build\.json$/, 'tsconfig.json');
    ensureBuildTsconfigRecursive(refEditingAbs, buildConfigs, visited);
  }
}

/**
 * The build configs generated for a package: its root config first, then every
 * nested sub-project config under its directory, sorted by path.
 *
 * A project must reference all of them. `tsc -b` compares a project only
 * against the newest declaration file each direct reference emits, and a
 * package's root config emits declarations for its loose files alone. A project
 * that references only the root never rebuilds when a sub-project's exported
 * types change.
 *
 * The root config comes first because its default `include` lists every file in
 * the package, and TypeScript maps each source file to the output of the last
 * reference it visits that lists the file. Visiting the root first, and its
 * sub-projects through it, maps sub-project files to the sub-project outputs.
 */
function packageBuildConfigPaths(
  buildConfigs: Map<string, Record<string, unknown>>,
  packageDir: string,
): string[] {
  const rootBuildConfigPath = path.join(packageDir, 'tsconfig.build.json');
  const nestedBuildConfigPaths = [...buildConfigs.keys()]
    .filter((buildConfigPath) => {
      const relativePath = path.relative(packageDir, buildConfigPath);
      return (
        buildConfigPath !== rootBuildConfigPath &&
        relativePath.startsWith(`..${path.sep}`) === false &&
        relativePath !== '..' &&
        path.isAbsolute(relativePath) === false
      );
    })
    .sort();
  return buildConfigs.has(rootBuildConfigPath)
    ? [rootBuildConfigPath, ...nestedBuildConfigPaths]
    : nestedBuildConfigPaths;
}

/**
 * Reads the lockfile from disk and writes project references.
 * Use this outside of .pnpmfile.mjs (e.g. from CLI check scripts).
 */
export async function buildProjectReferences(logger: Logger) {
  const lockfile = await readLockfileFromDisk();
  writeProjectReferences(lockfile, logger);
}

export function writeProjectReferences(lockfile: PnpmLockfile, logger: Logger) {
  const rootEditingTsconfigPath = path.join(ROOT_DIR, 'tsconfig.json');
  const rootBuildTsconfigPath = path.join(ROOT_DIR, 'tsconfig.build.json');

  if (!fs.existsSync(rootEditingTsconfigPath)) {
    return;
  }

  const importers = Object.keys(lockfile?.importers ?? {});
  const workspacePackageMap = getWorkspacePackageMap(importers);

  // Build the complete graph in memory, then write each config once if its
  // bytes changed. Intermediate writes would advance config mtimes and make
  // `tsc -b` rebuild projects whose final configuration stayed identical.
  const buildConfigs = new Map<string, Record<string, unknown>>();

  const referencedImporterDirs = importers
    .filter((importer) => importer !== '.')
    .map((importer) => path.join(ROOT_DIR, importer))
    .filter((importerDir) => {
      const importerTsconfigPath = path.join(importerDir, 'tsconfig.json');
      if (!fs.existsSync(importerTsconfigPath) || optsOutOfProjectReferences(importerDir)) {
        return false;
      }

      // Ensure each referenced project has its own build tsconfig (and recursively its nested refs).
      ensureBuildTsconfigRecursive(importerTsconfigPath, buildConfigs);
      return true;
    });

  try {
    // Ensure root build tsconfig exists (and always gets references derived from lockfile).
    ensureBuildTsconfigRecursive(rootEditingTsconfigPath, buildConfigs);
    const rootBuild = buildConfigs.get(rootBuildTsconfigPath);
    if (rootBuild === undefined) {
      throw new Error(`Failed to generate ${rootBuildTsconfigPath}`);
    }
    rootBuild.references = referencedImporterDirs
      .flatMap((importerDir) => packageBuildConfigPaths(buildConfigs, importerDir))
      .map((buildConfigPath) => ({ path: toPosixRelativePath(ROOT_DIR, buildConfigPath) }));

    // The root build config lists no `files`/`include`, so its default glob
    // sweeps every loose `.ts`/`.mjs` in the repo (`tsconfig.base.json` enables
    // `allowJs`/`checkJs`). Packages that opt out of project references also have
    // to be excluded from that sweep, or `tsc` would still try to compile their
    // config files (e.g. an Astro `content.config.ts` importing `astro:content`).
    // We re-list `node_modules` because specifying `exclude` at all drops TS's
    // implicit default.
    const optedOutDirs = importers
      .filter((importer) => importer !== '.')
      .filter((importer) => optsOutOfProjectReferences(path.join(ROOT_DIR, importer)))
      .map((importer) => `./${importer.replace(/\\/g, '/')}`);
    if (optedOutDirs.length > 0) {
      const existingExclude = Array.isArray(rootBuild.exclude) ? rootBuild.exclude : [];
      rootBuild.exclude = [
        ...new Set([...existingExclude, 'node_modules', '**/node_modules', ...optedOutDirs]),
      ];
    }

    // Add workspace dependencies as build references for each importer.
    for (const importer of importers) {
      if (importer === '.') continue;
      const importerDir = path.join(ROOT_DIR, importer);
      if (optsOutOfProjectReferences(importerDir)) {
        continue;
      }
      const importerTsconfigPath = path.join(importerDir, 'tsconfig.json');

      if (!fs.existsSync(importerTsconfigPath)) continue;

      const importerData = (lockfile?.importers ?? {})[importer];
      const workspaceDeps = new Set<string>([
        ...getWorkspaceDependencyDirsFromManifest(importerDir, workspacePackageMap),
        ...getWorkspaceDependencyPathsFromLockfile(importerData, importerDir),
      ]);

      if (workspaceDeps.size === 0) continue;

      for (const buildConfigPath of packageBuildConfigPaths(buildConfigs, importerDir)) {
        const buildConfigDir = path.dirname(buildConfigPath);
        const buildConfig = buildConfigs.get(buildConfigPath);
        if (buildConfig === undefined) {
          continue;
        }
        const existingRefs = Array.isArray(buildConfig.references) ? buildConfig.references : [];
        const refSet = new Set<string>(
          existingRefs
            .map((ref: any) => (ref && typeof ref.path === 'string' ? ref.path : null))
            .filter((ref: string | null): ref is string => Boolean(ref)),
        );

        for (const depAbsDir of workspaceDeps) {
          const depTsconfigPath = path.join(depAbsDir, 'tsconfig.json');

          // Ensure the dependency build tsconfig exists.
          if (fs.existsSync(depTsconfigPath)) {
            ensureBuildTsconfigRecursive(depTsconfigPath, buildConfigs);
          }

          for (const depBuildPath of packageBuildConfigPaths(buildConfigs, depAbsDir)) {
            refSet.add(toPosixRelativePath(buildConfigDir, depBuildPath));
          }
        }

        buildConfig.references = [...refSet].map((ref) => ({ path: ref }));
      }
    }

    let changedCount = 0;
    for (const [buildPath, config] of buildConfigs) {
      if (writeJsonFile(buildPath, config)) {
        changedCount += 1;
      }
    }
    logger.info(
      changedCount === 0
        ? 'Build project references are up to date'
        : `Updated ${changedCount} build project reference config${changedCount === 1 ? '' : 's'}`,
    );
  } catch (error) {
    logger.error(format('Failed to update project references', error));
  }
}
