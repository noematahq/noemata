import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Logger } from '@noemata/telemetry/logger';
import type { PnpmLockfile } from './types.ts';

/**
 * `ROOT_DIR` is resolved from the `NOEMATA_ROOT_DIR` env override at import time
 * (see constants.ts), so the temp workspace root must exist and the env var must
 * be set *before* the module under test is loaded — hence the dynamic import. The
 * name is hardcoded rather than imported from constants.ts, since importing that
 * module would eagerly cache `ROOT_DIR` against the real workspace root before we
 * could point it at the temp dir.
 *
 * The original value is captured and restored in `afterAll` so the mutation can't
 * leak into other test files sharing this worker — vitest's `forks` pool does not
 * reset `process.env` between files.
 */
const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noemata-project-refs-'));
const originalRootDir = process.env.NOEMATA_ROOT_DIR;
process.env.NOEMATA_ROOT_DIR = rootDir;

const { writeProjectReferences } = await import('./build_project_references.ts');

afterAll(() => {
  if (originalRootDir === undefined) {
    delete process.env.NOEMATA_ROOT_DIR;
  } else {
    process.env.NOEMATA_ROOT_DIR = originalRootDir;
  }
  fs.rmSync(rootDir, { recursive: true, force: true });
});

interface PackageSpec {
  /** Package name, e.g. `@test/a`. */
  name: string;
  /** Importer path relative to the workspace root, e.g. `packages/a`. */
  dir: string;
  /** Names of the `workspace:*` dependencies this package declares. */
  deps: string[];
  /** When `false`, the package opts out of the `tsc -b` project-reference graph. */
  tsProjectReferences?: boolean;
  /**
   * Sub-project directories (e.g. `src/shared`), each with a `tsconfig.json`
   * the package root references. A package with sub-projects gets a root config
   * with the default `include` and a loose `package.ts`, like the repo's
   * packages; a package without them gets an empty `files: []` root config.
   */
  subProjects?: string[];
}

/**
 * A capturing logger so the test fails loudly if `writeProjectReferences`
 * swallows an internal error into `logger.error`.
 */
function createCapturingLogger(): { logger: Logger; errors: unknown[][] } {
  const errors: unknown[][] = [];
  const noop = () => {};
  const logger: Logger = {
    trace: noop as Logger['trace'],
    debug: noop as Logger['debug'],
    info: noop as Logger['info'],
    warn: noop as Logger['warn'],
    error: ((...args: unknown[]) => {
      errors.push(args);
    }) as Logger['error'],
    fatal: noop as Logger['fatal'],
    child: () => logger,
    isLogLevelEnabled: () => false,
  };
  return { logger, errors };
}

/**
 * (Re)writes the editing `tsconfig.json` and `package.json` for each package
 * onto disk and returns a matching lockfile. Existing generated
 * `tsconfig.build.json` files are intentionally left in place so a regeneration
 * runs over the previous run's output.
 */
