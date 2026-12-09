import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { float64, int32 } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { nativeWorkerBackend } from '@noemata/workers/native_worker_backend.ts';
import { WorkerPoolManager } from '@noemata/workers/worker_pool_manager.ts';
import { ClickHouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { CLICKHOUSE_PINNED_SETTINGS } from '@noemata/clickhouse-sql/pinned_settings.ts';
import { CLICKHOUSE_IN_MEMORY_RULES } from '@noemata/clickhouse-sql/in_memory_rules.ts';
import { CLICKHOUSE_STATEMENT_AST } from '@noemata/clickhouse-sql/statement_ast_dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { ArenaResultSize } from '@noemata/table/arena_result_size.ts';
import { SharedArena } from '@noemata/table/shared_arena.ts';
import { Table } from '@noemata/table/table.ts';
import { inMemorySchemas } from '../../shared/db/in_memory_schema.ts';
import { executeInMemoryPlan } from '../../shared/db/execute_in_memory_plan.ts';
import { registerStatementTasks } from '../../shared/db/register_statement_tasks.ts';
import { executeEngineStatement } from '../../shared/db/testing/execute_engine_statement.ts';
import { resultTable } from '../../shared/db/testing/result_table.ts';
import { SQLWorkerArena } from '../../shared/db/sql_worker_arena.ts';

const dialect = new ClickHouseDialect(CLICKHOUSE_PINNED_SETTINGS);
const filename = new URL('./sql_worker.ts', import.meta.url);
const lifetimes: AbortController[] = [];
const pools: WorkerPoolManager[] = [];

afterEach(async () => {
  lifetimes.splice(0).forEach((lifetime) => lifetime.abort());
  await Promise.all(pools.splice(0).map((pool) => pool.destroy()));
});

/** The options of one execution of `run`. */
interface RunOptions {
  signal?: AbortSignal;
  owner?: DisposableStack | null;
  /** The statement's result size; `null` sizes each result block from the inputs. */
  size?: ArenaResultSize | null;
}

function setup(options: {
  budgetBytes: number;
  maxThreads?: number;
  /** The bytes that the budget covers outside the segments; 0 by default. */
  outsideBytes?: () => number;
}) {
  const arena = new SQLWorkerArena(
    new SharedArena({
      budgetBytes: options.budgetBytes,
      segmentBytes: options.budgetBytes,
      minBlockBytes: 1024,
      outsideBytes: options.outsideBytes ?? (() => 0),
    }),
  );
  const lifetime = new AbortController();
  const pool = new WorkerPoolManager(
    {
      enabled: true,
      kinds: { sql: { min_threads: 0, max_threads: options.maxThreads ?? 1, max_queue: 64 } },
    },
    {
      backend: nativeWorkerBackend,
      signal: lifetime.signal,
      resources: (kind) => (kind === 'sql' ? arena.resources : null),
    },
  );
  lifetimes.push(lifetime);
  pools.push(pool);
  // Every statement goes to a worker, which plans and runs it.
  const engine = registerStatementTasks(pool, {
    filename,
    dialects: { clickhouse: CLICKHOUSE_STATEMENT_AST },
    arena,
    rules: { clickhouse: CLICKHOUSE_IN_MEMORY_RULES },
    signal: lifetime.signal,
  }).engine({ name: 'clickhouse', dialect: CLICKHOUSE_STATEMENT_AST, inlineBelowCells: 0 });
  const run = (sql: string, table: Table, runOptions: RunOptions = {}) => {
    const tables = new Map([['ext', table]]);
    const node = dialect.parseOrThrow(q.uncached, sql);
    const { plan: bound, parameters } = planInMemoryQuery(
      node,
      inMemorySchemas(tables),
      {},
      dialect,
    );
    if ('remote' in bound) {
      throw new Error(bound.remote.reason);
    }
    // The engine throws the error of a signal that is aborted already, which rejects the result.
    const result = async (): Promise<Table> =>
      resultTable(
        await executeEngineStatement(engine, dialect, node, tables, {
          parameters: {},
          signal: runOptions.signal ?? lifetime.signal,
          lifetime: runOptions.owner ?? null,
          resultSize: runOptions.size ?? null,
        }).result,
      );
    return {
      expected: () =>
        executeInMemoryPlan(bound.in_memory, tables, { parameters, program: null }).toRecords(),
      result: result(),
    };
  };
  return { arena, pool, lifetime, run };
}

function rows(count: number, start = 0): Table {
  return Table.fromArrays(
    {
      id: Array.from({ length: count }, (_, index) => start + index),
      key: Array.from({ length: count }, (_, index) => (start + index) % 7),
    },
    { types: { id: float64(), key: int32() } },
  );
}

/** A result size of `bytes`. */
function size(bytes: number): ArenaResultSize {
  const result = new ArenaResultSize();
  result.bytes = bytes;
  return result;
}

/** A self-join that keeps one worker busy for tens of milliseconds over `rows(1_500)`. */
const SLOW =
  'SELECT a.key AS key, count() AS n FROM ext AS a INNER JOIN ext AS b ON a.key = b.key GROUP BY key ORDER BY key';

/** A self-join whose result is many times larger than its input. */
const PAIRS =
  'SELECT a.id AS left, b.id AS right FROM ext AS a INNER JOIN ext AS b ON a.key = b.key ORDER BY left, right';

/** The result spills of an arena with none. */
const NO_RESULT_SPILLS = { oversized: 0, exhausted: 0, fragmented: 0, overflow: 0, unaligned: 0 };

it('writes a result into a block sized from the inputs and sizes the next block from an overflow', async () => {
  const { arena, run } = setup({ budgetBytes: 512 << 10 });
  const statement = size(0);
  const input = rows(100);
  // A first run sizes its result block from its input, which the filtered result fits.
  const fits = run('SELECT id, key FROM ext WHERE id >= 0', input, { size: size(0) });
  const fitted = await fits.result;
  const afterFit = { ...arena.stats(), liveBlocks: arena.arena.stats().liveBlocks };
  // The pairs need more bytes than the block of the input holds.
  const first = run(PAIRS, input, { size: statement });
  const overflowed = await first.result;
  const needed = statement.bytes;
  const second = run(PAIRS, input, { size: statement });
  const written = await second.result;
  expect({
    rows: [fitted.toRecords(), overflowed.toRecords(), written.toRecords()],
    afterFit: {
      copied: afterFit.copiedBytes > 0,
      result: afterFit.spilledBytes.result,
      // The input stays published; the result block was freed.
      liveBlocks: afterFit.liveBlocks,
    },
    overflow: arena.stats().spilledBytes.result.overflow,
    sizes: { needed: needed > input.bufferByteLength(), used: statement.bytes },
    copied: arena.stats().copiedBytes - afterFit.copiedBytes,
    end: {
      results: arena.publications.stats().results,
      liveBlocks: arena.arena.stats().liveBlocks,
    },
  }).toEqual({
    rows: [fits.expected(), first.expected(), second.expected()],
    afterFit: { copied: true, result: NO_RESULT_SPILLS, liveBlocks: 1 },
    overflow: overflowed.bufferByteLength(),
    // The second run's block holds what the overflow needed, and its result used all of it.
    sizes: { needed: true, used: needed },
    copied: needed,
    end: { results: 0, liveBlocks: 1 },
  });
});

it('spills an oversized input and a result whose block cannot fit beside the inputs', async () => {
  // A 64 KiB arena.
  const { arena, run } = setup({ budgetBytes: 64 << 10 });
  const oversizedInput = rows(10_000);
  const oversized = run('SELECT id FROM ext WHERE id >= 0 LIMIT 10', oversizedInput);
  // A 48 KiB result block, a 64 KiB buddy block, cannot fit beside the 32 KiB input block.
  const exhaustedInput = rows(1_500);
  const exhausted = run('SELECT key, id FROM ext WHERE id >= 0', exhaustedInput, {
    size: size(48 << 10),
  });
  const results = [await oversized.result, await exhausted.result];
  expect({
    rows: results.map((result) => result.toRecords()),
    tables: arena.publications.stats().spills,
    resultSkips: arena.publications.stats().resultSpills,
    bytes: arena.stats().spilledBytes,
  }).toEqual({
    rows: [oversized.expected(), exhausted.expected()],
    tables: { unaligned: 0, oversized: 1, exhausted: 0, fragmented: 0 },
    resultSkips: { oversized: 0, exhausted: 1, fragmented: 0 },
    bytes: {
      input: {
        oversized: oversizedInput.bufferByteLength(),
        exhausted: 0,
        fragmented: 0,
        unaligned: 0,
      },
      result: { ...NO_RESULT_SPILLS, exhausted: results[1]!.bufferByteLength() },
    },
  });
});

/** A grouping over `ext` whose result fits any block. */
const GROUPED = 'SELECT key, count() AS n FROM ext GROUP BY key ORDER BY key';

/**
 * An arena with room for three 64 KiB input blocks beside their result
 * blocks, after a first task measured the result size of {@link GROUPED}.
 */
async function crowdedArena() {
  const context = setup({ budgetBytes: 256 << 10 });
  const grouped = new ArenaResultSize();
  await context.run(GROUPED, rows(10), { size: grouped }).result;
  return { ...context, grouped };
}

it('sizes the next result block from a result that had no block', async () => {
  // A 64 KiB arena.
  const { arena, run } = setup({ budgetBytes: 64 << 10 });
  const input = rows(1_500);
  const statement = size(48 << 10);
  const sql = 'SELECT key, id FROM ext WHERE id >= 0';
  // A 48 KiB result block, a 64 KiB buddy block, cannot fit beside the 32 KiB input block.
  const skipped = await run(sql, input, { size: statement }).result;
  const measured = statement.bytes;
  // The measured result takes a 32 KiB block beside the input.
  const second = run(sql, input, { size: statement });
  const written = await second.result;
  expect({
    rows: written.toRecords(),
    measured: measured > 0 && measured <= 32 << 10,
    skips: arena.publications.stats().resultSpills,
    spilled: arena.stats().spilledBytes.result.exhausted,
    copied: arena.stats().copiedBytes,
  }).toEqual({
    rows: second.expected(),
    measured: true,
    skips: { oversized: 0, exhausted: 1, fragmented: 0 },
    spilled: skipped.bufferByteLength(),
    copied: measured,
  });
});

it('waits for arena memory when concurrent inputs exceed the free space', async () => {
  const { arena, run, grouped } = await crowdedArena();
  // Each input needs a 64 KiB block, so three fit at once beside their small result blocks.
  const tasks = Array.from({ length: 6 }, (_, index) =>
    run(GROUPED, rows(5_000, index * 7), { size: grouped }),
  );
  await vi.waitFor(() => expect(arena.publications.stats().waiting).toBe(3), { interval: 0 });
  const results = await Promise.all(tasks.map((task) => task.result));
  const { waits, spilledBytes } = arena.stats();
  expect({
    rows: results.map((result) => result.toRecords()),
    waits,
    spilledBytes,
    publications: arena.publications.stats(),
  }).toMatchObject({
    rows: tasks.map((task) => task.expected()),
    waits: 3,
    spilledBytes: {
      input: { oversized: 0, exhausted: 0, fragmented: 0, unaligned: 0 },
      result: NO_RESULT_SPILLS,
    },
    publications: { waiting: 0, pinned: 0, results: 0 },
  });
});

it('cancels a task that waits for arena memory while the others complete', async () => {
  const { arena, run, grouped } = await crowdedArena();
  const cancel = new AbortController();
  const tasks = Array.from({ length: 5 }, (_, index) =>
    run(GROUPED, rows(5_000, index * 7), {
      size: grouped,
      ...(index === 3 && { signal: cancel.signal }),
    }),
  );
  await vi.waitFor(() => expect(arena.publications.stats().waiting).toBe(2), { interval: 0 });
  cancel.abort();
  const settled = await Promise.allSettled(tasks.map((task) => task.result));
  expect({
    outcomes: settled.map((outcome) =>
      outcome.status === 'fulfilled' ? outcome.value.toRecords() : outcome.reason.name,
    ),
    waits: arena.stats().waits,
    publications: arena.publications.stats(),
  }).toMatchObject({
    outcomes: tasks.map((task, index) => (index === 3 ? 'AbortError' : task.expected())),
    waits: 2,
    publications: { waiting: 0, pinned: 0, results: 0 },
  });
});

it('frees the input blocks of an execution when its lifetime is disposed', async () => {
  const { arena, run } = setup({ budgetBytes: 256 << 10 });
  const owner = new DisposableStack();
  const owned = rows(200);
  const sql = 'SELECT id, key FROM ext WHERE id >= 0';
  const tasks = [
    run(sql, owned, { owner }),
    run(sql, owned, { owner }),
    run(sql, rows(200, 1_000)),
  ];
  for (const task of tasks) {
    expect((await task.result).toRecords()).toEqual(task.expected());
  }
  const held = arena.publications.stats();
  owner.dispose();
  expect({
    held: { publications: held.publications, releases: held.releases },
    freed: arena.publications.stats(),
    // The block of the table without a lifetime remains.
    liveBlocks: arena.arena.stats().liveBlocks,
  }).toMatchObject({
    // One input block and two result blocks belong to the lifetime.
    held: { publications: 4, releases: 0 },
    freed: { publications: 1, releases: 3, evictions: 0 },
    liveBlocks: 1,
  });
});

it('unpins the inputs and frees the result blocks of tasks aborted before start, in the ring, and while running', async () => {
  const { arena, pool, run } = setup({ budgetBytes: 4 << 20 });
  // Start the worker so that the first cancelled task is running when it is cancelled.
  await run(SLOW, rows(10)).result;
  const cancel = new AbortController();
  const aborted = run(SLOW, rows(10), { signal: AbortSignal.abort() });
  // One running task, seven in the worker's ring, and two in the pool queue.
  const tasks = Array.from({ length: 10 }, (_, index) =>
    run(SLOW, rows(1_500, index), { signal: cancel.signal }),
  );
  const outcomes = Promise.allSettled([aborted.result, ...tasks.map((task) => task.result)]);
  await sleep(20);
  cancel.abort();
  const settled = await outcomes;
  expect(settled.map((outcome) => outcome.status)).toEqual(settled.map(() => 'rejected'));
  // Every publication is unpinned, so all of them can be evicted.
  expect(arena.publications.evictUnpinned()).toBe(11);
  // The result block of the running task is freed once its worker has stopped.
  await vi.waitFor(() =>
    expect({ ...arena.arena.stats(), results: arena.publications.stats().results }).toMatchObject({
      liveBlocks: 0,
      allocatedBytes: 0,
      results: 0,
    }),
  );
  await pool.close();
  expect(arena.arena.stats()).toMatchObject({ liveBlocks: 0, allocatedBytes: 0 });
  arena.dispose();
});

it('frees the block of a result that arrives after its task was cancelled', async () => {
  const { arena, run } = setup({ budgetBytes: 4 << 20 });
  // Start the worker so that the cancelled task runs at once.
  await run(SLOW, rows(10)).result;
  const before = arena.arena.stats();
  const copied = arena.stats().copiedBytes;
  const cancel = new AbortController();
  const task = run(SLOW, rows(1_500), { signal: cancel.signal });
  await sleep(0);
  // Block this thread until the worker has finished and written its result.
  const deadline = performance.now() + 500;
  while (performance.now() < deadline) {
    // Keep the event loop blocked.
  }
  cancel.abort();
  await expect(task.result).rejects.toMatchObject({ name: 'AbortError' });
  // The cancelled task's input stays published; its result block is freed.
  await vi.waitFor(() => expect(arena.arena.stats().liveBlocks - before.liveBlocks).toBe(1));
  expect({
    copied: arena.stats().copiedBytes,
    results: arena.publications.stats().results,
  }).toEqual({ copied, results: 0 });
  arena.dispose();
});

it('reuses a published input across tasks', async () => {
  const { arena, pool, run } = setup({ budgetBytes: 4 << 20, maxThreads: 2 });
  const input = rows(1_500);
  const tasks = [run(SLOW, input), run(SLOW, input), run(SLOW, input.withMeta({ title: 'same' }))];
  const expected = tasks[0]!.expected();
  for (const task of tasks) {
    expect((await task.result).toRecords()).toEqual(expected);
  }
  expect(arena.publications.stats().publications).toBe(1);
  await pool.close();
  arena.dispose();
  expect(arena.arena.stats()).toMatchObject({ liveBlocks: 0, allocatedBytes: 0 });
});

/** The counters that change when a result block is kept or freed. */
function resultStats(arena: SQLWorkerArena) {
  const { adopted, publications, releases } = arena.publications.stats();
  return { adopted, publications, releases, liveBlocks: arena.arena.stats().liveBlocks };
}

it("keeps a result's block until its lifetime is disposed and frees the block of a result without one", async () => {
  const { arena, run } = setup({ budgetBytes: 256 << 10 });
  const owner = new DisposableStack();
  const sql = 'SELECT id, key FROM ext WHERE id >= 0';
  const owned = run(sql, rows(200), { owner });
  const unowned = run(sql, rows(200));
  const results = { owned: await owned.result, unowned: await unowned.result };
  const held = resultStats(arena);
  owner.dispose();
  expect({
    held,
    released: resultStats(arena),
    copied: arena.stats().copiedBytes > 0,
    // Both results own their bytes, so they stay readable.
    owned: results.owned.toRecords(),
    unowned: results.unowned.toRecords(),
  }).toEqual({
    // The owned execution holds its input's block and its result's block.
    // The other execution's input stays published until eviction.
    held: { adopted: 1, publications: 3, releases: 0, liveBlocks: 3 },
    released: { adopted: 1, publications: 1, releases: 2, liveBlocks: 1 },
    copied: true,
    owned: owned.expected(),
    unowned: unowned.expected(),
  });
});

it('frees the block of a result whose lifetime was disposed before the result arrived', async () => {
  const { arena, run } = setup({ budgetBytes: 4 << 20 });
  const owner = new DisposableStack();
  const task = run(SLOW, rows(1_500), { owner });
  const expected = task.expected();
  owner.dispose();
  const result = await task.result;
  await vi.waitFor(() => expect(arena.arena.stats().liveBlocks).toBe(0));
  expect({ rows: result.toRecords(), stats: resultStats(arena) }).toEqual({
    rows: expected,
    stats: { adopted: 0, publications: 0, releases: 1, liveBlocks: 0 },
  });
});

it('shrinks a kept result block to the bytes its result uses', async () => {
  const { arena, run } = setup({ budgetBytes: 4 << 20 });
  const owner = new DisposableStack();
  // A 1 MiB result block for a result of a few kilobytes.
  const task = run('SELECT id, key FROM ext WHERE id >= 0', rows(200), {
    owner,
    size: size(1 << 20),
  });
  const result = await task.result;
  const { publishedBytes } = arena.publications.stats();
  expect({
    rows: result.toRecords(),
    // The input block and the kept result block, each rounded up to whole 1 KiB blocks.
    allocated: arena.arena.stats().allocatedBytes <= publishedBytes + 2 * 1024,
    kept: resultStats(arena),
  }).toEqual({
    rows: task.expected(),
    allocated: true,
    kept: { adopted: 1, publications: 2, releases: 0, liveBlocks: 2 },
  });
  owner.dispose();
});

it('holds a kept block after its worker exits, and frees it when the lifetime is disposed', async () => {
  const { arena, pool, run } = setup({ budgetBytes: 4 << 20 });
  const owner = new DisposableStack();
  const task = run(SLOW, rows(1_500), { owner });
  const result = await task.result;
  const expected = task.expected();
  await pool.close();
  const retired = resultStats(arena);
  owner.dispose();
  expect({
    retired,
    rows: result.toRecords(),
    freed: arena.arena.stats(),
  }).toMatchObject({
    retired: { adopted: 1, publications: 2, liveBlocks: 2 },
    rows: expected,
    freed: { liveBlocks: 0, allocatedBytes: 0 },
  });
  arena.dispose();
});

it("reads a result's kept block as the input of a task under another lifetime", async () => {
  const { arena, run } = setup({ budgetBytes: 4 << 20 });
  const first = new DisposableStack();
  const second = new DisposableStack();
  const produced = run('SELECT id, key FROM ext WHERE id >= 0', rows(1_500), { owner: first });
  const input = await produced.result;
  const before = { pins: arena.publications.stats().pins, ...resultStats(arena) };
  const task = run(SLOW, input.withMeta({ title: 'copy' }), { owner: second });
  const expected = task.expected();
  // The task pins the block when it starts, before it waits for admission.
  await vi.waitFor(() => expect(arena.publications.stats().pins).toBe(2), { interval: 0 });
  const encoded = { pins: arena.publications.stats().pins, ...resultStats(arena) };
  first.dispose();
  // The pinned result block outlives its first lifetime; the first input's block does not.
  const pinned = resultStats(arena);
  const result = (await task.result).toRecords();
  second.dispose();
  expect({ rows: result, before, encoded, pinned, end: resultStats(arena) }).toEqual({
    rows: expected,
    before: { pins: 1, adopted: 1, publications: 2, releases: 0, liveBlocks: 2 },
    // The task pinned the kept block, and took a result block of its own.
    encoded: { pins: 2, adopted: 1, publications: 2, releases: 0, liveBlocks: 3 },
    pinned: { adopted: 1, publications: 1, releases: 1, liveBlocks: 2 },
    end: { adopted: 2, publications: 0, releases: 3, liveBlocks: 0 },
  });
});

it('runs statements beside bytes that the budget covers outside the segments', async () => {
  // 240 KiB of a 256 KiB budget are held outside the segments.
  const { arena, run } = setup({ budgetBytes: 256 << 10, outsideBytes: () => 240 << 10 });
  const small = run('SELECT id, key FROM ext WHERE id >= 0', rows(100));
  // A 32 KiB input block cannot fit in the 16 KiB that blocks can take.
  const large = run('SELECT key, count() AS n FROM ext GROUP BY key ORDER BY key', rows(2_000));
  const results = [await small.result, await large.result];
  expect({
    rows: results.map((result) => result.toRecords()),
    blocks: arena.arena.blockBudgetBytes,
    outside: arena.arena.stats().outsideBytes,
    inputs: arena.publications.stats().spills,
  }).toEqual({
    rows: [small.expected(), large.expected()],
    blocks: 16 << 10,
    outside: 240 << 10,
    inputs: { unaligned: 0, oversized: 0, exhausted: 1, fragmented: 0 },
  });
});
