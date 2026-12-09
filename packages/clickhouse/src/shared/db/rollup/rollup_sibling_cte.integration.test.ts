import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { packFiles } from '@noemata/frames/shared/testing/pack_files.ts';
import { q } from '@noemata/sql/query_node.ts';
import { createPackTables, PACK_TABLES } from '../../testing/pack_tables.ts';
import { createTestClient } from '../../testing/test_client.ts';
import {
  expectRead,
  RollupDifferential,
  routes,
  type RollupRead,
} from '../../testing/rollup_differential.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';

const MINUTE = 60_000;
/** Query window; the counter series start earlier, so the first bucket begins mid-series. */
const WINDOW_START = Date.UTC(2026, 0, 1, 0, 0, 0);
const WINDOW_END = WINDOW_START + 30 * MINUTE;
const CONTEXT: DBQueryContext = {
  timerange: { start: WINDOW_START, end: WINDOW_END },
  resolution: { interval: { value: 5, unit: 'minutes' } },
  interval: { value: 5, unit: 'minutes' },
};
const RESOURCES = '@frames/@opentelemetry/views/hosts/process_tree.resources.json';
const SESSION = 'rollup-sibling-cte';

/**
 * Selects the processes named by `{root:String}` and their descendants from
 * `host_processes`. Returns CPU seconds and virtual memory by bucket, host,
 * and root. The `usage` CTE filters to `members` with an `IN` subquery.
 */
const PROCESS_TREE_SQL =
  'WITH identities AS MATERIALIZED (SELECT _time_bucket AS Bucket, HostName AS Host, ProcessPid AS Pid, ' +
  'ProcessParentPid AS ParentPid, ProcessName AS Name FROM host_processes ' +
  "WHERE MetricName = 'process.memory.virtual' AND HostName != '' GROUP BY Bucket, Host, Pid, ParentPid, Name), " +
  'members AS MATERIALIZED (SELECT * FROM (WITH RECURSIVE tree AS (' +
  'SELECT Bucket, Host, Pid, Name AS Root, 0 AS Depth FROM identities WHERE Name = {root:String} ' +
  'UNION ALL SELECT i.Bucket, i.Host, i.Pid, t.Root, t.Depth + 1 FROM identities AS i ' +
  'INNER JOIN tree AS t ON i.Bucket = t.Bucket AND i.Host = t.Host AND i.ParentPid = t.Pid WHERE t.Depth < 16) ' +
  'SELECT Bucket, Host, Pid, argMax(Root, Depth) AS Root FROM tree GROUP BY Bucket, Host, Pid)), ' +
  'usage AS (SELECT _time_bucket AS Bucket, HostName AS Host, ProcessPid AS Pid, ' +
  'ProcCpuSecsDelta AS CpuSeconds, ProcVirtualBytes AS VirtualBytes FROM host_processes ' +
  "WHERE MetricName IN ('process.cpu.time', 'process.memory.virtual') AND HostName != '' " +
  'AND (HostName, ProcessPid) IN (SELECT Host, Pid FROM members) GROUP BY Bucket, Host, Pid) ' +
  'SELECT m.Bucket AS Bucket, m.Host AS Host, m.Root AS Root, toUInt32(uniqExact(m.Pid)) AS Processes, ' +
  'sum(u.CpuSeconds) AS CpuSeconds, sum(u.VirtualBytes) AS VirtualBytes ' +
  'FROM members AS m INNER JOIN usage AS u ON u.Bucket = m.Bucket AND u.Host = m.Host AND u.Pid = m.Pid ' +
  'GROUP BY Bucket, Host, Root ORDER BY Bucket, Host, Root';

/**
 * Host, PID, parent PID, executable, the first and last sample of each
 * process, and the instants at which its CPU counter drops to 0 under the same
 * `StartTimeUnix`: a `claude` tree, a `codex` process that starts inside the
 * window, and unrelated processes. In the `claude` tree, `helper` reports 0 at
 * its last sample, and `container` restarts its counter, as a Docker container
 * does under the collector's start time. `worker` drops twice in one minute.
 */
