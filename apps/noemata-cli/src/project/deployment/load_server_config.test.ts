import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { loadServerConfig } from './load_server_config.ts';

describe('loadServerConfig', () => {
  let project: Project;

  beforeEach(async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-server-config-'));
    project = {
      name: 'test',
      dir,
      config: { deployment: { name: 'named_deployment' }, fs: { local: {} } },
      local: {},
      worktreeName: null,
    };
  });

  afterEach(async () => {
    await fsp.rm(project.dir, { recursive: true, force: true });
  });

  it('derives the managed layer from noemata.json without a server.yml', async () => {
    const config = await loadServerConfig(project, SILENT_LOGGER);

    expect(config.deployment.name).toBe('named_deployment');
  });

  it('ignores a server.yml that describes an earlier config', async () => {
    await fsp.mkdir(path.join(project.dir, 'config', 'server'), { recursive: true });
    await fsp.writeFile(
      path.join(project.dir, 'config', 'server', 'server.yml'),
      'deployment:\n  name: stale_deployment\n',
    );

    const config = await loadServerConfig(project, SILENT_LOGGER);

    expect(config.deployment.name).toBe('named_deployment');
  });

  it('applies server.overrides.yml over the managed layer', async () => {
    await fsp.mkdir(path.join(project.dir, 'config', 'server'), { recursive: true });
    await fsp.writeFile(
      path.join(project.dir, 'config', 'server', 'server.overrides.yml'),
      'fs:\n  remote:\n    disk: true\n',
    );

    const config = await loadServerConfig(project, SILENT_LOGGER);

    expect(config.fs).toEqual({ remote: { disk: true } });
  });
});
