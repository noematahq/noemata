import { resolve } from 'node:path';
import { LRUCache } from 'lru-cache';
import type { DBChannel, DBChannels } from '@noemata/client/types.ts';
import type { Logger } from '@noemata/telemetry/logger';
import type { AppConfig } from '@noemata/app-config/config/app/app_config.ts';
import type { DBConfig } from '@noemata/app-config/config/db/db_config.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { createDBChannel } from './create_db_channel.ts';
import {
  LocalCoordinationRequiredError,
  RemoteCoordinationRequiredError,
} from './coordination_errors.ts';
import {
  DEFAULT_LOCAL_COORDINATION_PATH,
  localCoordinationDirectory,
} from './local_coordination_directory.ts';

/**
 * The server's {@link DBChannels} — one per process, built at startup and passed
 * down rather than reached for.
 *
 * Channels are keyed by ClickHouse address. Configs with the same address share
 * a channel even when they use different default databases. Database and
 * credentials remain target properties and do not change channel identity.
 */
export function createDBChannels({
  config,
  logger,
}: {
  config: AppConfig;
  logger: Logger;
}): DBChannels {
  const channels = new LRUCache<string, Promise<DBChannel>>({
    max: 100,
    // An evicted channel still holds native clients and their sockets, so it has
    // to be closed rather than dropped — without this the pool leaks one set per
    // eviction, with nothing left holding a reference to close them.
    dispose: (channel) => {
      void channel
        .then((open) => open.close())
        .catch((error: unknown) =>
          logger.warn(
            { error: error instanceof Error ? error.message : String(error) },
            'failed to close an evicted database channel',
          ),
        );
    },
  });

  // The CLI stores an `fs.local` head in SQLite; the server must use the same backend.
  if ('local' in config.fs && 'clickhouse_keeper' in config.coordination) {
    throw new LocalCoordinationRequiredError();
  }
  // Resolved once here so every channel this process opens agrees. Without
  // KeeperMap coordination (the default `local` backend, or a multi-tenant
  // config) the channels use machine-local SQLite coordination.
  const keeperCoordination = usesKeeperCoordination(config, logger);
  if (!keeperCoordination && 'remote' in config.fs) {
    throw new RemoteCoordinationRequiredError();
  }
  const localCoordinationPath = resolve(
    ('local' in config.coordination ? config.coordination.local.path : undefined) ??
      DEFAULT_LOCAL_COORDINATION_PATH,
  );
  const deployment = config.deployment.name;

  return {
    for(config: DBConfig): Promise<DBChannel> {
      const address = addressOf(config);
      const existing = channels.get(address);
      if (existing) {
        return existing;
      }

      // Cached before it resolves so concurrent requests for one address
      // coalesce onto a single channel rather than racing to build several.
      const opening = openChannel(config, {
        keeperCoordination,
        localCoordinationPath,
        deployment,
      }).catch((error: unknown) => {
        channels.delete(address);
        throw error;
      });
      channels.set(address, opening);
      return opening;
    },

    async close(): Promise<void> {
      const open = [...channels.values()];
      // `clear()` fires `dispose`, which closes each channel without awaiting —
      // fine for eviction, not for shutdown, so the same closes are awaited here.
      // A channel's `close` is idempotent, so running both is harmless.
      channels.clear();
      await Promise.all(
        open.map((channel) => channel.then((it) => it.close()).catch(() => undefined)),
      );
    },
  };
}

/** The origin a config routes to — the identity a channel is keyed by. */
function addressOf(config: DBConfig): string {
  const { value } = fromExternalVariant(config);
  return new URL(value.hosts).origin;
}

async function openChannel(
  config: DBConfig,
  coordination: {
    keeperCoordination: boolean;
    localCoordinationPath: string;
    /** Scopes the coordinator, which holds the head and the atomic areas of the file store. */
    deployment: string;
  },
): Promise<DBChannel> {
  const { keeperCoordination, localCoordinationPath, deployment } = coordination;
  return createDBChannel(config, {
    probe: true,
    signal: null,
    coordination: keeperCoordination
      ? { database: { name: deployment } }
      : { local: { directory: localCoordinationDirectory(localCoordinationPath, deployment) } },
  });
}

/** Whether the channels coordinate through KeeperMap. `false` selects the local coordinator. */
function usesKeeperCoordination(config: AppConfig, logger: Logger): boolean {
  if (!('clickhouse_keeper' in config.coordination)) {
    return false;
  }
  if (config.multi_tenancy.enabled) {
    logger.warn(
      'clickhouse_keeper coordination is not supported with multi-tenancy; using the local coordinator',
    );
    return false;
  }
  return true;
}
