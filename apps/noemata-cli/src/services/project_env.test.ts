import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '@noemata/project-config/project_config.ts';
import { getProjectPaths } from '../project/project_paths.ts';
import { isMissingEnvError } from './service_start.ts';
import { loadProjectEnv, readProjectEnv, validateProjectEnv } from './project_env.ts';

const ENV_KEYS = [
  'NOEMATA_USERNAME',
  'NOEMATA_PASSWORD',
  'NOEMATA_INSTANCE_IDENTITY_USERNAME',
  'NOEMATA_INSTANCE_IDENTITY_PASSWORD',
] as const;

type EnvKey = (typeof ENV_KEYS)[number];

const USER = { NOEMATA_USERNAME: 'jane', NOEMATA_PASSWORD: '' };
const INSTANCE_IDENTITY = {
  NOEMATA_INSTANCE_IDENTITY_USERNAME: 'svc',
  NOEMATA_INSTANCE_IDENTITY_PASSWORD: '',
};

/** The variables that `validateProjectEnv` reports missing for `config` under `env`, or `[]` when it passes. */
function missingFor(
  config: Project['config'],
  env: Partial<Record<EnvKey, string>> = {},
): string[] {
  for (const key of ENV_KEYS) {
    vi.stubEnv(key, env[key]);
  }
  try {
    validateProjectEnv({ name: 'test', dir: '/tmp/test', config, local: {}, worktreeName: null });
    return [];
  } catch (error) {
    if (isMissingEnvError(error)) {
      return error.variables;
    }
    throw error;
  }
}

describe('validateProjectEnv', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('needs nothing for a project without a database', () => {
    expect(missingFor({})).toEqual([]);
  });

  it('needs the current user for a project with a database, and accepts an empty password', () => {
    const config: Project['config'] = { db: { clickhouse: { external: {} } } };
    expect({ unset: missingFor(config), set: missingFor(config, USER) }).toEqual({
      unset: ['NOEMATA_USERNAME', 'NOEMATA_PASSWORD'],
      set: [],
    });
  });

  it('needs the instance identity when a managed ClickHouse or collector reads it', () => {
    const managedClickHouse: Project['config'] = { db: { clickhouse: { binary: {} } } };
    const managedCollector: Project['config'] = {
      db: { clickhouse: { external: {} } },
      collect: { collector: { binary: {} } },
    };
    const externalCollector: Project['config'] = {
      db: { clickhouse: { external: {} } },
      collect: { collector: { external: { hosts: 'http://collector:4318' } } },
    };
    const names = ['NOEMATA_INSTANCE_IDENTITY_USERNAME', 'NOEMATA_INSTANCE_IDENTITY_PASSWORD'];
    expect({
      managedClickHouse: missingFor(managedClickHouse, USER),
      managedCollector: missingFor(managedCollector, USER),
      externalCollector: missingFor(externalCollector, USER),
      set: missingFor(managedClickHouse, { ...USER, ...INSTANCE_IDENTITY }),
    }).toEqual({
      managedClickHouse: names,
      managedCollector: names,
      externalCollector: [],
      set: [],
    });
  });
});

describe('loadProjectEnv', () => {
  it('loads `.env` into the process without secret variables', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'noemata-project-env-'));
    try {
      await writeFile(
        join(dir, '.env'),
        'NOEMATA_PROJECT_ENV_TEST=loaded\nNOEMATA_SECRET_PROJECT_ENV_TEST=token\n',
      );
      vi.stubEnv('NOEMATA_PROJECT_ENV_TEST', undefined);
      vi.stubEnv('NOEMATA_SECRET_PROJECT_ENV_TEST', undefined);
      await loadProjectEnv(
        getProjectPaths({ name: 'test', dir, config: {}, local: {}, worktreeName: null }),
      );
      expect({
        loaded: process.env.NOEMATA_PROJECT_ENV_TEST,
        secret: process.env.NOEMATA_SECRET_PROJECT_ENV_TEST,
      }).toEqual({ loaded: 'loaded', secret: undefined });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('readProjectEnv', () => {
  it('puts the process environment over `.env` without secrets or changing the process', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'noemata-project-env-'));
    try {
      await writeFile(
        join(dir, '.env'),
        'NOEMATA_PROJECT_ENV_FILE=file\nNOEMATA_PROJECT_ENV_BOTH=file\nNOEMATA_SECRET_PROJECT_ENV_TEST=token\n',
      );
      vi.stubEnv('NOEMATA_PROJECT_ENV_FILE', undefined);
      vi.stubEnv('NOEMATA_PROJECT_ENV_BOTH', 'process');
      vi.stubEnv('NOEMATA_SECRET_PROJECT_ENV_TEST', undefined);
      const env = await readProjectEnv(
        getProjectPaths({ name: 'test', dir, config: {}, local: {}, worktreeName: null }),
      );
      expect({
        file: env.NOEMATA_PROJECT_ENV_FILE,
        both: env.NOEMATA_PROJECT_ENV_BOTH,
        secret: env.NOEMATA_SECRET_PROJECT_ENV_TEST,
        processFile: process.env.NOEMATA_PROJECT_ENV_FILE,
      }).toEqual({ file: 'file', both: 'process', secret: undefined, processFile: undefined });
    } finally {
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
