/* eslint-disable no-console -- Benchmark output is the machine-readable result. */
import assert from 'node:assert/strict';
import { dictionary, float64, int32, utf8 } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { encodeArrowIPC } from '@noemata/table/arrow_ipc.ts';
import { SharedArena } from '@noemata/table/shared_arena.ts';
import { ArenaResultSize } from '@noemata/table/arena_result_size.ts';
import { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { q } from '@noemata/sql/query_node.ts';
import { CLICKHOUSE_IN_MEMORY_RULES } from '@noemata/clickhouse-sql/in_memory_rules.ts';
import { CLICKHOUSE_STATEMENT_AST } from '@noemata/clickhouse-sql/statement_ast_dialect.ts';
import { inMemorySchemas } from '@noemata/frames/shared/db/in_memory_schema.ts';
import { isInMemoryRefusal } from '@noemata/frames/shared/db/in_memory_statement_program.ts';
import { InMemoryPlanProgram } from '@noemata/frames/shared/db/in_memory_plan_program.ts';
import { registerStatementTasks } from '@noemata/frames/shared/db/register_statement_tasks.ts';
import { executeInMemoryPlan } from '@noemata/frames/shared/db/execute_in_memory_plan.ts';
import { SQLWorkerArena } from '@noemata/frames/shared/db/sql_worker_arena.ts';
import { sqlArenaOutsideBytes } from '@noemata/frames/shared/db/sql_arena_outside_bytes.ts';
import { WorkerPoolManager } from '@noemata/workers/worker_pool_manager.ts';
import { nativeWorkerBackend } from '@noemata/workers/native_worker_backend.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import {
  SHARED_MEMORY_DEFAULTS,
  SHARED_MEMORY_MIN_BLOCK_BYTES,
} from '../../src/server/server_shared_memory.ts';

/**
 * The production SQL worker path (`registerStatementTasks`, `WorkerPoolManager`,
 * `nativeWorkerBackend`, one worker) with today's packets or with the arena.
 *
 * `node sql_arena_bench.mjs cpu <packets|arena> <small|large> <fresh|reused> <in flight> [tasks]`
 *   prints main-thread and worker CPU per task. `fresh` decodes a new table
 *   from IPC bytes for every task, as a database result arrives; `reused`
 *   sends one table to every task.
 * `node sql_arena_bench.mjs memory <packets|arena> <tasks> [in flight]` runs
 *   `small` tasks with fresh inputs and prints peak RSS, the end-of-run
 *   `arrayBuffers` and `external`, and the arena counters.
 * `node sql_arena_bench.mjs copy` times the main thread's copy of a result
 *   block for each size.
 *
 * `BENCH_BUDGET_MB` and `BENCH_MIN_BLOCK` override the server's default
 * arena sizes.
 */
const [mode = 'cpu', ...args] = process.argv.slice(2);
const MIB = 1024 * 1024;
const budgetMB = Number(process.env.BENCH_BUDGET_MB ?? SHARED_MEMORY_DEFAULTS.budget_mb);
const minBlock = Number(process.env.BENCH_MIN_BLOCK ?? SHARED_MEMORY_MIN_BLOCK_BYTES);
const services = ['checkout', 'cart', 'frontend', 'payment', 'shipping', 'ad', 'email', 'quote'];
/** Distinct seeds give distinct inputs. */
const SEEDS = 64;
const ROWS = { small: 1_800, large: 120_000 };
const SQL =
  'SELECT service, count() AS n, sum(duration) AS total, max(count) AS largest FROM input GROUP BY service';

/** @param {number} rows @param {number} seed */
function source(rows, seed) {
  return Table.fromArrays(
    {
      service: Array.from(
        { length: rows },
        (_, index) => services[(index + seed) % services.length],
      ),
      duration: Array.from({ length: rows }, (_, index) => ((index + seed) * 7919) % 1000),
      status: Array.from({ length: rows }, (_, index) => (index % 17 === 0 ? 'error' : 'ok')),
      count: Array.from({ length: rows }, (_, index) => index + seed),
    },
    { types: { service: dictionary(utf8(), int32()), duration: float64(), count: float64() } },
  );
}

function newArena() {
  return new SQLWorkerArena(
    new SharedArena({
      budgetBytes: budgetMB * MIB,
      segmentBytes: budgetMB * MIB,
      minBlockBytes: minBlock,
      outsideBytes: sqlArenaOutsideBytes,
    }),
  );
}

/**
 * A one-worker SQL executor over the production path.
 * @param {'packets' | 'arena'} variant
 */
