import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { ViewCompiler } from '@noemata/frames/shared/db/view_compiler.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { CLICKHOUSE_COMPILER_DRIVER } from '../../testing/clickhouse_compiler_driver.ts';
import {
  PACK_OCCURRENCE_END,
  PackRouting,
  packFilesWithRollups,
} from '../../testing/pack_routing.ts';
import { createTestClient } from '../../testing/test_client.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';
import { clickhouseRollupShapes } from './rollup_plan.ts';
import type { ClickHouseRollupShape } from './rollup_shape.ts';
import { renderRollupBackfill, renderRollupTarget } from './rollup_ddl.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const WINDOW = { start: PACK_OCCURRENCE_END - 24 * HOUR, end: PACK_OCCURRENCE_END };
const METRICS = {
  ProcRssBytes: 'process.memory.usage',
  ProcThreads: 'process.threads',
  ProcOpenFds: 'process.open_file_descriptors',
} as const;
/** The `TimeUnix` types of collector-created tables: 0.157.0 and later create `DateTime`. */
const LAYOUTS = ["DateTime('UTC')", "DateTime64(9, 'UTC')"] as const;
type Layout = (typeof LAYOUTS)[number];

function timestamp(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
}

interface Process {
  host: string;
  name: string;
  pid: number;
  from: number;
  to: number;
}

/**
 * Two `node` processes on `node-a` for the whole run, a third that starts
 * when the second exits, and processes on another host and of another
 * executable that the filters exclude. Each process reports every 30 seconds,
 * `pid` × 150 ms into the scrape's second, as a scraper that stamps each
 * process when it reads it does.
 */
const PROCESSES: readonly Process[] = [
  { host: 'node-a', name: 'node', pid: 1, from: 0, to: 120 },
  { host: 'node-a', name: 'node', pid: 2, from: 0, to: 60 },
  { host: 'node-a', name: 'node', pid: 3, from: 60, to: 120 },
  { host: 'node-a', name: 'python', pid: 4, from: 0, to: 120 },
  { host: 'node-b', name: 'node', pid: 5, from: 0, to: 120 },
];

/** Samples of `process` at each 30-second step in minutes [from, to) after the start. */
function samples({ host, name, pid, from, to }: Process, layout: Layout) {
  const start = PACK_OCCURRENCE_END - 3 * HOUR;
  const rows = [];
  for (let step = from * 2; step < to * 2; step++) {
    const level = pid * 1_000 + ((step * 37) % 101);
    for (const [index, metric] of Object.values(METRICS).entries()) {
      rows.push({
        ServiceName: '',
        MetricName: metric,
        Attributes: {},
        ResourceAttributes: {
          'host.name': host,
          'process.pid': String(pid),
          'process.executable.name': name,
        },
        TimeUnix: timestamp(start + step * 30_000 + (layout === "DateTime('UTC')" ? 0 : pid * 150)),
        StartTimeUnix: timestamp(start - HOUR),
        Value: level * 10 ** index,
        AggregationTemporality: 2,
        IsMonotonic: false,
      });
    }
  }
  return rows;
}

