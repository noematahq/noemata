import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_S,
  type DBConfig,
} from '@noemata/app-config/config/db/db_config.ts';
import { ClickHouseChannel } from '@noemata/clickhouse/client/channel.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import type { AppConfig } from '@noemata/app-config/config/app/app_config.ts';
import { TEST_INSTANCE_IDENTITY } from '@noemata/deployment/auth/testing/test_instance_identity.ts';
import {
  LocalCoordinationRequiredError,
  RemoteCoordinationRequiredError,
} from './coordination_errors.ts';
import { createDBChannels } from './create_db_channels.ts';

const logger = new ServerLoggerProvider({ level: 'error' }).get();
const config = {
  deployment: { name: 'prod' },
  coordination: { local: { path: '/workspace/.data/coordination' } },
  fs: { local: {} },
  multi_tenancy: { enabled: false },
} as AppConfig;

function db(overrides: Partial<DBConfig['clickhouse']> = {}): DBConfig {
  return {
    clickhouse: {
      hosts: 'http://ch.test:8123',
      instance_identity: TEST_INSTANCE_IDENTITY,
      ...overrides,
    },
  };
}

describe('createDBChannels', () => {
  it('gives the local coordinator a directory scoped by the deployment name', async () => {
    const open = vi.spyOn(ClickHouseChannel, 'open');
    const channels = createDBChannels({ config, logger });
    try {
      await channels.for(db({ default_database: 'team' }));
      expect(open).toHaveBeenCalledWith(
        expect.objectContaining({
          coordination: { local: { directory: '/workspace/.data/coordination/prod' } },
        }),
        null,
      );
    } finally {
      await channels.close();
    }
  });

  it('names the deployment database for Keeper coordination and no account', async () => {
    const open = vi.spyOn(ClickHouseChannel, 'open');
    const channels = createDBChannels({
      config: {
        ...config,
        fs: { remote: {} },
        coordination: { clickhouse_keeper: {} },
      } as AppConfig,
      logger,
    });
    try {
      await channels.for(db());
      expect(open).toHaveBeenCalledWith(
        expect.objectContaining({ coordination: { clickhouse_keeper: { database: 'prod' } } }),
        null,
      );
    } finally {
      await channels.close();
      open.mockRestore();
    }
  });

  it('refuses fs.remote with the local coordinator', () => {
    expect(() =>
      createDBChannels({ config: { ...config, fs: { remote: {} } } as AppConfig, logger }),
    ).toThrow(RemoteCoordinationRequiredError);
  });

  it('refuses fs.local with Keeper coordination', () => {
    expect(() =>
      createDBChannels({
        config: { ...config, coordination: { clickhouse_keeper: {} } } as AppConfig,
        logger,
      }),
    ).toThrow(LocalCoordinationRequiredError);
  });

  it('materializes the documented request timeout on the native client', async () => {
    const open = vi.spyOn(ClickHouseChannel, 'open');
    const channels = createDBChannels({ config, logger });
    try {
      await channels.for(db());
      expect(open).toHaveBeenCalledWith(
        expect.objectContaining({ request_timeout: DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_S }),
        null,
      );
    } finally {
      await channels.close();
      open.mockRestore();
    }
  });

  it('passes an explicit request timeout to the native client', async () => {
    const open = vi.spyOn(ClickHouseChannel, 'open');
    const channels = createDBChannels({ config, logger });
    try {
      await channels.for(db({ request_timeout: 120 }));
      expect(open).toHaveBeenCalledWith(expect.objectContaining({ request_timeout: 120 }), null);
    } finally {
      await channels.close();
      open.mockRestore();
    }
  });

  it('shares one channel across configs that reach the same address', async () => {
    // The default database sits *below* the address, so splitting on it would
    // split the governance the address is supposed to have — two pools, two
    // limits, against one ClickHouse.
    const channels = createDBChannels({ config, logger });
    try {
      const [a, b] = await Promise.all([
        channels.for(db({ default_database: 'x' })),
        channels.for(db({ default_database: 'y' })),
      ]);

      expect(a).toBe(b);
      expect(a.address).toBe('http://ch.test:8123');
    } finally {
      await channels.close();
    }
  });

  it('opens a channel per distinct address', async () => {
    const channels = createDBChannels({ config, logger });
    try {
      const a = await channels.for(db());
      const b = await channels.for(db({ hosts: 'http://other.test:8123' }));

      expect(a).not.toBe(b);
      expect([a.address, b.address]).toEqual(['http://ch.test:8123', 'http://other.test:8123']);
    } finally {
      await channels.close();
    }
  });

  it('closes the channels it opened', async () => {
    // Nothing else holds a reference, so a channel that is dropped rather than
    // closed strands its native clients and their sockets.
    const channels = createDBChannels({ config, logger });
    const channel = await channels.for(db());
    const close = vi.spyOn(channel, 'close');

    await channels.close();

    expect(close).toHaveBeenCalled();
    // A later request opens a fresh channel rather than handing back the closed one.
    const reopened = createDBChannels({ config, logger });
    try {
      expect(await reopened.for(db())).not.toBe(channel);
    } finally {
      await reopened.close();
    }
  });
});
