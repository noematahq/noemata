/**
 * Direct benchmark: planner-on (executeInMemoryPlan) vs planner-off
 * (executeWithExternalTables against chDB). No vitest, no test framework.
 * Runs N iterations per query per mode after warm-up, reports p50/p95 and
 * mean.
 */
/* eslint-disable no-console -- benchmark script writes its results to stdout */
import { performance } from 'node:perf_hooks';
import { int32, utf8, Table as ArrowTable } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { executeInMemoryPlan } from '@noemata/frames/shared/db/execute_in_memory_plan.ts';
import { inMemorySchemas } from '@noemata/frames/shared/db/in_memory_schema.ts';
import { Table } from '@noemata/table/table.ts';
import { createTestConnection } from '@noemata/clickhouse/shared/testing/test_client.ts';
import { dataTableToClickHouseExternal } from '@noemata/clickhouse/shared/db/clickhouse_external_table.ts';
import { executeWithExternalTables } from '@noemata/clickhouse/shared/db/execute_with_external_tables.ts';

process.env.NOEMATA_CH_ENGINE ??= 'chdb';

const SIZES = [100, 1_000, 10_000, 100_000];
const ITERS = 40;
const WARMUP = 5;
// Measured round-trip against the shared GCP ClickHouse instance
// (via `pnpm port-forward up`, 20-sample warm p50). A single
// SELECT `1` takes ~60 ms on this path — TLS + k8s port-forward overhead
// dominates a real query's server-side cost for small results. Added to
// the local chDB `remote` timings to simulate a networked ClickHouse.
const NETWORK_RTT_MS = 60;

function makeTable(rows: number): Table {
  const id = new Array<number>(rows);
  const service = new Array<string>(rows);
  const value = new Array<number>(rows);
  const flag = new Array<number>(rows);
  const services = ['cart', 'checkout', 'payments', 'web', 'search'];
  for (let i = 0; i < rows; i += 1) {
    id[i] = i;
    service[i] = services[i % services.length]!;
    value[i] = (i * 37) % 1000;
    flag[i] = i % 2;
  }
  const table = Table.fromArrays(
    { id, service, value, flag },
    { types: { id: int32(), service: utf8(), value: int32(), flag: int32() } },
  );
  // Non-nullable fields, as a ClickHouse result carries them; a nullable
  // operand sends a parsed `toString` to the database.
  const arrow = table.toArrow();
  return Table.fromArrow(
    new ArrowTable(
      {
        ...arrow.schema,
        fields: arrow.schema.fields.map((field) => ({ ...field, nullable: false })),
      },
      arrow.children,
    ),
  );
}

interface QueryCase {
  name: string;
  sql: string;
}

const CASES: QueryCase[] = [
  { name: 'projection + filter', sql: 'SELECT id, service, value FROM t WHERE flag = 1' },
  { name: 'sort + limit', sql: 'SELECT id, value FROM t ORDER BY value DESC LIMIT 100' },
  { name: 'group by string', sql: 'SELECT service, count() AS n FROM t GROUP BY service' },
  {
    name: 'row_number over partition',
    sql: 'SELECT service, id, row_number() OVER (PARTITION BY service ORDER BY value) AS rn FROM t',
  },
  {
    name: 'window sum',
    sql: 'SELECT service, id, sum(value) OVER (PARTITION BY service) AS s FROM t',
  },
  { name: 'binary arith', sql: 'SELECT id, value * 2 + flag AS derived FROM t' },
  { name: 'divide + modulo', sql: 'SELECT id, value / 7 AS q, value % 7 AS r FROM t' },
  { name: 'toString', sql: 'SELECT id, toString(value / 7) AS s FROM t' },
];

function summarize(samples: number[]): { mean: number; p50: number; p95: number } {
  const sorted = [...samples].sort((a, b) => a - b);
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  const p = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
  return { mean, p50: p(0.5), p95: p(0.95) };
}

async function main(): Promise<void> {
  for (const N of SIZES) {
    console.log(`\n=== ${N.toLocaleString()} rows ===`);
    await runSize(N);
  }
  process.exit(0);
}

async function runSize(N: number): Promise<void> {
  const table = makeTable(N);
  const tables = new Map([['t', table]]);
  const schemas = inMemorySchemas(tables);
  const connection = createTestConnection();
  const controller = new AbortController();

  const results: Array<{
    name: string;
    local: ReturnType<typeof summarize>;
    remote: ReturnType<typeof summarize>;
    localRows: number;
    remoteRows: number;
  }> = [];

  for (const { name, sql } of CASES) {
    const node = clickhouseDialect.parseOrThrow(q.uncached, sql);
    const { plan, parameters } = planInMemoryQuery(node, schemas, {}, clickhouseDialect);
    if (!isInMemoryPlan(plan)) {
      console.log(`SKIP (refused): ${name} — ${plan.remote.reason}`);
      continue;
    }
    const external = [dataTableToClickHouseExternal('t', table)];
    // Warm-up.
    for (let i = 0; i < WARMUP; i += 1) {
      executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null });
    }
    for (let i = 0; i < WARMUP; i += 1) {
      await executeWithExternalTables(
        { query: sql, signal: controller.signal },
        external,
        connection,
        { text: sql, executed: sql },
        { work: { kind: 'panel' } },
      );
    }
    const localSamples: number[] = [];
    for (let i = 0; i < ITERS; i += 1) {
      const start = performance.now();
      const out = executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null });
      localSamples.push(performance.now() - start);
      if (i === 0) {
        results.push({
          name,
          local: undefined as never,
          remote: undefined as never,
          localRows: out.numRows,
          remoteRows: 0,
        });
      }
    }
    const remoteSamples: number[] = [];
    for (let i = 0; i < ITERS; i += 1) {
      const start = performance.now();
      const out = await executeWithExternalTables(
        { query: sql, signal: controller.signal },
        external,
        connection,
        { text: sql, executed: sql },
        { work: { kind: 'panel' } },
      );
      remoteSamples.push(performance.now() - start);
      if (i === 0) {
        results[results.length - 1]!.remoteRows = out.numRows;
      }
    }
    const entry = results[results.length - 1]!;
    entry.local = summarize(localSamples);
    entry.remote = summarize(remoteSamples);
    entry.name = name;
  }

  console.log(
    `  ${ITERS} iters/mode after ${WARMUP} warm-up; +${NETWORK_RTT_MS}ms RTT-adjusted remote`,
  );
  console.log(
    'query'.padEnd(28),
    'local p50'.padStart(11),
    'local p95'.padStart(11),
    'chdb p50'.padStart(11),
    'chdb+RTT p50'.padStart(14),
    'speedup(RTT)'.padStart(14),
    'rows'.padStart(10),
  );
  for (const { name, local, remote, localRows, remoteRows } of results) {
    const remoteWithRtt = remote.p50 + NETWORK_RTT_MS;
    const speedup = remoteWithRtt / local.p50;
    console.log(
      name.padEnd(28),
      `${local.p50.toFixed(2)}ms`.padStart(11),
      `${local.p95.toFixed(2)}ms`.padStart(11),
      `${remote.p50.toFixed(2)}ms`.padStart(11),
      `${remoteWithRtt.toFixed(2)}ms`.padStart(14),
      `${speedup.toFixed(1)}x`.padStart(14),
      `${localRows}/${remoteRows}`.padStart(10),
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