describe.each(LAYOUTS)('host_process_peaks over TimeUnix %s', (layout) => {
  const source = `otel_metrics_sum_peaks_${crypto.randomUUID().replaceAll('-', '')}`;
  const lifetime = new AbortController();
  const shapes: ClickHouseRollupShape[] = [];
  let client: ClickHouseClientLike;
  let routing: PackRouting;
  let instance: ViewInstanceNode;
  let raw: ViewCompiler;

  beforeAll(async () => {
    client = createTestClient({ sessionId: 'host-process-peaks' });
    await client.command({
      query: `CREATE DATABASE IF NOT EXISTS ${CLICKHOUSE_COMPILER_DRIVER.deployment}`,
    });
    await client.command({
      query: `CREATE TABLE ${source} (
        ResourceAttributes Map(LowCardinality(String), String), ResourceSchemaUrl String,
        ScopeName String, ScopeVersion String, ScopeAttributes Map(LowCardinality(String), String),
        ScopeDroppedAttrCount UInt32, ScopeSchemaUrl String, ServiceName LowCardinality(String),
        MetricName LowCardinality(String), MetricDescription String, MetricUnit String,
        Attributes Map(LowCardinality(String), String), StartTimeUnix DateTime('UTC'),
        TimeUnix ${layout}, Value Float64, Flags UInt32,
        \`Exemplars.FilteredAttributes\` Array(Map(LowCardinality(String), String)),
        \`Exemplars.TimeUnix\` Array(DateTime('UTC')), \`Exemplars.Value\` Array(Float64),
        \`Exemplars.SpanId\` Array(String), \`Exemplars.TraceId\` Array(String),
        AggregationTemporality Int32, IsMonotonic Bool
      ) ENGINE = MergeTree ORDER BY (ServiceName, MetricName, TimeUnix)`,
      abort_signal: lifetime.signal,
    });
    await client.insert({
      table: source,
      values: PROCESSES.flatMap((process) => samples(process, layout)),
      format: 'JSONEachRow',
      abort_signal: lifetime.signal,
    });

    const files = Object.fromEntries(
      Object.entries(packFilesWithRollups()).map(([path, text]) => [
        path,
        typeof text === 'string' ? text.replaceAll('otel_metrics_sum', source) : text,
      ]),
    );
    routing = await PackRouting.create(files);
    const { tables, views } = await routing.store.resourceDeclarations();
    const declarations = new Map(
      [...tables.values()]
        .flat()
        .filter((declaration) => declaration.name.includes('#host_process_peaks'))
        .map((declaration) => [declaration.name, declaration]),
    );
    const { deployment } = CLICKHOUSE_COMPILER_DRIVER;
    for (const result of clickhouseRollupShapes(
      { deployment, tables: views, declarations },
      deployment,
    ).values()) {
      if (!('shape' in result)) {
        throw new Error(result.refused.join('\n'));
      }
      shapes.push(result.shape);
    }
    // The 5m variant backfills from the 1m variant, so the 1m variant installs first.
    shapes.sort((a, b) => a.grainMs - b.grainMs);
    expect(shapes.map(({ grainMs }) => grainMs)).toEqual([MINUTE, 5 * MINUTE]);
    for (const shape of shapes) {
      await client.command({ query: renderRollupTarget(shape).sql });
      // The samples are older than the variant's retention, so a TTL merge would delete them.
      await client.command({ query: `SYSTEM STOP MERGES ${shape.target}` });
      await client.command({
        query: renderRollupBackfill(shape).sql({ fromMs: WINDOW.start, toMs: WINDOW.end }),
      });
    }

    const declaration = [...declarations.values()][0]!;
    instance = new ViewInstanceNode(
      await routing.store.resolveResourceInvocation(declaration.table.split('#')[0]!),
      null,
      TEST_NODE_HOST,
    );
    raw = new ViewCompiler(CLICKHOUSE_COMPILER_DRIVER, () => undefined, {
      now: () => PACK_OCCURRENCE_END + HOUR,
    });
  });

  afterAll(async () => {
    lifetime.abort();
    routing?.[Symbol.dispose]();
    for (const shape of shapes) {
      await client.command({ query: `DROP TABLE IF EXISTS ${shape.target}` });
    }
    await client.command({ query: `DROP TABLE IF EXISTS ${source}` });
    await client.close();
  });

  /** The rows of a query on `host_processes`, and the rollup the compile read. */
  async function read(
    compiler: ViewCompiler,
    measures: (keyof typeof METRICS)[],
    groupBy: string[],
    context: DBQueryContext,
  ) {
    const node = structuredQueryToNode({
      select: [...groupBy, ...measures],
      from: 'host_processes',
      where: `HostName = 'node-a' AND ProcessName = 'node' AND MetricName IN (${measures
        .map((measure) => `'${METRICS[measure]}'`)
        .join(', ')})`,
      ...(groupBy.length === 0 ? {} : { group_by: groupBy, order_by: groupBy.join(', ') }),
    });
    const compiled = compiler.compileStatement(instance, node, context);
    const rendered = renderCompiledQuery(compiled, clickhouseDialect);
    const result = await client.query({
      query: rendered.sql,
      query_params: rendered.parameters,
      format: 'JSONEachRow',
      abort_signal: lifetime.signal,
    });
    const rollup = compiled.resources.uses.find((use) => 'rollup' in use);
    return {
      rows: await result.json<Record<string, unknown>>(),
      read: rollup !== undefined && 'rollup' in rollup ? rollup.rollup.name : null,
    };
  }

  /** The largest per-second sum over the `node` processes on `node-a`, by metric index. */
  function expectedPeak(index: number): number {
    const totals = new Map<string, number>();
    for (const process of PROCESSES.filter(
      ({ host, name }) => host === 'node-a' && name === 'node',
    )) {
      for (const row of samples(process, layout).filter(
        ({ MetricName }) => MetricName === Object.values(METRICS)[index],
      )) {
        const second = row.TimeUnix.slice(0, 19);
        totals.set(second, (totals.get(second) ?? 0) + row.Value);
      }
    }
    return Math.max(...totals.values());
  }

  it('reads the window peaks per second from the rollup as the raw rows compute them', async () => {
    const context: DBQueryContext = { timerange: WINDOW };
    const measures = Object.keys(METRICS) as (keyof typeof METRICS)[];
    const [fromTable, fromRollup] = await Promise.all([
      read(raw, measures, [], context),
      read(routing.compiler, measures, [], context),
    ]);
    expect(fromTable.read).toBe(null);
    expect(fromRollup.read).toBe('noemata.noemata_rollup_host_process_peaks_5m_86a1dc');
    expect(fromTable.rows).toEqual([
      { ProcRssBytes: expectedPeak(0), ProcThreads: expectedPeak(1), ProcOpenFds: expectedPeak(2) },
    ]);
    expect(fromRollup.rows).toEqual(fromTable.rows);
  });

  it.each(['ProcRssBytes', 'ProcOpenFds'] as const)(
    'reads the 5-minute %s chart from the rollup as the raw rows compute it',
    async (measure) => {
      const interval = { value: 5, unit: 'minutes' as const };
      const context: DBQueryContext = { timerange: WINDOW, interval, resolution: { interval } };
      const [fromTable, fromRollup] = await Promise.all([
        read(raw, [measure], ['_time_bucket'], context),
        read(routing.compiler, [measure], ['_time_bucket'], context),
      ]);
      expect(fromTable.read).toBe(null);
      expect(fromRollup.read).toBe('noemata.noemata_rollup_host_process_peaks_5m_86a1dc');
      expect(fromTable.rows).toHaveLength(24);
      expect(fromRollup.rows).toEqual(fromTable.rows);
    },
  );
});
