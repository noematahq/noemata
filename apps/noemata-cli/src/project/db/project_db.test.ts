import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  startStubClickHouse,
  stubClickHouseUser,
  type StubClickHouse,
} from '@noemata/noemata-api/testing/stub_clickhouse.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { isMissingEnvError } from '../../services/service_start.ts';
import { withProjectDB } from './project_db.ts';
import { ProjectDBUnavailableError } from './project_db_errors.ts';
import { FileStoreAuthError } from './project_file_store_errors.ts';

describe('ProjectDB.access', () => {
  let clickhouse: StubClickHouse;
  let dir: string;

  beforeAll(async () => {
    // The stub rejects `mallory` as ClickHouse rejects a wrong password.
    clickhouse = await startStubClickHouse({ rejectedUsers: ['mallory'] });
  });

  afterAll(async () => {
    await clickhouse.close();
  });

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-access-'));
    // A different account than the current user, which no CLI statement uses.
    vi.stubEnv('NOEMATA_INSTANCE_IDENTITY_USERNAME', 'svc');
    vi.stubEnv('NOEMATA_INSTANCE_IDENTITY_PASSWORD', 'secret');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fsp.rm(dir, { recursive: true, force: true });
  });

  function project(): Project {
    return {
      name: 'test',
      dir,
      config: { db: { clickhouse: { external: { hosts: clickhouse.url } } } },
      local: {},
      worktreeName: null,
    };
  }

  /** Resolves access for `user`. Returns the username or the error type. */
  async function resolve(user: string | undefined): Promise<unknown> {
    vi.stubEnv('NOEMATA_USERNAME', user);
    vi.stubEnv('NOEMATA_PASSWORD', user === undefined ? undefined : 'secret');
    try {
      const access = await withProjectDB({ project: project(), logger: SILENT_LOGGER }, (db) =>
        db.access(),
      );
      return access.user.username;
    } catch (error) {
      if (isMissingEnvError(error)) {
        return 'missing env';
      }
      if (FileStoreAuthError.is(error)) {
        return `auth: ${error.reason}`;
      }
      if (ProjectDBUnavailableError.is(error)) {
        return 'unavailable';
      }
      throw error;
    }
  }

  it('resolves the current user and checks only that account', async () => {
    clickhouse.requests.splice(0);
    expect({
      user: await resolve('jane'),
      checked: clickhouse.requests.map(stubClickHouseUser),
    }).toEqual({ user: 'jane', checked: ['jane'] });
  });

  it('checks the user once and runs the statements of every connection as the user', async () => {
    vi.stubEnv('NOEMATA_USERNAME', 'jane');
    vi.stubEnv('NOEMATA_PASSWORD', 'secret');
    clickhouse.requests.splice(0);

    const users = await withProjectDB({ project: project(), logger: SILENT_LOGGER }, async (db) => {
      const options = { requestTimeout: null, coordination: async () => 'none' as const };
      const [first, second] = await Promise.all([db.connect(options), db.connect(options)]);
      await Promise.all([
        first.connection.auth.validate(null),
        second.connection.auth.validate(null),
      ]);
      return clickhouse.requests.map(stubClickHouseUser);
    });

    // One check of the user, then one statement on each of the two connections.
    expect(users).toEqual(['jane', 'jane', 'jane']);
  });

  it('refuses a user that ClickHouse rejects and a missing user', async () => {
    expect({
      rejected: await resolve('mallory'),
      missing: await resolve(undefined),
    }).toEqual({
      rejected: 'auth: invalid_credentials',
      missing: 'missing env',
    });
  });
});
