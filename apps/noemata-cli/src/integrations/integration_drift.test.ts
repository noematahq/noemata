import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import type { FSConfig } from '@noemata/app-config/config/app/fs_config.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { framePackPaths } from '../init/frame_pack_paths.ts';
import { findIntegrationDrift, reportIntegrationDrift } from './integration_drift.ts';
import { installIntegrations } from './install_integrations.ts';

let lifetime: AbortController;
beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => lifetime.abort());

/** The pack directories and the drift reported for each, sorted by directory. */
async function serializeDrift(
  project: Project,
  fs: FSConfig = { local: {} },
): Promise<Record<string, unknown>> {
  const { framePacks, fileEdits } = await findIntegrationDrift(project, fs);
  expect(fileEdits).toEqual([]);
  return Object.fromEntries(
    framePacks
      .map((pack) => [pack.packDir, pack.installed] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

/** Rewrite fields of the manifest recorded for `packDir`. */
async function patchManifest(
  projectDir: string,
  packDir: string,
  fields: Record<string, unknown>,
): Promise<void> {
  const file = path.join(framePackPaths(projectDir, packDir).cacheDir, '.pack.json');
  const manifest = JSON.parse(await fsp.readFile(file, 'utf-8')) as Record<string, unknown>;
  await fsp.writeFile(file, JSON.stringify({ ...manifest, ...fields }));
}

describe('integration drift', () => {
  let project: Project;

  beforeEach(async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-integration-drift-'));
    // No collector, so only the core packs and the required integrations install.
    project = {
      name: 'test',
      dir,
      config: { integrations: { skills: false } },
      local: {},
      worktreeName: null,
    };
  });

  afterEach(async () => {
    await fsp.rm(project.dir, { recursive: true, force: true });
  });

  async function install(): Promise<void> {
    await installIntegrations(project, {
      only: null,
      skills: false,
      externalEdits: false,
      checks: 'none',
      logger: SILENT_LOGGER,
      signal: lifetime.signal,
    });
  }

  it('reports every expected pack before the first install, and none after it', async () => {
    expect(await serializeDrift(project)).toEqual({
      '+': null,
      '@clickhouse': null,
      '@core': null,
      '@noemata': null,
      '@opentelemetry': null,
    });

    await install();

    expect(await serializeDrift(project)).toEqual({});
    await expect(reportIntegrationDrift(project, SILENT_LOGGER)).resolves.toEqual({
      unserved: false,
    });
  });

  it('reports a settings file that is missing or differs from noemata.json', async () => {
    const settingsFile = async (checked: Project) =>
      (await findIntegrationDrift(checked, { local: {} })).settingsFile;
    const missing = await settingsFile(project);
    await install();
    const installed = await settingsFile(project);
    const edited: Project = {
      ...project,
      config: {
        integrations: {
          ...project.config.integrations,
          installed: { clickhouse: { compatibility: '26.6' } },
        },
      },
    };
    expect({ missing, installed, edited: await settingsFile(edited) }).toEqual({
      missing: true,
      installed: false,
      edited: true,
    });
  });

  it('reports a pack installed at another version, and one from a build that recorded none', async () => {
    await install();
    await patchManifest(project.dir, '@noemata', { version: '0.0.1' });
    await patchManifest(project.dir, '@core', { version: undefined, schemaVersion: undefined });

    expect(await serializeDrift(project)).toEqual({
      '@core': { version: null, schemaVersion: null },
      '@noemata': { version: '0.0.1', schemaVersion: expect.any(Number) },
    });
    await expect(reportIntegrationDrift(project, SILENT_LOGGER)).resolves.toEqual({
      unserved: false,
    });
  });

  it('skips the frame packs when the server serves the published revision', async () => {
    expect(await serializeDrift(project, { remote: {} })).toEqual({});
    expect(Object.keys(await serializeDrift(project, { remote: { disk: true } }))).toContain(
      '@noemata',
    );
  });

  it("decides from the server's effective file-store config", async () => {
    const remote: Project = { ...project, config: { ...project.config, fs: { remote: {} } } };
    // What `compose up --edit` sets for one run.
    vi.stubEnv('NOEMATA_FS_REMOTE_DISK', 'true');
    try {
      await expect(reportIntegrationDrift(remote, SILENT_LOGGER)).resolves.toEqual({
        unserved: false,
      });
      await installIntegrations(remote, {
        only: null,
        skills: false,
        externalEdits: false,
        checks: 'none',
        logger: SILENT_LOGGER,
        signal: lifetime.signal,
      });
      await patchManifest(remote.dir, '@noemata', { schemaVersion: 1 });
      await expect(reportIntegrationDrift(remote, SILENT_LOGGER)).resolves.toEqual({
        unserved: true,
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('reports a pack at an unserved schema version even when its version matches', async () => {
    await install();
    await patchManifest(project.dir, '@noemata', { schemaVersion: 1 });

    expect(await serializeDrift(project)).toEqual({
      '@noemata': { version: expect.any(String), schemaVersion: 1 },
    });
    await expect(reportIntegrationDrift(project, SILENT_LOGGER)).resolves.toEqual({
      unserved: true,
    });
  });

  it('fails when a pack was installed at a schema version this build no longer serves', async () => {
    await install();
    await patchManifest(project.dir, '@noemata', { version: '0.0.1', schemaVersion: 1 });

    await expect(reportIntegrationDrift(project, SILENT_LOGGER)).resolves.toEqual({
      unserved: true,
    });
  });
});
