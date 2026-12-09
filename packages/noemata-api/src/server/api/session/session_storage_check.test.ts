import { describe, expect, it } from 'vitest';
import { DBStorageTableError } from '@noemata/client/storage/errors.ts';
import type { DBChannels } from '@noemata/client/types.ts';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import { testAppSingleTenantConfig } from '@noemata/app-config/testing/test_app_config.ts';
import type { AnyAuth } from '@noemata/specs/model/auth/auth.ts';
import { DBSessionStoreAdapter } from './db_session_store.ts';
import { checkSessionStorageAtStartup, storesSessionsInDatabase } from './session_storage_check.ts';

type Storage = SingleTenantAppConfig['api']['session']['storage'];

const SERVICE = { basic: { username: 'svc', password: 'secret' } };

function configWith(storage: Storage): SingleTenantAppConfig {
  return {
    ...testAppSingleTenantConfig,
    db: { clickhouse: { hosts: 'http://127.0.0.1:9', instance_identity: SERVICE } },
    api: {
      ...testAppSingleTenantConfig.api,
      session: { ...testAppSingleTenantConfig.api.session, storage },
    },
  };
}

/** Channels whose session table records the identity of every call and answers from `rows`. */
function recordingChannels(options: { missing: boolean }) {
  const calls: { auth: AnyAuth; method: string }[] = [];
  const rows = new Map<string, string>();
  const channels = {
    for: async () => ({
      as: ({ auth }: { auth: AnyAuth }) => ({
        storage: () => ({
          unique: () => {
            const call = async <T>(method: string, run: () => T): Promise<T> => {
              calls.push({ auth, method });
              if (options.missing) {
                throw new DBStorageTableError({
                  code: 'not_initialized',
                  table: 'noemata_sessions',
                });
              }
              return run();
            };
            return {
              has: ({ sid }: { sid: string }) => call('has', () => ({ found: rows.has(sid) })),
              insert: ({ sid, session }: { sid: string; session: string }) =>
                call('insert', () => {
                  rows.set(sid, session);
                  return { upsert: false };
                }),
              get: ({ sid }: { sid: string }) =>
                call('get', () => ({ document: { sid, session: rows.get(sid)! } })),
              delete: ({ sid }: { sid: string }) =>
                call('delete', () => ({ deleted: rows.delete(sid) })),
            };
          },
        }),
      }),
    }),
    close: async () => {},
  } as unknown as DBChannels;
  return { channels, calls };
}

describe('storesSessionsInDatabase', () => {
  it('is true for the `db` storage only', () => {
    const storages: Storage[] = [{ db: {} }, { client: {} }, { memory: {} }];
    expect(storages.map((storage) => storesSessionsInDatabase(configWith(storage)))).toEqual([
      true,
      false,
      false,
    ]);
  });
});

describe('checkSessionStorageAtStartup', () => {
  it('reads the sessions table as the instance identity', async () => {
    const { channels, calls } = recordingChannels({ missing: false });
    await checkSessionStorageAtStartup({
      config: configWith({ db: {} }),
      channels,
    });
    expect(calls).toEqual([{ auth: SERVICE.basic, method: 'has' }]);
  });

  it('refuses a missing sessions table, naming the command to run', async () => {
    const { channels } = recordingChannels({ missing: true });
    await expect(
      checkSessionStorageAtStartup({
        config: configWith({ db: {} }),
        channels,
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof DBStorageTableError &&
        error.code === 'not_initialized' &&
        error.message.includes('noemata config'),
    );
  });

  it('reads nothing where sessions are not stored in ClickHouse', async () => {
    const { channels, calls } = recordingChannels({ missing: true });
    await checkSessionStorageAtStartup({
      config: configWith({ client: {} }),
      channels,
    });
    expect(calls).toEqual([]);
  });
});

describe('DBSessionStoreAdapter', () => {
  it('writes, reads, and deletes the session of a logged-in user as the instance identity', async () => {
    const key = '0'.repeat(64);
    const { channels, calls } = recordingChannels({ missing: false });
    const adapter = new DBSessionStoreAdapter(channels, key);
    const context = { config: configWith({ db: {} }), tenantId: 'default' };
    const session = {
      user: { username: 'alice', password: null },
      cookie: { originalMaxAge: null },
    } as never;

    await adapter.set(context, 'sid-1', session);
    expect(await adapter.get(context, 'sid-1')).toMatchObject({
      user: { username: 'alice', password: null },
    });
    await adapter.destroy(context, 'sid-1');
    expect(calls.map(({ auth, method }) => [method, auth])).toEqual([
      ['insert', SERVICE.basic],
      ['get', SERVICE.basic],
      ['delete', SERVICE.basic],
    ]);
  });
});
