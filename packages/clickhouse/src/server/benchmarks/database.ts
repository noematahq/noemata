import assert from 'node:assert/strict';
import { withDeadline } from '@noemata/std/abort.ts';
import { DEFAULT_CLICKHOUSE_CLUSTER } from '@noemata/specs/model/db/clickhouse_cluster.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import {
  NO_INSTALLED_RESOURCES,
  type InstalledResources,
  type InstalledRollup,
} from '@noemata/db/resources/installed_resources.ts';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import type {
  DeclaredResource,
  NamedRollupVariant,
  RollupVariant,
} from '@noemata/db/resources/db_resource.ts';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import type { ClickHouseClientLike } from '../../shared/db/clickhouse_client_like.ts';
import { createClickHouseDriver } from '../../shared/db/create_clickhouse_db_runtime.ts';
import { NO_RESOURCE_LEDGER } from '../../shared/db/resources/resource_ledger_store.ts';
import { COLLECTOR_TABLES, createCollectorTables } from '../../shared/testing/collector_tables.ts';
import { clickhouseRollupShapes } from '../../shared/db/rollup/rollup_plan.ts';
import { renderRollupTarget, renderRollupBackfill } from '../../shared/db/rollup/rollup_ddl.ts';
import { installedRollupOf } from '../../shared/db/rollup/installed_rollup.ts';
import { EPOCH } from './cases.ts';

export const logger = new ServerLoggerProvider().get();
/** The deployment of {@link driverFor}, which qualifies the rollup targets. */
const DEPLOYMENT = 'benchmark';
export async function driverFor(
  client: ClickHouseClientLike | null,
  installed: Map<string, InstalledResources>,
) {
  const testClient = client ? await import('../../shared/testing/test_client.ts') : null;
  const unavailable = () => {
    assert.fail('Replay attempted database access');
  };
  const driver = createClickHouseDriver({
    dispatch:
      client && testClient
        ? testClient.createTestDispatch(client)
        : { query: unavailable, exec: unavailable },
    connection: testClient
      ? testClient.createTestConnection()
      : { url: new URL('http://replay.invalid'), fetch: unavailable },
    logger,
    deployment: DEPLOYMENT,
    ledger: NO_RESOURCE_LEDGER,
    requestTimeoutSeconds: null,
    readOnlyLevel: 1,
    clusterName: DEFAULT_CLICKHOUSE_CLUSTER,
    querySettings: null,
  });
  return {
    ...driver,
    resources: {
      ...driver.resources,
      discover: async (tables: readonly string[]) =>
        tables.map((table) => installed.get(table) ?? NO_INSTALLED_RESOURCES),
    },
  };
}
/** The time {@link database} allows for creating the collector tables. */
const CREATE_TABLES_TIMEOUT_MS = 60_000;

/** Only the recording subprocess opens this disposable, synthetic chDB database. */
export async function database(): Promise<ClickHouseClientLike> {
  assert.notEqual(process.env.NOEMATA_CH_ENGINE, 'docker', 'Benchmarks require local chDB');
  const { createTestClient } = await import('../../shared/testing/test_client.ts');
  const client = createTestClient();
  await withDeadline(null, CREATE_TABLES_TIMEOUT_MS, (signal) =>
    createCollectorTables(client, {
      database: 'default',
      owner: null,
      engine: 'Memory',
      tables: COLLECTOR_TABLES,
      signal,
    }),
  );
  await client.command({
    query: `INSERT INTO otel_traces
    (Timestamp,TraceId,SpanId,ServiceName,SpanName,Duration,StatusCode,SpanKind,ResourceAttributes,SpanAttributes)
    SELECT fromUnixTimestamp64Milli(${EPOCH - 12 * 3600000}+toInt64(number)*15000),
      toString(number),toString(number),concat('service-',toString(number%4)),
      concat('operation-',toString(intDiv(number,20)%3)),(number%100+1)*10000000,
      if(number%11=0,'Error','Ok'),'Server',
      map('service.version','1.0','telemetry.sdk.language','nodejs','deployment.environment.name','production'),
      map('http.request.method','GET','http.route','/api/items') FROM numbers(3120)`,
  });
  await client.command({
    query: `INSERT INTO otel_metrics_gauge
    (ResourceAttributes,MetricName,TimeUnix,Value,Attributes)
    SELECT map('host.name',concat('host-',toString(number%4))),
      'system.cpu.logical.count',fromUnixTimestamp64Milli(${EPOCH - 12 * 3600000}+toInt64(number)*15000),
      8,map() FROM numbers(3120)`,
  });
  return client;
}
const TRACES_FRAME = '@opentelemetry/views/traces';
const ROLLUPS_PATH = `@frames/${TRACES_FRAME}/benchmark.resources.json`;
/** The resources file at {@link ROLLUPS_PATH}: enabled rollup entries whose fields are names. */
interface RollupDeclarations {
  resources: Record<
    string,
    {
      enabled: true;
      rollup: Omit<NamedRollupVariant, 'grain'> & {
        from: string;
        variants: Record<string, RollupVariant>;
      };
    }
  >;
}