function setupWorkspace(specs: PackageSpec[]): PnpmLockfile {
  fs.writeFileSync(
    path.join(rootDir, 'tsconfig.json'),
    `${JSON.stringify({ files: [], references: [] }, null, 2)}\n`,
  );

  const nameToDir = new Map(specs.map((spec) => [spec.name, spec.dir]));
  const importers: Record<string, unknown> = { '.': {} };

  for (const spec of specs) {
    const absDir = path.join(rootDir, spec.dir);
    fs.mkdirSync(absDir, { recursive: true });

    const manifestDeps: Record<string, string> = {};
    const lockfileDeps: Record<string, { version: string }> = {};
    for (const depName of spec.deps) {
      const depDir = nameToDir.get(depName);
      if (!depDir) {
        throw new Error(`Unknown dependency ${depName} for ${spec.name}`);
      }
      manifestDeps[depName] = 'workspace:*';
      const rel = path
        .relative(path.join(rootDir, spec.dir), path.join(rootDir, depDir))
        .split(path.sep)
        .join('/');
      lockfileDeps[depName] = { version: `link:${rel}` };
    }

    fs.writeFileSync(
      path.join(absDir, 'package.json'),
      `${JSON.stringify(
        {
          name: spec.name,
          version: '0.0.0',
          ...(spec.tsProjectReferences === false ? { tsProjectReferences: false } : {}),
          ...(spec.deps.length > 0 ? { dependencies: manifestDeps } : {}),
        },
        null,
        2,
      )}\n`,
    );
    const subProjects = spec.subProjects ?? [];
    fs.writeFileSync(
      path.join(absDir, 'tsconfig.json'),
      `${JSON.stringify(
        subProjects.length === 0
          ? { files: [], references: [] }
          : { references: subProjects.map((dir) => ({ path: `./${dir}/tsconfig.json` })) },
        null,
        2,
      )}\n`,
    );
    if (subProjects.length > 0) {
      fs.writeFileSync(path.join(absDir, 'package.ts'), 'export const loose = true;\n');
    }
    for (const dir of subProjects) {
      fs.mkdirSync(path.join(absDir, dir), { recursive: true });
      fs.writeFileSync(
        path.join(absDir, dir, 'tsconfig.json'),
        `${JSON.stringify({ include: ['./'] }, null, 2)}\n`,
      );
    }

    importers[spec.dir] = spec.deps.length > 0 ? { dependencies: lockfileDeps } : {};
  }

  return { importers };
}

/** The `references[].path` values from a generated build config, in declared order. */
function buildReferencePaths(configDir: string): string[] {
  const buildPath = path.join(rootDir, configDir, 'tsconfig.build.json');
  const config = JSON.parse(fs.readFileSync(buildPath, 'utf8'));
  const references: Array<{ path?: unknown }> = Array.isArray(config.references)
    ? config.references
    : [];
  return references
    .map((ref) => ref.path)
    .filter((refPath): refPath is string => typeof refPath === 'string');
}

/** The root `tsconfig.build.json`'s sorted `references[].path` and `exclude` entries. */
function rootBuildConfig(): { references: string[]; exclude: string[] } {
  const config = JSON.parse(fs.readFileSync(path.join(rootDir, 'tsconfig.build.json'), 'utf8'));
  const references: Array<{ path?: unknown }> = Array.isArray(config.references)
    ? config.references
    : [];
  return {
    references: references
      .map((ref) => ref.path)
      .filter((refPath): refPath is string => typeof refPath === 'string')
      .sort(),
    exclude: Array.isArray(config.exclude) ? config.exclude : [],
  };
}

function generatedBuildConfigPaths(): string[] {
  const paths: string[] = [];
  const visit = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const entryPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(entryPath);
      } else if (entry.name === 'tsconfig.build.json') {
        paths.push(entryPath);
      }
    }
  };
  visit(rootDir);
  return paths.sort();
}

