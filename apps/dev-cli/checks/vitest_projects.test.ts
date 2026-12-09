import { glob } from 'node:fs/promises';
import path from 'node:path';
import picomatch from 'picomatch';
import { describe, expect, it } from 'vitest';

const rootDir = path.resolve(import.meta.dirname, '../../..');
const projectsModulePath = path.join(rootDir, 'vitest.projects.ts');
const { BASE_PROJECT_GLOBS, FORCE_RERUN_TRIGGERS, forceRerunTriggersFor } = (await import(
  /* @vite-ignore */ projectsModulePath
)) as {
  BASE_PROJECT_GLOBS: string[];
  FORCE_RERUN_TRIGGERS: string[];
  forceRerunTriggersFor: (rootDir: string) => string[];
};

/**
 * Matches the way Vitest does: `picomatch(triggers)` over an absolute path,
 * with picomatch's default options. The dependency is dev-only and exists
 * solely so this test cannot drift from the matcher that actually runs — Node's
 * `path.matchesGlob` agrees on today's patterns but differs elsewhere (it does
 * not match `**\/a/**` against a bare `a`).
 */
function forcesFullRun(absolutePath: string, triggers = FORCE_RERUN_TRIGGERS): boolean {
  return picomatch(triggers)(absolutePath);
}

/**
 * Absolute `setupFiles` paths declared by every project vitest config. Read by
 * importing each config, so a config that computes the path still reports it.
 */
async function projectSetupFiles(): Promise<string[]> {
  const configPaths: string[] = [];
  for await (const relativePath of glob(BASE_PROJECT_GLOBS, {
    cwd: rootDir,
    exclude: (entry) => entry.includes('node_modules'),
  })) {
    configPaths.push(relativePath);
  }
  const declared = await Promise.all(
    configPaths.sort().map(async (relativePath) => {
      const configPath = path.join(rootDir, relativePath);
      const module = (await import(/* @vite-ignore */ configPath)) as {
        default?: { test?: { setupFiles?: string | string[] } };
      };
      const setupFiles = module.default?.test?.setupFiles ?? [];
      return (typeof setupFiles === 'string' ? [setupFiles] : setupFiles).map((setupFile) =>
        path.resolve(path.dirname(configPath), setupFile),
      );
    }),
  );
  return [...new Set(declared.flat())].sort();
}

describe('FORCE_RERUN_TRIGGERS', () => {
  it.each([
    'package.json',
    'packages/frames/package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    '.pnpmfile.mjs',
    '.npmrc',
    '.nvmrc',
    'patches/@observablehq__plot@0.6.17.patch',
    'tsconfig.json',
    'apps/noemata-cli/tsconfig.json',
    'vitest.projects.ts',
    'workspace_inputs.json',
    'apps/noemata-app/.build/client/assets/example.js',
    'packages/docs/content/noemata-overview.md',
    'packages/docs/content/docs/pages/blocks/index.md',
    'packages/integrations/codex/frames/index.frame.json',
    'packages/integrations/core/@core/views/workflows.frame.json',
    'packages/integrations/opentelemetry/cloud_pricing.json',
    'packages/integrations/noemata/skills/noemata-overview/SKILL.md',
    'packages/integrations/hostmetrics/otelcol.yaml',
    'packages/integration-docker/package.json',
    'packages/integration-docker/settings.schema.json',
    'packages/frames/src/shared/workflows/records/example.ts',
    'packages/frames/src/vitest.setup.ts',
    'apps/noemata-app/src/browser/test_setup.ts',
    'apps/noemata-cli/src/testing/silence_clack.ts',
  ])('forces a full run for %s', (filePath) => {
    expect(forcesFullRun(path.join(rootDir, filePath))).toBe(true);
  });

  it.each([
    'apps/dev-cli/checks/pre_push.mts',
    'packages/frames/src/shared/document/frame_document_kind.ts',
    // A browser component is ordinary source: the LucideIcon check that used to
    // scan every .tsx from a test is an ESLint rule now.
    'apps/noemata-app/src/browser/components/example.tsx',
  ])('keeps import-graph invalidation for %s', (filePath) => {
    expect(forcesFullRun(path.join(rootDir, filePath))).toBe(false);
  });

  // Vitest matches the triggers against absolute paths with picomatch's
  // defaults, where `**` will not traverse a segment starting with a dot. Every
  // agent worktree in this repository lives under `.claude/worktrees/` or
  // `.codex/worktrees/`, so unanchored patterns would fire nowhere that matters.
  it.each(['package.json', 'pnpm-lock.yaml', 'packages/frames/vitest.config.ts'])(
    'still forces a full run for %s under a dot-directory checkout',
    (filePath) => {
      const dottedRoot = '/home/dev/noemata/.claude/worktrees/example';
      expect(
        forcesFullRun(path.join(dottedRoot, filePath), forceRerunTriggersFor(dottedRoot)),
      ).toBe(true);
    },
  );

  // The anchoring above is the whole reason the triggers fire, so guard its
  // shape directly: a pattern that lost its root prefix would silently match
  // nothing in a dot-directory checkout again.
  it('anchors every trigger at the repository root', () => {
    expect(
      FORCE_RERUN_TRIGGERS.filter((pattern) => pattern.startsWith(`${rootDir}/`) === false),
    ).toEqual([]);
  });

  // Vitest loads setupFiles in the worker instead of importing them from the
  // test module, so they never reach the `--changed` import graph, and only the
  // root config's triggers reach the filter. Without an entry here, editing one
  // selects no tests at all.
  it('covers every Vitest file at the repository root', async () => {
    const rootFiles = await Array.fromAsync(glob('vitest*.ts', { cwd: rootDir }));
    expect(rootFiles).toContain('vitest.parallel.config.ts');
    expect(rootFiles.filter((file) => forcesFullRun(path.join(rootDir, file)) === false)).toEqual(
      [],
    );
  });

  it('covers every project setupFiles entry', async () => {
    const setupFiles = await projectSetupFiles();
    // Fail loudly rather than pass vacuously if the config scan finds nothing.
    expect(setupFiles.length).toBeGreaterThan(0);
    expect(setupFiles.filter((setupFile) => forcesFullRun(setupFile) === false)).toEqual([]);
  });
});