/**
 * `files` with a resources file, hosted by the pack's traces view, that
 * declares the rollups {@link installRollups} installs. A query reads an
 * installed rollup only when an enabled entry of a resources file in the
 * store declares the rollup.
 */
export function withRollupDeclarations(files: Record<string, string>): Record<string, string> {
  const pack = JSON.parse(
    files[`@frames/${TRACES_FRAME}/acceleration.resources.json`]!,
  ) as ResourcesFileDefinition;
  const entry = pack.resources.entry_requests;
  assert(entry && 'rollup' in entry);
  const { dimensions, measures } = entry.rollup;
  assert(Array.isArray(dimensions) && Array.isArray(measures));
  assert(dimensions.every((value): value is string => typeof value === 'string'));
  // Page rollups use `as` measures; soak detectors use only named measures.
  const named = measures.filter((value): value is string => typeof value === 'string');
  const variants = { '1m': { grain: '1m' }, '5m': { grain: '5m' } };
  const declarations: RollupDeclarations = {
    resources: {
      requests: {
        enabled: true,
        rollup: {
          from: 'traces',
          dimensions: ['ServiceName'],
          measures: ['EntryAvailability', 'EntryErrorRate', 'EntryRequestCount'],
          variants,
        },
      },
      entries: {
        enabled: true,
        rollup: { from: 'entry_requests', dimensions, measures: named, variants },
      },
    },
  };
  return { ...files, [ROLLUPS_PATH]: JSON.stringify(declarations) };
}

/**
 * Installs each rollup variant that the resources file of
 * {@link withRollupDeclarations} declares in `store`, finest grain first, with
 * the shapes that resource installation derives. Each installed rollup names
 * its declaring variant as its owner and carries the hash prefix that
 * discovery reports for its shape, so the rollup offers of the declarations
 * join it. Each rollup holds the source rows
 * of `bounds`.
 */
export async function installRollups(
  client: Pick<ClickHouseClientLike, 'command'>,
  store: FrameStore,
  bounds = { fromMs: EPOCH - 12 * 3600000, toMs: EPOCH },
): Promise<Map<string, InstalledResources>> {
  const { tables, views } = await store.resourceDeclarations();
  const physical = new Map<string, string>();
  const declarations = new Map<string, DeclaredResource>();
  for (const [table, declared] of tables) {
    for (const declaration of declared) {
      if (declaration.name.startsWith(`${ROLLUPS_PATH}#`)) {
        declarations.set(declaration.name, declaration);
        physical.set(declaration.name, table);
      }
    }
  }
  assert(declarations.size > 0, `The store declares no rollup in ${ROLLUPS_PATH}`);
  const shapes = [
    // The rollups are created in the default database of the recording session.
    ...clickhouseRollupShapes({ deployment: DEPLOYMENT, tables: views, declarations }, null),
  ].map(([declaration, result]) => {
    assert('shape' in result, `${declaration}: ${JSON.stringify(result)}`);
    return { declaration, shape: result.shape };
  });
  // A cascade backfills from its finer rollup, so the finer rollup is filled first.
  shapes.sort((a, b) => a.shape.grainMs - b.shape.grainMs);
  const targets = new Map(shapes.map(({ shape }) => [shape.target, shape]));
  const installed = new Map<string, InstalledRollup[]>();
  for (const { declaration, shape } of shapes) {
    await client.command({ query: renderRollupTarget(shape).sql });
    await client.command({ query: renderRollupBackfill(shape).sql(bounds) });
    const table = physical.get(declaration)!;
    const rollups = installed.get(table) ?? [];
    rollups.push(
      installedRollupOf(shape, {
        owner: { declaration, frame_id: TRACES_FRAME },
        finer: 'rollup' in shape.source ? targets.get(shape.source.rollup.target)! : null,
        covered: bounds,
        ready: true,
        nullableColumns: new Set(),
      }),
    );
    installed.set(table, rollups);
  }
  return new Map(
    [...installed].map(([table, rollups]) => [table, { ...NO_INSTALLED_RESOURCES, rollups }]),
  );
}