const PROCESSES: [string, number, number, string, number, number, number[]][] = [
  ['laptop', 10, 1, 'claude', -20 * MINUTE, 30 * MINUTE, []],
  ['laptop', 11, 10, 'zsh', -20 * MINUTE, 30 * MINUTE, []],
  ['laptop', 12, 11, 'node', -20 * MINUTE, 30 * MINUTE, []],
  ['laptop', 13, 12, 'helper', -20 * MINUTE, 22 * MINUTE, [21 * MINUTE + 53_000]],
  ['laptop', 14, 10, 'container', -20 * MINUTE, 30 * MINUTE, [17 * MINUTE + 13_000]],
  ['laptop', 20, 1, 'codex', 7 * MINUTE, 30 * MINUTE, []],
  ['laptop', 30, 1, 'Finder', -20 * MINUTE, 30 * MINUTE, []],
  ['desktop', 10, 1, 'claude', -20 * MINUTE, 30 * MINUTE, []],
  [
    'server',
    40,
    1,
    'worker',
    -20 * MINUTE,
    30 * MINUTE,
    [21 * MINUTE + 23_000, 21 * MINUTE + 43_000],
  ],
];

/** The instant the `node` process restarts its CPU counter with a new `StartTimeUnix`. */
const RESTART = WINDOW_START + 12 * MINUTE + 4_000;

/** Samples arrive every 10 s, 3 s after each boundary, away from bucket edges. */
const SAMPLE_MS = 10_000;

function instant(ms: number): string {
  return new Date(ms).toISOString();
}

/** The `otel_metrics_sum` rows of every process: CPU time per state, and virtual memory. */
function rows(): Record<string, unknown>[] {
  const values: Record<string, unknown>[] = [];
  for (const [host, pid, parentPid, name, from, to, drops] of PROCESSES) {
    const resource = {
      'host.name': host,
      'process.pid': String(pid),
      'process.parent_pid': String(parentPid),
      'process.executable.name': name,
    };
    // Earlier processes started an hour before their first sample; `codex` starts at its first sample.
    const started = from < 0 ? WINDOW_START + from - 60 * MINUTE : WINDOW_START + from;
    const cpu = { user: 0, system: 0 };
    for (
      let at = WINDOW_START + from + 3_000, k = 0;
      at < WINDOW_START + to;
      at += SAMPLE_MS, k++
    ) {
      const restarted = name === 'node' && at >= RESTART;
      const dropped = drops.some((offset) => at === WINDOW_START + offset);
      if ((restarted && at - SAMPLE_MS < RESTART) || dropped) {
        cpu.user = 0;
        cpu.system = 0;
      }
      // Multiples of 1/8 sum exactly, so raw deltas and rollup differences compare equal.
      // A counter that drops reports 0 at the drop and rises from there.
      if (!dropped) {
        cpu.user += ((k * 7 + pid) % 5) / 8 + 1 / 8;
        cpu.system += ((k * 3 + pid) % 3) / 8 + 1 / 8;
      }
      for (const state of ['user', 'system'] as const) {
        values.push({
          ResourceAttributes: resource,
          ServiceName: '',
          MetricName: 'process.cpu.time',
          Attributes: { state },
          StartTimeUnix: instant(restarted ? RESTART : started),
          TimeUnix: instant(at),
          Value: cpu[state],
          AggregationTemporality: 2,
          IsMonotonic: true,
        });
      }
      values.push({
        ResourceAttributes: resource,
        ServiceName: '',
        MetricName: 'process.memory.virtual',
        Attributes: {},
        StartTimeUnix: instant(started),
        TimeUnix: instant(at),
        Value: pid * 1_000 + ((k * 13) % 50),
        AggregationTemporality: 2,
        IsMonotonic: false,
      });
    }
  }
  return values;
}

