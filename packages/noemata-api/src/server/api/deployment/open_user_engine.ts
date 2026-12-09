import { resolveClickHouseClusterName } from '@noemata/specs/model/db/clickhouse_cluster.ts';
import { defaultDatabaseOf } from '@noemata/client/default_database.ts';
import type { FileLayer } from '@noemata/cwd/file_layer';
import type { OwnedDBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import { resolveClickHouseReadOnlyLevel } from '@noemata/specs/model/db/clickhouse_query_settings.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { ServiceUnavailableError } from '@noemata/tinyschema/oats';
import type { AuthenticatedAPIContext } from '../auth/auth_context.ts';
import type { APIContext } from '../context/api_context.ts';

/**
 * Opens an engine that renders frames as the requesting user, for online
 * validation and for commands that render headlessly. The engine reads the
 * resource ledger through `areaLayers`. The caller disposes the engine when
 * the request ends.
 */
export async function openUserEngine(
  context: APIContext & AuthenticatedAPIContext,
  areaLayers: readonly FileLayer[],
  signal: AbortSignal,
): Promise<OwnedDBEngine> {
  const [{ ClickHouseConnection }, { createClickHouseDBEngine }, { fileResourceLedger }] =
    await Promise.all([
      import('@noemata/clickhouse/client/connection.ts'),
      import('@noemata/clickhouse/shared/db/create_clickhouse_db_runtime.ts'),
      import('@noemata/clickhouse/shared/db/resources/resource_ledger_store.ts'),
    ]);
  const db = fromExternalVariant(context.config.db);
  const connection = context.client.asCurrentUser;
  if (!(connection instanceof ClickHouseConnection)) {
    throw new ServiceUnavailableError(
      `Rendering frames requires a ClickHouse backend, and this server uses ${db.type}.`,
    );
  }
  return createClickHouseDBEngine({
    cache: null,
    inMemory: null,
    dispatch: connection.dispatch,
    connection: {
      url: new URL(db.value.hosts),
      database: defaultDatabaseOf(context.config.db),
      fetch: connection.fetch,
    },
    logger: context.logger,
    deployment: context.config.deployment.name,
    ledger: fileResourceLedger({
      layers: areaLayers,
      database: defaultDatabaseOf(context.config.db),
      signal,
    }),
    requestTimeoutSeconds: db.value.request_timeout ?? null,
    readOnlyLevel: resolveClickHouseReadOnlyLevel(db.value.readonly),
    clusterName: resolveClickHouseClusterName(db.value.cluster),
    querySettings: db.value.query_settings ?? null,
  });
}
