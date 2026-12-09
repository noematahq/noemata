import { describe, expect, it } from 'vitest';
import {
  fakeClock,
  fakeResourceSQL,
  serverTimeAnswer,
  type FakeAnswer,
} from '../../testing/fake_resource_sql.ts';
import { memoryResourceLedger } from '../../testing/memory_resource_ledger.ts';
import type { LedgerChange, LedgerRollup } from './resource_ledger.ts';
import type { ResourceLedgerStore } from './resource_ledger_store.ts';
import type {
  ResourceBackfill,
  ResourceCutover,
  ResourceStatement,
  ResourceStatementTemplate,
  ResourceStep,
} from './resource_steps.ts';
import {
  ResourceCutoverError,
  ResourceDrainError,
  ResourceProbeError,
  ResourceStepError,
} from './resource_install_errors.ts';
import {
  BACKFILL_SETTLE_MS,
  CUTOVER_ATTEMPTS,
  DRAIN_POLL_MS,
  DRAIN_TIMEOUT_MS,
  MUTATION_POLL_MS,
  runResourceSteps,
  type ResourceProgress,
} from './run_resource_steps.ts';

const DAY = 86_400_000;
const CUTOVER = Date.UTC(2026, 0, 3, 6);
const OLDEST = Date.UTC(2026, 0, 1, 12);
/** Chunk starts returned by the test query. */
const CHUNKS = [OLDEST, Date.UTC(2026, 0, 3), Date.UTC(2026, 0, 2)];

const day = (ms: number) => new Date(ms).toISOString();

/** Test statement with no grant requirements. */
const statement = (sql: string, description = sql): ResourceStatement => ({
  sql,
  description,
  grants: [],
});

/** Test template without privileges. */
function template<T>(sql: (value: T) => string): ResourceStatementTemplate<T> {
  return { sql, description: 'template', grants: [] };
}

/** Test backfill that exposes its range in each SQL statement. */
const BACKFILL: ResourceBackfill = {
  description: 'Backfill the rollup',
  object: 'rollup_target',
  chunks: template(({ toMs }) => `SELECT chunks below ${day(toMs)}`),
  chunkMs: DAY,
  chunk: template(({ fromMs, toMs }) => `INSERT chunk ${day(fromMs)} ${day(toMs)}`),
  progress: ({ fromMs, complete }) => ({
    update: {
      name: 'rollup_target',
      update: complete
        ? { coveredFromMs: fromMs, state: 'ready', readyAt: 'now' }
        : { coveredFromMs: fromMs },
    },
  }),
};

/** Test cutover aligned to the minute. */
const CUTOVER_STEP: ResourceCutover = {
  description: 'Feed the rollup',
  leadMs: 30_000,
  alignMs: 60_000,
  probe: statement('SELECT probe FORMAT Null'),
  create: template((cutoverMs) => `CREATE MATERIALIZED VIEW from ${day(cutoverMs)}`),
  discard: {
    view: statement('DROP VIEW'),
    drain: { description: 'Wait for inserts', grants: [] },
    target: [statement('DROP TABLE target'), statement('CREATE TABLE target')],
  },
  record: (cutoverMs) => ({
    update: {
      name: 'rollup_target',
      update: { state: 'backfilling', cutoverMs, covered: { fromMs: cutoverMs, toMs: cutoverMs } },
    },
  }),
};

const STEPS: ResourceStep[] = [
  { resource: 'a#rollup', metadata: statement('CREATE TABLE target', 'Create') },
  { resource: 'a#pod', mutation: statement('ALTER MATERIALIZE', 'Materialize') },
  { resource: 'a#rollup', backfill: BACKFILL },
  { resource: 'a#rollup', swap: statement('CREATE OR REPLACE VIEW', 'Swap') },
];