/** The CPU seconds of each bucket, host, and process. */
const CPU_SQL =
  'SELECT _time_bucket AS Bucket, HostName AS Host, ProcessPid AS Pid, ProcCpuSecsDelta AS CpuSeconds ' +
  "FROM host_processes WHERE MetricName = 'process.cpu.time' GROUP BY Bucket, Host, Pid ORDER BY Bucket, Host, Pid";

/** The refusal codes of the skipped rollups that a read lists. */
const skipped = (read: RollupRead) =>
  read.uses.flatMap((use) => ('skipped_rollup' in use ? [use.skipped_rollup.code] : []));

/** The `usage` entry of a compiled process tree query. */
const usage = (sql: string) =>
  sql.slice(sql.indexOf('usage AS ('), sql.indexOf(' SELECT m.Bucket'));

/**
 * The process tree query of the shipped `host_processes` table over a rollup
 * that a resources file of `@opentelemetry/views/hosts` declares. The
 * `identities` body reads the table alone and names only dimensions, so it
 * reads the rollup. The `usage` body filters by an `IN` subquery over the
 * sibling CTE `members`; the level demand refuses a subquery filter, so the
 * body reads the source table until subquery filters are matched.
 */
describe('rollup routing of a WITH entry filtered by a sibling CTE (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let differential: RollupDifferential;
  /** Aborted when the suite's tests end. */
  const lifetime = new AbortController();

  beforeAll(async () => {
    // The pack views read the unqualified pack tables, so they live in the default database of
    // a session of this file.
    client = createTestClient({ sessionId: SESSION });
    await createPackTables(client, 'default', lifetime.signal);
    differential = await RollupDifferential.create({
      client,
      sessionId: SESSION,
      source: 'otel_metrics_sum',
      frame: '@opentelemetry/views/hosts',
      resources: RESOURCES,
      // The materialized view fills the rollup from every row.
      cutoverMs: 0,
      backfillFromMs: 0,
      insert: async (phase) => {
        if (phase === 'after') {
          await client.insert({
            table: 'otel_metrics_sum',
            values: rows(),
            format: 'JSONEachRow',
            clickhouse_settings: { date_time_input_format: 'best_effort' },
          });
        }
      },
      files: {
        ...packFiles(),
        [RESOURCES]: {
          resources: {
            process_tree: {
              enabled: true,
              rollup: {
                from: 'host_processes',
                // The dimensions `host_process_levels` reads, and `StartTimeUnix` for the cumulative counter.
                dimensions: [
                  'HostName',
                  'ProcessPid',
                  'MetricName',
                  'Attributes',
                  'ProcessName',
                  'ProcessParentPid',
                  'StartTimeUnix',
                ],
                measures: ['ProcCpuSecsDelta', 'ProcVirtualBytes'],
                variants: { '1m': { grain: '1m' } },
              },
            },
          },
        },
      },
    });
  });

  afterAll(async () => {
    lifetime.abort();
    await differential?.[Symbol.asyncDispose]();
    for (const table of PACK_TABLES) {
      await client.command({ query: `DROP TABLE IF EXISTS default.${table}` });
    }
    await client.close();
  });

  const read = (sql: string, root?: string) =>
    differential.compare(clickhouseDialect.parseOrThrow(q.uncached, sql), {
      ...CONTEXT,
      ...(root === undefined ? {} : { values: { root } }),
    });

  it('reads the CPU counter from the rollup with the raw values, from the first bucket on', async () => {
    const result = await read(CPU_SQL);
    const first = result.raw.rows.filter(({ Bucket }) => Bucket === result.raw.rows[0]!.Bucket);
    expect(first.length > 0 && first.every(({ CpuSeconds }) => Number(CpuSeconds) > 0)).toBe(true);
    // `worker` drops twice in one stored minute, and the rollup reads a single drop per row.
    const worker = (row: Record<string, unknown>) =>
      row.Host === 'server' && row.Pid === '40' && row.CpuSeconds === 17.875;
    const dropped = result.raw.rows.findIndex(worker);
    expect(dropped).toBeGreaterThan(-1);
    expect(result.routed.rows[dropped]?.CpuSeconds).toBe(17.125);
    expectRead(differential, routes(), result, (rows) => rows.toSpliced(dropped, 1));
  });

  it.each(['claude', 'codex'])('returns the raw %s process tree', async (root) => {
    const result = await read(PROCESS_TREE_SQL, root);
    expect(result.raw.rows.length).toBeGreaterThan(0);
    // `identities` reads the rollup; `usage` reads the source table.
    expectRead(differential, routes(), result);
    expect(skipped(result.routed)).toContain('inline_expression');
  });

  /**
   * The uses of the routed compile of `sql`, as `rollup` or a refusal code,
   * without executing it: ClickHouse rejects the raw statement of these
   * cases, and the raw read of this build is that statement.
   */
  const compiledUses = (sql: string) =>
    differential.routed
      .compile(clickhouseDialect.parseOrThrow(q.uncached, sql), {
        ...CONTEXT,
        values: { root: 'claude' },
      })
      .uses.map((use) => ('skipped_rollup' in use ? use.skipped_rollup.code : Object.keys(use)[0]));

  it('keeps a WITH entry in its enclosing level when a reached CTE names a row scalar', () => {
    // The rollup read of the previous build moved the subquery into the CTE that defines
    // `ProcCpuSecsDeltaPrev`, which ClickHouse resolved in `members`.
    const shadowing = PROCESS_TREE_SQL.replace(
      'FROM tree GROUP BY Bucket, Host, Pid',
      'FROM tree WHERE ProcCpuSecsDeltaPrev IS NULL GROUP BY Bucket, Host, Pid',
    );
    expect(shadowing).not.toBe(PROCESS_TREE_SQL);
    const compiled = differential.routed.compile(
      clickhouseDialect.parseOrThrow(q.uncached, shadowing),
      { ...CONTEXT, values: { root: 'claude' } },
    );
    expect(usage(compiled.sql).startsWith('usage AS (WITH')).toBe(false);
    // `identities` reads the rollup. `usage` stays in the level that keeps the WITH entry, so
    // routing sees no level of its own to refuse, and it reads the source table.
    expect(compiledUses(shadowing)).toEqual(['rollup']);
    expect(
      differential.installed.filter((rollup) => usage(compiled.sql).includes(rollup.table)),
    ).toEqual([]);
  });

  /** The process tree statement with the columns of `members` listed, filtering `usage` by `subquery`. */
  const listed = (subquery: string) =>
    PROCESS_TREE_SQL.replace('members AS MATERIALIZED (', 'members (B, H, P, R) AS MATERIALIZED (')
      .replace(
        'ON u.Bucket = m.Bucket AND u.Host = m.Host AND u.Pid = m.Pid',
        'ON u.Bucket = m.B AND u.Host = m.H AND u.Pid = m.P',
      )
      .replace(
        'm.Bucket AS Bucket, m.Host AS Host, m.Root AS Root',
        'm.B AS Bucket, m.H AS Host, m.R AS Root',
      )
      .replace('uniqExact(m.Pid)', 'uniqExact(m.P)')
      .replace('IN (SELECT Host, Pid FROM members)', `IN (${subquery})`);

  it('reads the column names listed after a WITH entry name', async () => {
    // `H` and `P` are the listed column names of `members`.
    const result = await read(listed('SELECT H, P FROM members'), 'claude');
    expect(result.raw.rows.length).toBeGreaterThan(0);
    expectRead(differential, routes(), result);
    expect(skipped(result.routed)).toContain('inline_expression');
  });

  it('compiles a subquery that names the columns of its enclosing level', () => {
    // `Host` is no column of `members`, so it names the level's `HostName AS Host`, which
    // ClickHouse rejects as a correlated subquery.
    expect(compiledUses(listed('SELECT Host, Pid FROM members'))).toEqual([
      'rollup',
      'inline_expression',
    ]);
  });
});