function executor(variant) {
  const lifetime = new AbortController();
  const arena = variant === 'arena' ? newArena() : null;
  /** Latest cumulative CPU of the worker thread, from its once-a-second samples. */
  let workerCPU = 0;
  /** @type {typeof nativeWorkerBackend} */
  const backend = (options) =>
    nativeWorkerBackend({
      ...options,
      onThreadStats: (sample) => {
        workerCPU = sample.cpu.user + sample.cpu.system;
        options.onThreadStats(sample);
      },
    });
  const manager = new WorkerPoolManager(
    { enabled: true, kinds: { sql: { max_threads: 1, max_queue: 64, idle_timeout_ms: 600_000 } } },
    {
      backend,
      signal: lifetime.signal,
      resources: (kind) => (kind === 'sql' && arena !== null ? arena.resources : null),
    },
  );
  const engine = registerStatementTasks(manager, {
    filename: new URL('../../../../packages/frames/src/server/db/sql_worker.ts', import.meta.url),
    dialects: { clickhouse: CLICKHOUSE_STATEMENT_AST },
    arena,
    rules: { clickhouse: CLICKHOUSE_IN_MEMORY_RULES },
    signal: lifetime.signal,
  }).engine({ name: 'clickhouse', dialect: CLICKHOUSE_STATEMENT_AST, inlineBelowCells: 0 });
  // Every task runs the one statement of the benchmark, which owns this size.
  const resultSize = new ArenaResultSize();
  return {
    arena,
    workerCPU: () => workerCPU,
    /** @param {import('@noemata/frames/shared/db/in_memory_engine.ts').InMemoryEngineStatement<import('@noemata/clickhouse-sql/engine/clickhouse_engine_settings.ts').ClickHouseEngineSettings>} statement @param {Map<string, Table>} tables */
    run: async (statement, tables) => {
      const routed = engine.execute(statement, tables, {
        signal: lifetime.signal,
        lifetime: null,
        resultSize,
      });
      assert.equal(routed.mode, 'worker');
      const result = await routed.run();
      assert(!isInMemoryRefusal(result), 'The SQL worker refused the statement');
      return result;
    },
    close: async () => {
      lifetime.abort();
      await manager.destroy();
    },
  };
}

/**
 * Runs `count` tasks with `inflight` outstanding; `tables(index)` builds each task's inputs.
 * @param {number} count @param {number} inflight @param {(index: number) => Promise<unknown>} task
 */
async function runAll(count, inflight, task) {
  let next = 0;
  await Promise.all(
    Array.from({ length: inflight }, async () => {
      while (next < count) {
        await task(next++);
      }
    }),
  );
}

/** Waits for the worker's next thread sample, which follows a task by at most a second. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 1_300));

/** @param {'small' | 'large'} kase */
function workload(kase) {
  const rows = ROWS[kase];
  assert(rows !== undefined, `unknown case ${kase}`);
  const ipc = Array.from({ length: SEEDS }, (_, seed) =>
    encodeArrowIPC(source(rows, seed).toArrow()),
  );
  const first = Table.fromArrowIPC(ipc[0]);
  const node = clickhouseDialect.parseOrThrow(q.uncached, SQL);
  // The statement the engine sends with each task, which the worker plans and types against its inputs.
  // Its region and its composition live as long as the benchmark process.
  const composed = clickhouseDialect.ast(node, {
    region: ASTRegion.create(false),
    levels: false,
    parameters: undefined,
    interning: q.process,
  });
  const statement = { ast: composed.statement, settings: clickhouseDialect.engineSettings };
  const { plan: bound, parameters } = planInMemoryQuery(
    node,
    inMemorySchemas(new Map([['input', first]])),
    {},
    clickhouseDialect,
  );
  assert(isInMemoryPlan(bound));
  const execution = { parameters, program: new InMemoryPlanProgram() };
  const expected = ipc.map((bytes) =>
    executeInMemoryPlan(
      bound.in_memory,
      new Map([['input', Table.fromArrowIPC(bytes)]]),
      execution,
    ).toRecords(),
  );
  return { statement, ipc, expected, inputBytes: first.bufferByteLength() };
}

