import { describe, expect, it } from 'vitest';
import type { FrameRunTelemetry, RunInspectable, RunQuery } from './frame_run_telemetry.ts';
import { summarizeFrameRun } from './summarize_frame_run.ts';

function query(overrides: Partial<RunQuery>): RunQuery {
  return {
    id: 'span-1',
    owner: { id: 'root' },
    sourceSQL: 'SELECT 1',
    compiledSQL: 'SELECT 1',
    start: 1_000,
    end: 1_100,
    status: 'ok',
    ...overrides,
  };
}

function inspectable(overrides: Partial<RunInspectable>): RunInspectable {
  return { id: 'root', queries: [], errors: [], children: [], ...overrides };
}

function telemetry(inspectables: RunInspectable[], loadStart = 1_000): FrameRunTelemetry {
  return { inspectables, loadStart };
}

describe('summarizeFrameRun', () => {
  it('rolls up counts and durations across the whole tree', () => {
    const summary = summarizeFrameRun(
      telemetry([
        inspectable({
          id: 'root',
          queries: [query({ id: 'a', start: 1_000, end: 1_100 })],
          children: [
            inspectable({
              id: 'root/0',
              queries: [query({ id: 'b', start: 1_050, end: 1_400 })],
              errors: [{ id: 'e1', name: 'RuntimeError', message: 'boom', queryIds: ['b'] }],
            }),
          ],
        }),
      ]),
    );

    expect(summary).toEqual({
      queryCount: 2,
      cachedQueryCount: 0,
      inMemoryQueryCount: 0,
      dbTimeMs: 450,
      errorCount: 1,
      loadEnd: 1_400,
    });
  });

  it('omits backend totals entirely when no query reported them', () => {
    const summary = summarizeFrameRun(telemetry([inspectable({ queries: [query({})] })]));

    // Absent, not zero — a zero would read as "scanned nothing" rather than
    // "the backend didn't say".
    expect('scannedRows' in summary).toBe(false);
    expect('scannedBytes' in summary).toBe(false);
  });

  it('sums the backend totals the queries that reported them carry', () => {
    const summary = summarizeFrameRun(
      telemetry([
        inspectable({
          queries: [
            query({ id: 'a', scannedRows: 100, scannedBytes: 4_096 }),
            query({ id: 'b', scannedRows: 25 }),
            query({ id: 'c' }),
          ],
        }),
      ]),
    );

    expect({ rows: summary.scannedRows, bytes: summary.scannedBytes }).toEqual({
      rows: 125,
      bytes: 4_096,
    });
  });

  it('reports the widest window the queries ran at', () => {
    const summary = summarizeFrameRun(
      telemetry([
        inspectable({
          queries: [
            query({ id: 'a', context: { timerangeStart: 5_000, timerangeEnd: 9_000 } }),
            // A comparison query reaches further back; the union is what the run touched.
            query({ id: 'b', context: { timerangeStart: 1_000, timerangeEnd: 5_000 } }),
            query({ id: 'c' }),
          ],
        }),
      ]),
    );

    expect(summary.timerange).toEqual({ start: 1_000, end: 9_000 });
  });

  it('has no timerange when nothing reported one', () => {
    const summary = summarizeFrameRun(telemetry([inspectable({ queries: [query({})] })]));
    expect(summary.timerange).toBeUndefined();
  });

  it('counts in-memory queries separately and keeps them out of the cost', () => {
    // They never reach the backend, so folding them into the query count or DB
    // time would dilute what the run actually cost.
    const summary = summarizeFrameRun(
      telemetry([
        inspectable({
          queries: [
            query({ id: 'a', cache: 'memory', end: 1_001 }),
            query({ id: 'b', end: 1_300 }),
          ],
        }),
      ]),
    );
    expect({
      backend: summary.queryCount,
      inMemory: summary.inMemoryQueryCount,
      ms: summary.dbTimeMs,
    }).toEqual({ backend: 1, inMemory: 1, ms: 300 });
  });

  it('counts cache-served reads apart and charges the run only for what executed', () => {
    // One execution, three blocks reading it: `b` joined it in flight, `c`
    // replayed it afterwards. Billing all three is what made a run report
    // several times the database time ClickHouse actually charged.
    const summary = summarizeFrameRun(
      telemetry([
        inspectable({
          queries: [
            query({ id: 'a', cache: 'miss', start: 1_000, end: 2_500, scannedRows: 1_800_000 }),
            query({ id: 'b', cache: 'shared', start: 1_010, end: 2_500 }),
            query({ id: 'c', cache: 'hit', start: 3_000, end: 3_001 }),
          ],
        }),
      ]),
    );

    expect(summary).toEqual({
      queryCount: 1,
      cachedQueryCount: 2,
      inMemoryQueryCount: 0,
      dbTimeMs: 1_500,
      scannedRows: 1_800_000,
      errorCount: 0,
      // The last read still marks when the frame had its data, executed or not.
      loadEnd: 3_001,
    });
  });

  it('is all zeroes for a run that issued nothing', () => {
    expect(summarizeFrameRun(telemetry([], 0))).toEqual({
      queryCount: 0,
      cachedQueryCount: 0,
      inMemoryQueryCount: 0,
      dbTimeMs: 0,
      errorCount: 0,
      loadEnd: 0,
    });
  });
});
