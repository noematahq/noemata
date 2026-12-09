import { existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  compatibilityRange,
  readWorkspaceReleaseVersions,
} from '@noemata/dev-config/util/integration_ranges.ts';
import { buildDist } from '@noemata/integrations/build_dist.ts';
import { getCliVersion } from '../version.ts';
import { loadIntegrations, loadProjectIntegrations } from './load_integrations.ts';
import type { LoadedIntegration } from './loaded_integration.ts';
import { getSDKVersion } from './sdk_version.ts';
import { VENDORED_PACKAGE } from './vendored.ts';

/** Link `name`, as this checkout resolves it, into the project's `node_modules`, the way an install would. */
async function linkDependency(projectDir: string, name: string): Promise<void> {
  const target = path.join(projectDir, 'node_modules', name);
  await fsp.mkdir(path.dirname(target), { recursive: true });
  await fsp.symlink(
    path.dirname(fileURLToPath(import.meta.resolve(`${name}/package.json`))),
    target,
    'dir',
  );
}

/**
 * The package `pnpm publish` ships from `packages/integrations/dist` has to
 * load through the same path a project takes when it pins
 * `@noemata/integrations`: built straight into a temp project's
 * `node_modules`, where Node resolves its peer and its dependency the way
 * it would after an install, and loaded as the override of the shipped copy.
 */
describe('the published @noemata/integrations package', () => {
  let root: string;
  let installDir: string;
  let published: LoadedIntegration[];
  let shipped: LoadedIntegration[];

  beforeAll(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-published-'));
    const projectDir = path.join(root, 'project');
    installDir = path.join(projectDir, 'node_modules', VENDORED_PACKAGE);
    await buildDist(installDir);
    await linkDependency(projectDir, '@noemata/integration-sdk');
    await linkDependency(projectDir, 'yaml');
    const loaded = await loadProjectIntegrations(projectDir, [VENDORED_PACKAGE]);
    expect(loaded.problems).toEqual([]);
    published = loaded.integrations;
    shipped = await loadIntegrations();
  }, 120_000);

  afterAll(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });

  it('provides every shipped integration from the installed copy', () => {
    expect(published.map(({ id, source }) => `${id}:${source}`)).toEqual(
      shipped.map(({ id }) => `${id}:package`),
    );
  });

  it('carries each entry module with the functions the source defines', () => {
    const shape = (integrations: LoadedIntegration[]) =>
      Object.fromEntries(
        integrations.map(({ id, definition }) => [
          id,
          { probe: typeof definition.probe, contribute: typeof definition.contribute },
        ]),
      );
    expect(shape(published)).toEqual(shape(shipped));
  });

  it('carries the packs, schemas, and the docs merged into the noemata pack', () => {
    const files = Object.fromEntries(
      published.map(({ id, framesDir, skillsDir, settingsSchema }) => [
        id,
        {
          frames: framesDir !== null && existsSync(path.join(framesDir, 'README.md')),
          skills: skillsDir !== null && existsSync(skillsDir),
          settings: settingsSchema !== null,
        },
      ]),
    );
    expect(files).toEqual(
      Object.fromEntries(
        shipped.map(({ id, framesDir, skillsDir, settingsSchema }) => [
          id,
          {
            frames: framesDir !== null,
            skills: skillsDir !== null,
            settings: settingsSchema !== null,
          },
        ]),
      ),
    );
    const noemata = published.find(({ id }) => id === 'noemata');
    expect(existsSync(path.join(noemata?.framesDir ?? '', 'docs', 'index.md'))).toBe(true);
  });

  it('publishes resolved ranges and no workspace-only fields', async () => {
    const raw = await fsp.readFile(path.join(installDir, 'package.json'), 'utf-8');
    const packageJson = JSON.parse(raw) as {
      noemata: { compatibility: string };
      peerDependencies: Record<string, string>;
      dependencies: Record<string, string>;
      exports: Record<string, unknown>;
      publishConfig?: unknown;
      devDependencies?: unknown;
    };
    expect(raw).not.toMatch(/workspace:|catalog:/);
    const repoRoot = path.resolve(import.meta.dirname, '../../../..');
    const range = compatibilityRange(readWorkspaceReleaseVersions(repoRoot));
    expect(packageJson.noemata.compatibility).toBe(range);
    expect(packageJson.peerDependencies['@noemata/integration-sdk']).toBe(range);
    expect(semver.satisfies(getCliVersion(), range, { includePrerelease: true })).toBe(true);
    expect(semver.satisfies(getSDKVersion(), range, { includePrerelease: true })).toBe(true);
    expect(Object.keys(packageJson.dependencies)).toEqual(['yaml']);
    expect(packageJson.exports['./claude_code']).toEqual({
      types: './claude_code/src/index.d.ts',
      default: './claude_code/src/index.js',
    });
    expect(packageJson.exports['./build_dist.ts']).toBeUndefined();
    expect(packageJson.publishConfig).toBeUndefined();
    expect(packageJson.devDependencies).toBeUndefined();
  });
});
