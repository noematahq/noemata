import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import { readEnvFile } from '@noemata/deployment/env/env_file.ts';
import { ensureAccountCredentials } from './account_credentials.ts';

const BINARY: ProjectConfig = { db: { clickhouse: { binary: {} } }, fs: { local: {} } };
const EXTERNAL_REMOTE: ProjectConfig = {
  db: { clickhouse: { external: { hosts: 'http://ch.test:8123' } } },
  fs: { remote: {} },
};
const ENV_KEYS = [
  'NOEMATA_USERNAME',
  'NOEMATA_PASSWORD',
  'NOEMATA_INSTANCE_IDENTITY_USERNAME',
  'NOEMATA_INSTANCE_IDENTITY_PASSWORD',
];

describe('ensureAccountCredentials', () => {
  let root: string;
  let envFile: string;

  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-account-'));
    envFile = path.join(root, '.env');
    for (const key of ENV_KEYS) {
      vi.stubEnv(key, undefined);
    }
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fsp.rm(root, { recursive: true, force: true });
  });

  /** Runs the step over `.env` holding `content`, and returns the file's values afterwards. */
  async function ensure(config: ProjectConfig, content = ''): Promise<Record<string, string>> {
    await fsp.writeFile(envFile, content);
    await ensureAccountCredentials(envFile, config);
    return readEnvFile(envFile);
  }

  it('writes the `default` user as the current user and the instance identity', async () => {
    expect(await ensure(BINARY)).toEqual({
      NOEMATA_USERNAME: 'default',
      NOEMATA_PASSWORD: '',
      NOEMATA_INSTANCE_IDENTITY_USERNAME: 'default',
      NOEMATA_INSTANCE_IDENTITY_PASSWORD: '',
    });
  });

  it('copies the current user into an instance identity that is not set, and keeps one that is', async () => {
    const user = 'NOEMATA_USERNAME=jane\nNOEMATA_PASSWORD=secret\n';
    expect({
      copied: await ensure(BINARY, user),
      kept: await ensure(
        BINARY,
        `${user}NOEMATA_INSTANCE_IDENTITY_USERNAME=svc\nNOEMATA_INSTANCE_IDENTITY_PASSWORD=other\n`,
      ),
    }).toEqual({
      copied: {
        NOEMATA_USERNAME: 'jane',
        NOEMATA_PASSWORD: 'secret',
        NOEMATA_INSTANCE_IDENTITY_USERNAME: 'jane',
        NOEMATA_INSTANCE_IDENTITY_PASSWORD: 'secret',
      },
      kept: {
        NOEMATA_USERNAME: 'jane',
        NOEMATA_PASSWORD: 'secret',
        NOEMATA_INSTANCE_IDENTITY_USERNAME: 'svc',
        NOEMATA_INSTANCE_IDENTITY_PASSWORD: 'other',
      },
    });
  });

  it('writes nothing for a project that needs a username of its own, or has no database', async () => {
    expect({
      named: await ensure(EXTERNAL_REMOTE),
      noDatabase: await ensure({ fs: { local: {} } }),
    }).toEqual({ named: {}, noDatabase: {} });
  });

  it('leaves a variable that the environment sets out of `.env`', async () => {
    vi.stubEnv('NOEMATA_USERNAME', 'ci');
    vi.stubEnv('NOEMATA_PASSWORD', 'token');
    expect(await ensure(BINARY)).toEqual({});
  });

  it.each([
    'NOEMATA_INSTANCE_IDENTITY_USERNAME=service',
    'NOEMATA_INSTANCE_IDENTITY_PASSWORD=service-password',
  ])('preserves a partial instance identity: %s', async (service) => {
    const content = `NOEMATA_USERNAME=alice\nNOEMATA_PASSWORD=user-password\n${service}\n`;
    await fsp.writeFile(envFile, content);
    await ensureAccountCredentials(envFile, BINARY);
    expect(await fsp.readFile(envFile, 'utf8')).toBe(content);
  });
});