/** Formats a ledger change for the test log. */
function ledgerLine(change: LedgerChange): string {
  if (!('update' in change)) {
    throw new Error('The runner only updates rollups');
  }
  const { cutoverMs, coveredFromMs, state } = change.update.update;
  return cutoverMs !== undefined
    ? `LEDGER cutover ${day(cutoverMs)}`
    : `LEDGER from ${day(coveredFromMs!)}${state === 'ready' ? ' ready' : ''}`;
}

/** Creates a test ledger store that records changes in `log`. */
function ledgerInto(log: string[], coveredFromMs: number | null = CUTOVER): ResourceLedgerStore {
  const rollup: LedgerRollup = {
    name: 'rollup_target',
    source: 'otel_traces',
    declaration: 'a#rollup',
    frameId: 'services',
    hash: 'rollup',
    state: 'backfilling',
    cutoverMs: CUTOVER,
    covered: coveredFromMs === null ? null : { fromMs: coveredFromMs, toMs: CUTOVER },
    shape: {
      grainMs: 60_000,
      dimensions: [],
      measures: [],
      from: null,
      stable: 'rollup',
      materializedView: 'rollup_target_mv',
      retentionMs: null,
      definition: { timestamp: 'Timestamp', dimensions: [], where: [], states: [] },
    },
    createdAtMs: 0,
    readyAtMs: null,
    retiredAtMs: null,
    retainUntilMs: null,
  };
  const store = memoryResourceLedger(new Map([['otel_traces', { resources: [{ rollup }] }]]));
  return {
    ...store,
    change: async (table, changes, nowMs, signal) => {
      log.push(...changes.map(ledgerLine));
      await store.change(table, changes, nowMs, signal);
    },
  };
}

/** Fakes `pending` mutation results followed by an empty result. */
function answers(pending: number, clock: ReturnType<typeof fakeClock>): FakeAnswer[] {
  let polls = 0;
  return [
    serverTimeAnswer(() => clock.current()),
    {
      includes: 'FROM system.mutations',
      rows: () =>
        polls++ < pending
          ? [{ mutation_id: 'mutation_1.txt', parts_to_do: '3', latest_fail_reason: '' }]
          : [],
    },
    {
      includes: 'SELECT chunks',
      rows: () => CHUNKS.map((fromMs) => ({ from_ms: String(fromMs) })),
    },
  ];
}

