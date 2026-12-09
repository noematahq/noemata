import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROOT_DIR } from '@noemata/workspace/constants.ts';
import {
  getNoemataConfigSources,
  getWorkspaceConfigFiles,
  NOEMATA_PROJECT_DIR_ENV,
  NOEMATA_SERVER_CONFIG_ENV,
} from './config_files.ts';

describe('getNoemataConfigSources', () => {
  const [NOEMATA_CONFIG_FILE, NOEMATA_CONFIG_FILE_DEV] = getWorkspaceConfigFiles(ROOT_DIR);
  const originalValue = process.env[NOEMATA_PROJECT_DIR_ENV];

  beforeEach(() => {
    delete process.env[NOEMATA_PROJECT_DIR_ENV];
    vi.stubEnv(NOEMATA_SERVER_CONFIG_ENV, undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    if (originalValue === undefined) {
      delete process.env[NOEMATA_PROJECT_DIR_ENV];
    } else {
      process.env[NOEMATA_PROJECT_DIR_ENV] = originalValue;
    }
  });

  it('returns the workspace-global files when no project dir is set', () => {
    expect(getNoemataConfigSources()).toEqual([NOEMATA_CONFIG_FILE, NOEMATA_CONFIG_FILE_DEV]);
  });

  it('appends the project files in load order when NOEMATA_PROJECT_DIR is set', () => {
    process.env[NOEMATA_PROJECT_DIR_ENV] = '/abs/projects/dev-local';

    expect(getNoemataConfigSources()).toEqual([
      NOEMATA_CONFIG_FILE,
      NOEMATA_CONFIG_FILE_DEV,
      '/abs/projects/dev-local/config/server/server.yml',
      '/abs/projects/dev-local/config/server/server.overrides.yml',
    ]);
  });

  it('resolves relative project dirs against the current cwd', () => {
    process.env[NOEMATA_PROJECT_DIR_ENV] = 'projects/dev-local';

    const files = getNoemataConfigSources();
    expect(files.slice(-2)).toEqual([
      path.resolve(process.cwd(), 'projects/dev-local/config/server/server.yml'),
      path.resolve(process.cwd(), 'projects/dev-local/config/server/server.overrides.yml'),
    ]);
  });

  it('uses the managed layer from NOEMATA_SERVER_CONFIG in place of server.yml', () => {
    process.env[NOEMATA_PROJECT_DIR_ENV] = '/abs/projects/dev-local';
    vi.stubEnv(NOEMATA_SERVER_CONFIG_ENV, JSON.stringify({ instance_id: 'abc' }));

    expect(getNoemataConfigSources().slice(-2)).toEqual([
      { instance_id: 'abc' },
      '/abs/projects/dev-local/config/server/server.overrides.yml',
    ]);
  });
});
