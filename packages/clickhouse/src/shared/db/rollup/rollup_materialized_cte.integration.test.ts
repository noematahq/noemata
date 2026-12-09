import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { q } from '@noemata/sql/query_node.ts';
import { createTestClient } from '../../testing/test_client.ts';
import { expectRead, RollupDifferential, routes } from '../../testing/rollup_differential.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';

const MINUTE = 60_000;
const WINDOW_START = Date.UTC(2026, 0, 1, 0, 0, 0);
const WINDOW_END = WINDOW_START + 10 * MINUTE;
const RESOURCES = '@frames/views/procs/acceleration.resources.json';

const SCALARS = {
  Seen: 'count()',
  ProcRss: "maxIf(Value, MetricName = 'process.memory.usage')",
  ProcCpu: "maxIf(Value, MetricName = 'process.cpu.time')",
};

/** pid, parent pid, executable: claude → zsh → node → claude, codex, and an unrelated process. */
const PROCESSES: [string, string, string][] = [
  ['10', '1', 'claude'],
  ['11', '10', 'zsh'],
  ['12', '11', 'node'],
  ['13', '12', 'claude'],
  ['20', '1', 'codex'],
  ['30', '1', 'Finder'],
];

const IDENTITIES =
  'identities AS (SELECT _time_bucket AS b, HostName AS h, ProcessPid AS pid, ProcessParentPid AS ppid, ' +
  'ProcessName AS exe FROM procs GROUP BY b, h, pid, ppid, exe)';
const LEVELS =
  'levels AS (SELECT _time_bucket AS b, HostName AS h, ProcessPid AS pid, ProcRss AS rss, ProcCpu AS cpu ' +
  'FROM procs GROUP BY b, h, pid)';
const TREE =
  "(WITH RECURSIVE tree AS (SELECT b, h, pid, exe AS root, 0 AS depth FROM identities WHERE exe IN ('claude', 'codex') " +
  'UNION ALL SELECT i.b, i.h, i.pid, t.root, t.depth + 1 FROM identities AS i INNER JOIN tree AS t ' +
  'ON i.b = t.b AND i.h = t.h AND i.ppid = t.pid WHERE t.depth < 12) ' +
  'SELECT b, h, pid, argMax(root, depth) AS root FROM tree GROUP BY b, h, pid)';
const FOOTPRINT =
  `SELECT m.root AS Root, uniqExact(m.pid) AS Processes, max(l.rss) AS PeakRss FROM ${TREE} AS m ` +
  'INNER JOIN levels AS l ON l.b = m.b AND l.h = m.h AND l.pid = m.pid GROUP BY Root ORDER BY Root';

/** The process-tree statement with a plain identity CTE, and with a materialized one. */
const QUERIES: [string, string][] = [
  ['a plain identity CTE', `WITH ${IDENTITIES}, ${LEVELS} ${FOOTPRINT}`],
  [
    'a materialized identity CTE',
    `WITH ${IDENTITIES.replace('identities AS (', 'identities AS MATERIALIZED (')}, ${LEVELS} ${FOOTPRINT}`,
  ],
];

/**
 * Two CTE bodies that each read the view table alone and name only its
 * columns and scalars, around a recursive subquery that reads one of them.
 * The statement's own `WITH` belongs to the root level, which reads no view
 * table; each body is a level of its own that reads one rollup.
 */