describe('runResourceSteps', () => {
  it('waits for mutations and backfills newest day chunks after the cutover', async () => {
    const clock = fakeClock(CUTOVER - 1_000);
    const sql = fakeResourceSQL(answers(2, clock));
    const progress: ResourceProgress[] = [];
    await runResourceSteps({
      sql,
      ledger: ledgerInto(sql.log),
      table: 'otel_traces',
      steps: STEPS,
      clock,
      onProgress: (event) => progress.push(event),
      signal: new AbortController().signal,
    });
    expect(sql.log).toEqual([
      'CREATE TABLE target',
      'ALTER MATERIALIZE',
      'INSERT chunk 2026-01-03T00:00:00.000Z 2026-01-03T06:00:00.000Z',
      'LEDGER from 2026-01-03T00:00:00.000Z',
      'INSERT chunk 2026-01-02T00:00:00.000Z 2026-01-03T00:00:00.000Z',
      'LEDGER from 2026-01-02T00:00:00.000Z',
      'INSERT chunk 2026-01-01T12:00:00.000Z 2026-01-02T00:00:00.000Z',
      'LEDGER from 2026-01-01T12:00:00.000Z ready',
      'CREATE OR REPLACE VIEW',
    ]);
    // Mutation polling advances the clock before the backfill wait.
    expect(clock.sleeps).toEqual([
      MUTATION_POLL_MS,
      MUTATION_POLL_MS,
      1_000 - 2 * MUTATION_POLL_MS + BACKFILL_SETTLE_MS,
    ]);
    expect(progress.filter((event) => !('step' in event))).toEqual([
      { mutation: { table: 'otel_traces', resource: 'a#pod', pending: 1, partsToDo: 3 } },
      { mutation: { table: 'otel_traces', resource: 'a#pod', pending: 1, partsToDo: 3 } },
      {
        waiting: {
          table: 'otel_traces',
          resource: 'a#rollup',
          untilMs: CUTOVER + BACKFILL_SETTLE_MS,
        },
      },
      ...[
        [Date.UTC(2026, 0, 3), CUTOVER],
        [Date.UTC(2026, 0, 2), Date.UTC(2026, 0, 3)],
        [OLDEST, Date.UTC(2026, 0, 2)],
      ].map(([fromMs, toMs]) => ({
        chunk: { table: 'otel_traces', resource: 'a#rollup', fromMs, toMs, oldestMs: OLDEST },
      })),
    ]);
  });

  it('marks a backfill ready at once when the source holds no row before its end', async () => {
    const clock = fakeClock(CUTOVER + BACKFILL_SETTLE_MS);
    const sql = fakeResourceSQL([
      serverTimeAnswer(() => clock.current()),
      { includes: 'SELECT chunks', rows: () => [] },
    ]);
    await runResourceSteps({
      sql,
      ledger: ledgerInto(sql.log),
      table: 'otel_traces',
      steps: [{ resource: 'a#rollup', backfill: BACKFILL }],
      clock,
      onProgress: () => {},
      signal: new AbortController().signal,
    });
    expect(sql.log).toEqual(['LEDGER from 2026-01-03T06:00:00.000Z ready']);
  });

  it('stops at a failed chunk, keeps the ledger at the last filled chunk, and runs no later step', async () => {
    const clock = fakeClock(CUTOVER + BACKFILL_SETTLE_MS);
    const sql = fakeResourceSQL(answers(0, clock), (statement) =>
      statement.startsWith('INSERT chunk 2026-01-02') ? new Error('MEMORY_LIMIT_EXCEEDED') : null,
    );
    const run = runResourceSteps({
      sql,
      ledger: ledgerInto(sql.log),
      table: 'otel_traces',
      steps: STEPS,
      clock,
      onProgress: () => {},
      signal: new AbortController().signal,
    });
    await expect(run).rejects.toSatisfy(
      (error) =>
        ResourceStepError.is(error) &&
        error.resource === 'a#rollup' &&
        error.message ===
          'Installing "a#rollup" on otel_traces failed at "Backfill the rollup": MEMORY_LIMIT_EXCEEDED',
    );
    expect(sql.log).toEqual([
      'CREATE TABLE target',
      'ALTER MATERIALIZE',
      'INSERT chunk 2026-01-03T00:00:00.000Z 2026-01-03T06:00:00.000Z',
      'LEDGER from 2026-01-03T00:00:00.000Z',
    ]);
  });

  it('fails a mutation that system.mutations reports failing', async () => {
    const sql = fakeResourceSQL([
      serverTimeAnswer(() => 1767225600000),
      {
        includes: 'FROM system.mutations',
        rows: () => [
          { mutation_id: 'mutation_7.txt', parts_to_do: '1', latest_fail_reason: 'Code: 241' },
        ],
      },
    ]);
    await expect(
      runResourceSteps({
        sql,
        ledger: ledgerInto(sql.log),
        table: 'otel.otel_logs',
        steps: [STEPS[1]!],
        clock: fakeClock(0),
        onProgress: () => {},
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(
      'Installing "a#pod" on otel.otel_logs failed at "Materialize": Mutation mutation_7.txt failed: Code: 241',
    );
  });

  it('skips empty days and ends chunks at the filled-range boundary', async () => {
    const clock = fakeClock(CUTOVER + BACKFILL_SETTLE_MS);
    const split = Date.UTC(2026, 0, 2, 18);
    const sql = fakeResourceSQL([
      serverTimeAnswer(() => clock.current()),
      {
        includes: 'SELECT chunks',
        // Includes two starts on one day, a duplicate, and one start at cutover.
        rows: () =>
          [CUTOVER, split, split, Date.UTC(2026, 0, 2), Date.UTC(2025, 11, 20)].map((fromMs) => ({
            from_ms: String(fromMs),
          })),
      },
    ]);
    await runResourceSteps({
      sql,
      ledger: ledgerInto(sql.log),
      table: 'otel_traces',
      steps: [{ resource: 'a#rollup', backfill: BACKFILL }],
      clock,
      onProgress: () => {},
      signal: new AbortController().signal,
    });
    expect(sql.log).toEqual([
      'INSERT chunk 2026-01-02T18:00:00.000Z 2026-01-03T00:00:00.000Z',
      'LEDGER from 2026-01-02T18:00:00.000Z',
      'INSERT chunk 2026-01-02T00:00:00.000Z 2026-01-02T18:00:00.000Z',
      'LEDGER from 2026-01-02T00:00:00.000Z',
      'INSERT chunk 2025-12-20T00:00:00.000Z 2025-12-21T00:00:00.000Z',
      'LEDGER from 2025-12-20T00:00:00.000Z ready',
    ]);
  });

  it('resumes a backfill below the range the ledger says is filled, without waiting', async () => {
    const resumeAt = Date.UTC(2026, 0, 2);
    const clock = fakeClock(CUTOVER + DAY);
    const sql = fakeResourceSQL([
      serverTimeAnswer(() => clock.current()),
      { includes: 'SELECT chunks below 2026-01-02', rows: () => [{ from_ms: String(OLDEST) }] },
    ]);
    await runResourceSteps({
      sql,
      ledger: ledgerInto(sql.log, resumeAt),
      table: 'otel_traces',
      steps: [{ resource: 'a#rollup', backfill: BACKFILL }],
      clock,
      onProgress: () => {},
      signal: new AbortController().signal,
    });
    expect(clock.sleeps).toEqual([]);
    expect(sql.log).toEqual([
      'INSERT chunk 2026-01-01T12:00:00.000Z 2026-01-02T00:00:00.000Z',
      'LEDGER from 2026-01-01T12:00:00.000Z ready',
    ]);
  });

  it('fails a backfill whose ledger records no range', async () => {
    const clock = fakeClock(CUTOVER);
    const sql = fakeResourceSQL([serverTimeAnswer(() => clock.current())]);
    const run = runResourceSteps({
      sql,
      ledger: ledgerInto(sql.log, null),
      table: 'otel_traces',
      steps: [{ resource: 'a#rollup', backfill: BACKFILL }],
      clock,
      onProgress: () => {},
      signal: new AbortController().signal,
    });
    await expect(run).rejects.toThrow(
      'Installing "a#rollup" on otel_traces failed at "Backfill the rollup": The ledger of otel_traces records no cutover of rollup_target to backfill below',
    );
  });
});

/** Fakes ordered server-time responses. */
function serverReadings(readings: number[]): FakeAnswer {
  return { includes: 'AS now_ms', rows: () => [{ now_ms: String(readings.shift()) }] };
}

describe('runResourceSteps with a cutover', () => {
  const START = Date.UTC(2026, 0, 3, 6, 0, 10);

  it('probes the query before creating the view at an aligned cutover', async () => {
    const sql = fakeResourceSQL([serverReadings([START, START + 2_000])]);
    await runResourceSteps({
      sql,
      ledger: ledgerInto(sql.log),
      table: 'otel_traces',
      steps: [{ resource: 'a#rollup', cutover: CUTOVER_STEP }],
      clock: fakeClock(0),
      onProgress: () => {},
      signal: new AbortController().signal,
    });
    expect(sql.log).toEqual([
      'SELECT probe FORMAT Null',
      'CREATE MATERIALIZED VIEW from 2026-01-03T06:01:00.000Z',
      'LEDGER cutover 2026-01-03T06:01:00.000Z',
    ]);
  });

  it('retries when view creation finishes after its cutover', async () => {
    const sql = fakeResourceSQL([
      serverReadings([START, START + 55_000, START + 60_000, START + 61_000]),
    ]);
    await runResourceSteps({
      sql,
      ledger: ledgerInto(sql.log),
      table: 'otel_traces',
      steps: [{ resource: 'a#rollup', cutover: CUTOVER_STEP }],
      clock: fakeClock(0),
      onProgress: () => {},
      signal: new AbortController().signal,
    });
    expect(sql.log).toEqual([
      'SELECT probe FORMAT Null',
      'CREATE MATERIALIZED VIEW from 2026-01-03T06:01:00.000Z',
      'DROP VIEW',
      'DROP TABLE target',
      'CREATE TABLE target',
      'CREATE MATERIALIZED VIEW from 2026-01-03T06:02:00.000Z',
      'LEDGER cutover 2026-01-03T06:02:00.000Z',
    ]);
  });

  /** Returns a running insert for the initial listing and the supplied IDs for later polls. */
  function runningInsert(polls: string[][]): FakeAnswer[] {
    return [
      {
        includes: 'query_id IN {ids:Array(String)}',
        rows: () => (polls.shift() ?? []).map((query_id) => ({ query_id })),
      },
      { includes: 'FROM system.processes', rows: () => [{ query_id: 'q1' }] },
    ];
  }

  it('waits for inserts after dropping a view and before dropping its target', async () => {
    const clock = fakeClock(0);
    const sql = fakeResourceSQL([
      // Two readings per creation, and two for the drain between them.
      serverReadings([
        START,
        START + 55_000,
        START + 56_000,
        START + 56_000,
        START + 60_000,
        START + 61_000,
      ]),
      ...runningInsert([[]]),
    ]);
    await runResourceSteps({
      sql,
      ledger: ledgerInto(sql.log),
      table: 'otel_traces',
      steps: [{ resource: 'a#rollup', cutover: CUTOVER_STEP }],
      clock,
      onProgress: () => {},
      signal: new AbortController().signal,
    });
    expect({ log: sql.log, sleeps: clock.sleeps }).toEqual({
      log: [
        'SELECT probe FORMAT Null',
        'CREATE MATERIALIZED VIEW from 2026-01-03T06:01:00.000Z',
        'DROP VIEW',
        'DROP TABLE target',
        'CREATE TABLE target',
        'CREATE MATERIALIZED VIEW from 2026-01-03T06:02:00.000Z',
        'LEDGER cutover 2026-01-03T06:02:00.000Z',
      ],
      sleeps: [DRAIN_POLL_MS],
    });
  });

  it('leaves the target in place when an insert outlasts the drain', async () => {
    const sql = fakeResourceSQL([
      serverReadings([START, START + 55_000, START + 56_000, START + 56_000 + DRAIN_TIMEOUT_MS]),
      ...runningInsert([]),
    ]);
    const run = runResourceSteps({
      sql,
      ledger: ledgerInto(sql.log),
      table: 'otel_traces',
      steps: [{ resource: 'a#rollup', cutover: CUTOVER_STEP }],
      clock: fakeClock(0),
      onProgress: () => {},
      signal: new AbortController().signal,
    });
    await expect(run).rejects.toSatisfy(
      (error) => ResourceStepError.is(error) && ResourceDrainError.is(error.cause),
    );
    expect(sql.log).toEqual([
      'SELECT probe FORMAT Null',
      'CREATE MATERIALIZED VIEW from 2026-01-03T06:01:00.000Z',
      'DROP VIEW',
    ]);
  });

  it('discards the view and fails when every creation finished after its cutover', async () => {
    const readings = Array.from({ length: CUTOVER_ATTEMPTS }, (_, i) => [
      START + i * 120_000,
      START + i * 120_000 + 90_000,
    ]).flat();
    const sql = fakeResourceSQL([serverReadings(readings)]);
    const run = runResourceSteps({
      sql,
      ledger: ledgerInto(sql.log),
      table: 'otel_traces',
      steps: [{ resource: 'a#rollup', cutover: CUTOVER_STEP }],
      clock: fakeClock(0),
      onProgress: () => {},
      signal: new AbortController().signal,
    });
    await expect(run).rejects.toSatisfy(
      (error) => ResourceStepError.is(error) && ResourceCutoverError.is(error.cause),
    );
    expect(sql.log.filter((line) => line === 'DROP VIEW')).toHaveLength(CUTOVER_ATTEMPTS);
    expect(sql.log.slice(-3)).toEqual(['DROP VIEW', 'DROP TABLE target', 'CREATE TABLE target']);
  });

  it('creates no view when the probe fails', async () => {
    const sql = fakeResourceSQL([serverReadings([START])], (statement) =>
      statement.startsWith('SELECT probe') ? new Error('CANNOT_PARSE_TEXT') : null,
    );
    const run = runResourceSteps({
      sql,
      ledger: ledgerInto(sql.log),
      table: 'otel_traces',
      steps: [{ resource: 'a#rollup', cutover: CUTOVER_STEP }],
      clock: fakeClock(0),
      onProgress: () => {},
      signal: new AbortController().signal,
    });
    await expect(run).rejects.toSatisfy(
      (error) =>
        ResourceStepError.is(error) &&
        ResourceProbeError.is(error.cause) &&
        error.message ===
          'Installing "a#rollup" on otel_traces failed at "Feed the rollup": SELECT probe FORMAT Null failed; the materialized view was not created: CANNOT_PARSE_TEXT',
    );
    expect(sql.log).toEqual([]);
  });
});

describe('runResourceSteps with a drain', () => {
  const DRAIN_STEPS: ResourceStep[] = [
    { resource: 'a#rollup', metadata: statement('DROP VIEW rollup_target_mv') },
    { resource: 'otel_traces', drain: { description: 'Wait for inserts', grants: [] } },
    { resource: 'a#rollup', metadata: statement('DROP TABLE rollup_target') },
  ];

  /** Answers the first listing of running inserts with `ids`, and each later poll with `running(poll)`. */
  function processes(
    clock: ReturnType<typeof fakeClock>,
    ids: string[],
    running: (poll: number) => string[],
  ): FakeAnswer[] {
    let polls = 0;
    return [
      serverTimeAnswer(() => clock.current()),
      {
        includes: 'query_id IN {ids:Array(String)}',
        rows: (parameters) => {
          const listed = parameters.ids as string[];
          return running(polls++)
            .filter((id) => listed.includes(id))
            .map((query_id) => ({ query_id }));
        },
      },
      { includes: 'FROM system.processes', rows: () => ids.map((query_id) => ({ query_id })) },
    ];
  }

  it('drops the target after the inserts running at the drain have finished, ignoring later inserts', async () => {
    const clock = fakeClock(CUTOVER);
    const sql = fakeResourceSQL(
      processes(clock, ['q1', 'q2'], (poll) => (poll === 0 ? ['q2', 'q3'] : ['q3'])),
    );
    await runResourceSteps({
      sql,
      ledger: ledgerInto(sql.log),
      table: 'otel_traces',
      steps: DRAIN_STEPS,
      clock,
      onProgress: () => {},
      signal: new AbortController().signal,
    });
    expect({ log: sql.log, sleeps: clock.sleeps }).toEqual({
      log: ['DROP VIEW rollup_target_mv', 'DROP TABLE rollup_target'],
      sleeps: [DRAIN_POLL_MS, DRAIN_POLL_MS],
    });
  });

  it('fails before the target drop when an insert outlasts the drain timeout', async () => {
    const clock = fakeClock(CUTOVER);
    const sql = fakeResourceSQL(processes(clock, ['q1'], () => ['q1']));
    await expect(
      runResourceSteps({
        sql,
        ledger: ledgerInto(sql.log),
        table: 'otel_traces',
        steps: DRAIN_STEPS,
        clock,
        onProgress: () => {},
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(
      `failed at "Wait for inserts": 1 insert(s) that started before the materialized views were dropped were still running after ${DRAIN_TIMEOUT_MS / 1000} s: q1. Run the command again to drop the remaining tables.`,
    );
    expect(sql.log).toEqual(['DROP VIEW rollup_target_mv']);
  });
});