async function cpu() {
  const [variant = 'arena', kase = 'small', inputs = 'fresh', inflightText = '1', countText] = args;
  const inflight = Number(inflightText);
  const count = Number(countText ?? (kase === 'small' ? 10_000 : 400));
  const { statement, ipc, expected, inputBytes } = workload(/** @type {never} */ (kase));
  const reused = Table.fromArrowIPC(ipc[0]);
  const tables = (/** @type {number} */ index) =>
    new Map([['input', inputs === 'reused' ? reused : Table.fromArrowIPC(ipc[index % SEEDS])]]);
  const seed = (/** @type {number} */ index) => (inputs === 'reused' ? 0 : index % SEEDS);
  const client = executor(/** @type {never} */ (variant));
  const alive = setInterval(() => {}, 60_000);
  try {
    const warmup = Math.min(count, kase === 'small' ? 2_000 : 100);
    await runAll(warmup, inflight, async (index) => {
      const result = await client.run(statement, tables(index));
      assert.deepEqual(result.toRecords(), expected[seed(index)]);
    });
    await settle();
    const worker0 = client.workerCPU();
    const main0 = process.threadCpuUsage();
    const wall0 = performance.now();
    let rows = 0;
    await runAll(count, inflight, async (index) => {
      const result = await client.run(statement, tables(index));
      rows += result.numRows;
    });
    const elapsed = performance.now() - wall0;
    const main = process.threadCpuUsage(main0);
    await settle();
    const worker = client.workerCPU() - worker0;
    assert.equal(rows, count * services.length);
    const perTask = (/** @type {number} */ micros) => Number((micros / count).toFixed(2));
    console.log(
      JSON.stringify({
        mode,
        variant,
        kase,
        inputs,
        inflight,
        count,
        input_bytes: inputBytes,
        main_cpu_us: perTask(main.user + main.system),
        worker_cpu_us: perTask(worker),
        wall_us: perTask(elapsed * 1000),
        ...(client.arena === null ? {} : arenaCounters(client.arena)),
      }),
    );
  } finally {
    clearInterval(alive);
    await client.close();
  }
}

/** @param {SQLWorkerArena} arena */
function arenaCounters(arena) {
  const stats = arena.arena.stats();
  const publications = arena.publications.stats();
  return {
    touched_bytes: stats.touchedBytes,
    peak_allocated_bytes: stats.peakAllocatedBytes,
    evictions: publications.evictions,
    waits: arena.stats().waits,
    spilled_bytes: arena.stats().spilledBytes,
    exhausted: stats.exhausted,
  };
}

async function memory() {
  const [variant = 'arena', countText = '20000', inflightText = '4'] = args;
  const count = Number(countText);
  const inflight = Number(inflightText);
  const { statement, ipc } = workload('small');
  const client = executor(/** @type {never} */ (variant));
  let peak = process.memoryUsage.rss();
  const sampler = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage.rss());
  }, 10);
  try {
    await runAll(count, inflight, async (index) => {
      await client.run(statement, new Map([['input', Table.fromArrowIPC(ipc[index % SEEDS])]]));
    });
    const usage = process.memoryUsage();
    peak = Math.max(peak, usage.rss);
    console.log(
      JSON.stringify({
        mode,
        variant,
        count,
        inflight,
        peak_rss_mib: Number((peak / MIB).toFixed(1)),
        max_rss_mib: Number((process.resourceUsage().maxRSS / 1024).toFixed(1)),
        array_buffers_mib: Number((usage.arrayBuffers / MIB).toFixed(1)),
        external_mib: Number((usage.external / MIB).toFixed(1)),
        ...(client.arena === null ? {} : arenaCounters(client.arena)),
      }),
    );
  } finally {
    clearInterval(sampler);
    await client.close();
  }
}

/** Times the main thread's copy of a result block of each size, as `SQLWorkerArena.receiveResult` copies it. */
function copy() {
  const sizes = [1 << 10, 16 << 10, 64 << 10, 256 << 10, 1 << 20, 4 << 20, 16 << 20];
  const arena = new SharedArena({
    budgetBytes: budgetMB * MIB,
    segmentBytes: budgetMB * MIB,
    minBlockBytes: minBlock,
    outsideBytes: () => 0,
  });
  const rows = [];
  for (const size of sizes) {
    if (size > budgetMB * MIB) {
      continue;
    }
    const repeats = Math.max(20, Math.min(20_000, Math.floor((256 * MIB) / size)));
    const samples = [];
    for (let round = 0; round < 5; round++) {
      let elapsed = 0;
      for (let index = 0; index < repeats; index++) {
        // This thread plays the worker: it fills each result block.
        const lease = arena.allocate(size);
        assert(lease !== null);
        lease.bytes().fill(index & 0xff);
        const started = performance.now();
        const copied = arena.reader.bytes(lease.reference).slice();
        elapsed += performance.now() - started;
        lease.release();
        assert.equal(copied.byteLength, size);
      }
      samples.push((elapsed * 1000) / repeats);
    }
    samples.sort((a, b) => a - b);
    rows.push({
      bytes: size,
      median_us: Number(samples[2].toFixed(2)),
      min_us: Number(samples[0].toFixed(2)),
      max_us: Number(samples[4].toFixed(2)),
      gib_per_s: Number((size / (samples[2] / 1e6) / 2 ** 30).toFixed(2)),
    });
  }
  console.log(JSON.stringify({ mode, rows }));
}

if (mode === 'cpu') {
  await cpu();
} else if (mode === 'memory') {
  await memory();
} else if (mode === 'copy') {
  copy();
} else {
  throw new Error(`unknown mode ${mode}`);
}
