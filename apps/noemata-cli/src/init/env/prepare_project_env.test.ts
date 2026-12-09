import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { readEnvFile } from '@noemata/deployment/env/env_file.ts';
import { getProjectPaths } from '../../project/project_paths.ts';
import { prepareProjectEnv } from './prepare_project_env.ts';
import { isProjectEnvPrepared } from './project_env_prepared.ts';

let lifetime: AbortController;
beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => lifetime.abort());

describe('prepareProjectEnv', () => {
  let root: string;
  let project: Project;

  beforeEach(async () => {
    vi.stubEnv('NOEMATA_ENCRYPTION_SERVER_KEY', undefined);
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-project-env-'));
    project = { name: 'test', dir: root, config: {}, local: {}, worktreeName: null };
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fsp.rm(root, { recursive: true, force: true });
  });

  it('seeds an encryption key, so no route to a production server boots on the placeholder', async () => {
    const paths = getProjectPaths(project);
    expect(await isProjectEnvPrepared(paths)).toBe(false);

    await prepareProjectEnv(project, {
      interactive: false,
      logger: SILENT_LOGGER,
      signal: lifetime.signal,
    });

    const env = await readEnvFile(paths.envFile);
    expect(env.NOEMATA_ENCRYPTION_SERVER_KEY).toMatch(/^[0-9a-f]{64}$/);
    expect(await isProjectEnvPrepared(paths)).toBe(true);
  });

  it('keeps the key stable across runs', async () => {
    const paths = getProjectPaths(project);
    await prepareProjectEnv(project, {
      interactive: false,
      logger: SILENT_LOGGER,
      signal: lifetime.signal,
    });
    const first = await readEnvFile(paths.envFile);

    await prepareProjectEnv(project, {
      interactive: false,
      logger: SILENT_LOGGER,
      signal: lifetime.signal,
    });
    const second = await readEnvFile(paths.envFile);

    expect(second.NOEMATA_ENCRYPTION_SERVER_KEY).toBe(first.NOEMATA_ENCRYPTION_SERVER_KEY);
  });

  it('reports a legacy key as unprepared until it is renamed', async () => {
    const paths = getProjectPaths(project);
    await fsp.writeFile(paths.envFile, `NOEMATA_ENCRYPTION_KEY=${'a'.repeat(64)}\n`);
    expect(await isProjectEnvPrepared(paths)).toBe(false);

    await prepareProjectEnv(project, {
      interactive: false,
      logger: SILENT_LOGGER,
      signal: lifetime.signal,
    });

    expect(await readEnvFile(paths.envFile)).toEqual({
      NOEMATA_ENCRYPTION_SERVER_KEY: 'a'.repeat(64),
    });
    expect(await isProjectEnvPrepared(paths)).toBe(true);
  });
});
