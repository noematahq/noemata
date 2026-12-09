import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { ProjectDB } from '../db/project_db.ts';
import { ProjectDBUnavailableError } from '../db/project_db_errors.ts';
import { ensureSessionTable } from './ensure_session_table.ts';

/** The lifetime of the test process; nothing aborts it. */
const signal = new AbortController().signal;

let dir: string;
let project: Project;

beforeEach(async () => {
  for (const key of ['NOEMATA_USERNAME', 'NOEMATA_INSTANCE_IDENTITY_USERNAME']) {
    vi.stubEnv(key, 'default');
  }
  for (const key of ['NOEMATA_PASSWORD', 'NOEMATA_INSTANCE_IDENTITY_PASSWORD']) {
    vi.stubEnv(key, '');
  }
  dir = await mkdtemp(join(tmpdir(), 'noemata-sessions-'));
  await mkdir(join(dir, 'config', 'server'), { recursive: true });
  project = {
    name: 'test',
    dir,
    // Nothing listens on port 9, so a connection attempt fails at once.
    config: {
      db: { clickhouse: { external: { hosts: 'http://127.0.0.1:9' } } },
      fs: { local: {} },
    },
    local: {},
    worktreeName: null,
  };
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

function serverConfig(yaml: string): Promise<void> {
  return writeFile(join(dir, 'config', 'server', 'server.overrides.yml'), yaml);
}

describe('ensureSessionTable', () => {
  it('connects to nothing for sessions outside ClickHouse', async () => {
    await serverConfig('api:\n  session:\n    storage:\n      client: {}\n');
    await expect(
      ensureSessionTable({ db: new ProjectDB(project, SILENT_LOGGER), signal }),
    ).resolves.toBe(undefined);
  });

  it('creates the table where the server stores sessions in ClickHouse', async () => {
    await serverConfig('api:\n  session:\n    storage:\n      db: {}\n');
    await expect(
      ensureSessionTable({ db: new ProjectDB(project, SILENT_LOGGER), signal }),
    ).rejects.toSatisfy(ProjectDBUnavailableError.is);
  });
});