describe('rollup reads from CTE bodies around a recursive subquery (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let source = '';
  let differential: RollupDifferential;

  beforeAll(async () => {
    client = createTestClient();
    source = uniqueTestPrefix('otel_process_tree');
    await client.command({
      query: `CREATE TABLE ${source} (
        TimeUnix DateTime64(9, 'UTC'), HostName String, ProcessPid String, ProcessParentPid String,
        ProcessName String, MetricName String, Value Float64
      ) ENGINE = MergeTree ORDER BY (HostName, TimeUnix)`,
    });
    const rows: Record<string, unknown>[] = [];
    for (let at = WINDOW_START, k = 0; at < WINDOW_END; at += 30_000, k++) {
      for (const [pid, ppid, exe] of PROCESSES) {
        const process = {
          TimeUnix: new Date(at).toISOString().replace('T', ' ').replace('Z', ''),
          HostName: 'laptop',
          ProcessPid: pid,
          ProcessParentPid: ppid,
          ProcessName: exe,
        };
        rows.push({
          ...process,
          MetricName: 'process.memory.usage',
          Value: Number(pid) * 1000 + k,
        });
        rows.push({ ...process, MetricName: 'process.cpu.time', Value: k * 0.5 });
      }
    }
    differential = await RollupDifferential.create({
      client,
      source,
      frame: 'views/procs',
      // The materialized views fill the rollups from every row.
      cutoverMs: 0,
      backfillFromMs: 0,
      insert: async (phase) => {
        if (phase === 'after') {
          await client.insert({ table: source, values: rows, format: 'JSONEachRow' });
        }
      },
      files: {
        '@frames/views/procs.frame.json': {
          view: {
            tables: { procs: { table: { from: source, timestamp: 'TimeUnix', with: SCALARS } } },
          },
        },
        [RESOURCES]: {
          resources: {
            process_tree: {
              enabled: true,
              rollup: {
                from: 'procs',
                dimensions: ['HostName', 'ProcessPid', 'ProcessParentPid', 'ProcessName'],
                measures: ['Seen'],
                variants: { '1m': { grain: '1m' } },
              },
            },
            process_levels: {
              enabled: true,
              rollup: {
                from: 'procs',
                dimensions: ['HostName', 'ProcessPid'],
                measures: ['ProcRss', 'ProcCpu'],
                variants: { '1m': { grain: '1m' } },
              },
            },
          },
        },
      },
    });
  });

  afterAll(async () => {
    await differential?.[Symbol.asyncDispose]();
    await client.command({ query: `DROP TABLE IF EXISTS ${source}` });
    await client.close();
  });

  const CONTEXT: DBQueryContext = {
    timerange: { start: WINDOW_START, end: WINDOW_END },
    resolution: { interval: { value: 5, unit: 'minutes' } },
    interval: { value: 5, unit: 'minutes' },
  };

  it.each(QUERIES)('reads each rollup once for %s, with the raw rows', async (_, statement) => {
    const result = await differential.compare(
      clickhouseDialect.parseOrThrow(q.uncached, statement),
      CONTEXT,
    );
    const reads = (sql: string, table: string) => sql.split(`FROM ${table}`).length - 1;
    const materialized = statement.includes('AS MATERIALIZED');
    expect({
      raw: {
        source: reads(result.raw.sql, source),
        materialized: result.raw.sql.includes('AS MATERIALIZED'),
      },
      routed: result.routed.sql.includes('AS MATERIALIZED'),
    }).toEqual({ raw: { source: 2, materialized }, routed: materialized });
    expect(result.raw.rows).toEqual([
      { Root: 'claude', Processes: 4, PeakRss: 13_019 },
      { Root: 'codex', Processes: 1, PeakRss: 20_019 },
    ]);
    // `identities` reads `process_tree`, and `levels` reads `process_levels`.
    expectRead(differential, routes('none', 2), result);
    expect({
      source: reads(result.routed.sql, source),
      tree: reads(result.routed.sql, differential.target(`${RESOURCES}#process_tree/1m`)),
      levels: reads(result.routed.sql, differential.target(`${RESOURCES}#process_levels/1m`)),
    }).toEqual({ source: 0, tree: 1, levels: 1 });
  });

  it('evaluates a materialized body once per statement with the default query settings', async () => {
    // Inlined twice, the body draws two different values; materialized, both reads see one.
    const result = await differential.raw.read(
      clickhouseDialect.parseOrThrow(
        q.uncached,
        'WITH r AS MATERIALIZED (SELECT rand64() AS x FROM procs LIMIT 1) ' +
          'SELECT a.x = b.x AS same FROM r AS a CROSS JOIN r AS b',
      ),
      CONTEXT,
    );
    expect(result.rows).toEqual([{ same: 1 }]);
  });
});