describe('writeProjectReferences', () => {
  it('keeps eager bootstrap imports available before dependencies are installed', () => {
    const source = fs.readFileSync(
      path.join(import.meta.dirname, 'build_project_references.ts'),
      'utf8',
    );
    const runtimeImports = [
      ...source.matchAll(/^import(?!\s+type\b)[^;]+from ['"]([^'"]+)['"];$/gm),
    ]
      .map((match) => match[1])
      .filter((specifier) => !specifier.startsWith('node:') && !specifier.startsWith('.'));

    expect(runtimeImports).toEqual([]);
  });

  it('prunes references to removed workspace dependencies on regeneration', () => {
    const { logger, errors } = createCapturingLogger();

    // `a` depends on both `b` and `c`.
    writeProjectReferences(
      setupWorkspace([
        { name: '@test/a', dir: 'packages/a', deps: ['@test/b', '@test/c'] },
        { name: '@test/b', dir: 'packages/b', deps: [] },
        { name: '@test/c', dir: 'packages/c', deps: [] },
      ]),
      logger,
    );

    expect(buildReferencePaths('packages/a')).toEqual([
      '../b/tsconfig.build.json',
      '../c/tsconfig.build.json',
    ]);

    // Drop the dependency on `c`, then regenerate over the stale build configs.
    writeProjectReferences(
      setupWorkspace([
        { name: '@test/a', dir: 'packages/a', deps: ['@test/b'] },
        { name: '@test/b', dir: 'packages/b', deps: [] },
        { name: '@test/c', dir: 'packages/c', deps: [] },
      ]),
      logger,
    );

    // The dangling `../c` reference is gone; the legitimate `../b` one remains.
    expect(buildReferencePaths('packages/a')).toEqual(['../b/tsconfig.build.json']);
    expect(errors).toEqual([]);
  });

  it('preserves cross-package references accumulated earlier in the same run', () => {
    const { logger, errors } = createCapturingLogger();

    // Chain `a` -> `b` -> `c`. The importer order is deliberately `[c, b, a]`:
    // `b`'s reference to `c` is written during `b`'s workspace-dependency pass,
    // and then `a`'s pass re-enters `ensureBuildTsconfigRecursive(b)` afterwards.
    // The within-run union must keep `b`'s `../c` reference rather than clobber
    // it — this guards the accumulation invariant the pruning fix relies on.
    writeProjectReferences(
      setupWorkspace([
        { name: '@test/c', dir: 'packages/c', deps: [] },
        { name: '@test/b', dir: 'packages/b', deps: ['@test/c'] },
        { name: '@test/a', dir: 'packages/a', deps: ['@test/b'] },
      ]),
      logger,
    );

    expect(buildReferencePaths('packages/a')).toEqual(['../b/tsconfig.build.json']);
    expect(buildReferencePaths('packages/b')).toEqual(['../c/tsconfig.build.json']);
    expect(buildReferencePaths('packages/c')).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('excludes packages that opt out of project references', () => {
    const { logger, errors } = createCapturingLogger();

    writeProjectReferences(
      setupWorkspace([
        { name: '@test/a', dir: 'packages/a', deps: [] },
        { name: '@test/web', dir: 'apps/web', deps: [], tsProjectReferences: false },
      ]),
      logger,
    );

    const root = rootBuildConfig();
    // The opted-out package is not referenced by the root build graph,
    expect(root.references).toEqual(['./packages/a/tsconfig.build.json']);
    // its directory is excluded from the root catch-all `include` (without
    // dropping TS's implicit `node_modules` exclusion),
    expect(root.exclude).toEqual(
      expect.arrayContaining(['node_modules', '**/node_modules', './apps/web']),
    );
    // and no build config is generated for it.
    expect(fs.existsSync(path.join(rootDir, 'apps/web/tsconfig.build.json'))).toBe(false);
    expect(errors).toEqual([]);
  });

  it('preserves generated config mtimes when the graph is unchanged', () => {
    const { logger, errors } = createCapturingLogger();
    const specs: PackageSpec[] = [
      { name: '@test/a', dir: 'packages/a', deps: ['@test/b'] },
      { name: '@test/b', dir: 'packages/b', deps: [] },
    ];

    writeProjectReferences(setupWorkspace(specs), logger);
    const fixedMtime = new Date('2024-01-01T00:00:00.000Z');
    const generated = generatedBuildConfigPaths();
    for (const buildPath of generated) {
      fs.utimesSync(buildPath, fixedMtime, fixedMtime);
    }

    writeProjectReferences(setupWorkspace(specs), logger);

    expect(
      Object.fromEntries(
        generated.map((buildPath) => [
          path.relative(rootDir, buildPath),
          fs.statSync(buildPath).mtimeMs,
        ]),
      ),
    ).toEqual(
      Object.fromEntries(
        generated.map((buildPath) => [path.relative(rootDir, buildPath), fixedMtime.getTime()]),
      ),
    );
    expect(errors).toEqual([]);
  });

  it('references every build config of a dependency, its root config first', () => {
    const { logger, errors } = createCapturingLogger();

    writeProjectReferences(
      setupWorkspace([
        {
          name: '@test/lib',
          dir: 'packages/lib',
          deps: [],
          subProjects: ['src/browser', 'src/shared'],
        },
        {
          name: '@test/app',
          dir: 'packages/app',
          deps: ['@test/lib'],
          subProjects: ['src/shared'],
        },
      ]),
      logger,
    );

    expect(buildReferencePaths('packages/app/src/shared')).toEqual([
      '../../../lib/tsconfig.build.json',
      '../../../lib/src/browser/tsconfig.build.json',
      '../../../lib/src/shared/tsconfig.build.json',
    ]);
    expect(rootBuildConfig().references).toEqual([
      './packages/app/src/shared/tsconfig.build.json',
      './packages/app/tsconfig.build.json',
      './packages/lib/src/browser/tsconfig.build.json',
      './packages/lib/src/shared/tsconfig.build.json',
      './packages/lib/tsconfig.build.json',
    ]);
    expect(errors).toEqual([]);
  });

  it('makes tsc -b recheck a dependent when a dependency sub-project changes its declarations', () => {
    const { logger, errors } = createCapturingLogger();
    const baseBuildConfigPath = path.join(
      rootDir,
      'packages/dev-config/src/ts/tsconfig.base.build.json',
    );
    fs.mkdirSync(path.dirname(baseBuildConfigPath), { recursive: true });
    fs.writeFileSync(
      baseBuildConfigPath,
      JSON.stringify({
        compilerOptions: {
          strict: true,
          allowImportingTsExtensions: true,
          composite: true,
          emitDeclarationOnly: true,
          skipLibCheck: true,
          target: 'esnext',
          module: 'nodenext',
          types: [],
        },
      }),
    );
    writeProjectReferences(
      setupWorkspace([
        { name: '@test/options', dir: 'packages/options', deps: [], subProjects: ['src/shared'] },
        {
          name: '@test/consumer',
          dir: 'packages/consumer',
          deps: ['@test/options'],
          subProjects: ['src/shared'],
        },
      ]),
      logger,
    );
    const optionsPath = path.join(rootDir, 'packages/options/src/shared/options.ts');
    fs.writeFileSync(optionsPath, 'export interface Options { legacy?: boolean }\n');
    fs.writeFileSync(
      path.join(rootDir, 'packages/consumer/src/shared/consumer.ts'),
      [
        "import type { Options } from '../../../options/src/shared/options.ts';",
        'export const options: Options = { legacy: true };',
        '',
      ].join('\n'),
    );
    const tscPath = createRequire(import.meta.url).resolve('typescript/bin/tsc');
    const build = () =>
      spawnSync(
        process.execPath,
        [tscPath, '-b', 'packages/consumer/src/shared/tsconfig.build.json'],
        { cwd: rootDir, encoding: 'utf8' },
      );

    expect(build()).toMatchObject({ status: 0, stdout: '' });

    fs.writeFileSync(optionsPath, 'export interface Options { current?: boolean }\n');
    // Push the edit past the build outputs, which `tsc -b` compares by mtime.
    const edited = new Date(Date.now() + 10_000);
    fs.utimesSync(optionsPath, edited, edited);

    const rebuild = build();
    expect(rebuild.status).not.toBe(0);
    expect(rebuild.stdout).toContain(
      "packages/consumer/src/shared/consumer.ts(2,35): error TS2353: Object literal may only specify known properties, and 'legacy' does not exist in type 'Options'.",
    );
    expect(errors).toEqual([]);
  });

  it('writes worktree-portable relative compiler paths', () => {
    const { logger, errors } = createCapturingLogger();

    writeProjectReferences(
      setupWorkspace([{ name: '@test/a', dir: 'packages/a', deps: [] }]),
      logger,
    );

    const config = JSON.parse(
      fs.readFileSync(path.join(rootDir, 'packages/a/tsconfig.build.json'), 'utf8'),
    );
    expect(config).toMatchObject({
      extends: ['./tsconfig.json', '../dev-config/src/ts/tsconfig.base.build.json'],
      compilerOptions: {
        rootDir: '../..',
        outDir: '../../.build/packages/a',
        tsBuildInfoFile: '../../.build/packages/a/.tsbuildinfo',
      },
    });
    expect(JSON.stringify(config)).not.toContain(rootDir);
    expect(errors).toEqual([]);
  });
});
