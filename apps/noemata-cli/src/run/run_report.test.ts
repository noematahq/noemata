import { describe, expect, it } from 'vitest';
import type { FrameRunTelemetry } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import type { RunFrameResult } from '@noemata/frames/shared/runner/run_frame.ts';
import { RuntimeError } from '@noemata/frames/shared/blocks/runtime/engine_errors.ts';
import { buildRunReport } from './run_report.ts';

const EMPTY_TELEMETRY: FrameRunTelemetry = { inspectables: [], loadStart: 0 };

function result(overrides: Partial<RunFrameResult> = {}): RunFrameResult {
  return {
    settled: true,
    errors: [],
    unhandledErrors: [],
    pendingNodes: [],
    activations: [],
    snapshot: { settled: true, root: null } as RunFrameResult['snapshot'],
    telemetryRecording: true,
    telemetry: EMPTY_TELEMETRY,
    ...overrides,
  };
}

const build = (
  overrides: Partial<RunFrameResult> = {},
  requestedWindow?: { from: string; to: string },
) =>
  buildRunReport({
    runId: 'run-1',
    routeId: 'services/checkout',
    documentPath: '@frames/services/checkout.frame.json',
    params: { ServiceName: 'checkout' },
    requestedWindow,
    viewIssues: [],
    preview: null,
    startedAt: 1_700_000_000_000,
    durationMs: 1_421,
    result: result(overrides),
  });

describe('buildRunReport', () => {
  it('reports a clean run', () => {
    expect(build()).toEqual({
      runId: 'run-1',
      ok: true,
      routeId: 'services/checkout',
      path: '@frames/services/checkout.frame.json',
      params: { ServiceName: 'checkout' },
      window: { requested: null, effective: null },
      settled: true,
      startedAt: 1_700_000_000_000,
      durationMs: 1_421,
      errors: [],
      failedQueries: [],
      viewIssues: [],
      pendingNodes: [],
      telemetryRecording: true,
      preview: null,
      stats: {
        queryCount: 0,
        cachedQueryCount: 0,
        inMemoryQueryCount: 0,
        dbTimeMs: 0,
        errorCount: 0,
        loadEnd: 0,
      },
      telemetry: EMPTY_TELEMETRY,
    });
  });

  it('carries engine errors with their source location, and is not ok', () => {
    const error = new RuntimeError({
      pointer: '/page/1',
      readablePath: 'latency_chart/0',
      node: null,
      cause: new Error('Unknown column'),
    });
    const report = build({ errors: [error] });

    expect({ ok: report.ok, errors: report.errors }).toEqual({
      ok: false,
      errors: [
        {
          message: error.message,
          pointer: '/page/1',
          readablePath: 'latency_chart/0',
        },
      ],
    });
  });

  it('is not ok when the render did not settle, and names the pending nodes', () => {
    const report = build({ settled: false, pendingNodes: ['/page/2 (@block/table)'] });
    expect({ ok: report.ok, settled: report.settled, pending: report.pendingNodes }).toEqual({
      ok: false,
      settled: false,
      pending: ['/page/2 (@block/table)'],
    });
  });

  it('surfaces an escaped error only when the engine caught nothing', () => {
    // The multicast query pipeline double-reports, so an unhandled error
    // alongside an engine error is a duplicate, not a second failure.
    const caught = new RuntimeError({
      pointer: null,
      readablePath: 'a/0',
      node: null,
      cause: new Error('caught'),
    });
    expect(
      build({ errors: [caught], unhandledErrors: [new Error('duplicate')] }).errors,
    ).toHaveLength(1);
    expect(build({ unhandledErrors: [new Error('escaped')] }).errors).toEqual([
      { message: 'escaped' },
    ]);
  });

  it('fails the run on a rejected query, even when the frame rendered cleanly over it', () => {
    // A consumer is free to catch a failed query and degrade — the schema
    // lookups behind filter affordances do exactly that — so the engine's
    // error boundary sees nothing and the render settles. Reporting `ok` here
    // would be the command lying about the run.
    const report = build({
      telemetry: {
        loadStart: 1_000,
        inspectables: [
          {
            id: 'log_table',
            queries: [
              {
                id: 'span-bad',
                owner: { id: 'owner' },
                sourceSQL: 'DESCRIBE (SELECT * FROM logs)',
                compiledSQL: 'DESCRIBE (SELECT * FROM logs)',
                start: 1_000,
                end: 1_040,
                status: 'error',
              },
            ],
            errors: [
              {
                id: 'e1',
                name: 'Error',
                message: 'Unknown expression or function identifier `ScopeName`\nin scope …',
                queryIds: ['span-bad'],
              },
            ],
            children: [],
          },
        ],
      },
    });

    expect({ ok: report.ok, settled: report.settled, failed: report.failedQueries }).toEqual({
      ok: false,
      settled: true,
      failed: [
        {
          id: 'span-bad',
          owner: 'log_table',
          label: 'DESCRIBE (SELECT * FROM logs)',
          message: 'Unknown expression or function identifier `ScopeName`\nin scope …',
        },
      ],
    });
  });

  it('reports a rejected query with no correlated error, message omitted', () => {
    const report = build({
      telemetry: {
        loadStart: 0,
        inspectables: [
          {
            id: 'n',
            queries: [
              {
                id: 's',
                owner: { id: 'owner' },
                sourceSQL: 'SELECT 1',
                compiledSQL: 'SELECT 1',
                start: 0,
                end: 1,
                status: 'error',
              },
            ],
            errors: [],
            children: [],
          },
        ],
      },
    });
    expect(report.failedQueries).toEqual([{ id: 's', owner: 'n', label: 'SELECT 1' }]);
  });

  it('does not treat a cancelled query as a failure', () => {
    // Superseded or unsubscribed queries are ordinary control flow.
    const report = build({
      telemetry: {
        loadStart: 0,
        inspectables: [
          {
            id: 'n',
            queries: [
              {
                id: 's',
                owner: { id: 'owner' },
                sourceSQL: 'SELECT 1',
                compiledSQL: 'SELECT 1',
                start: 0,
                end: 1,
                status: 'cancelled',
              },
            ],
            errors: [],
            children: [],
          },
        ],
      },
    });
    expect({ ok: report.ok, failed: report.failedQueries }).toEqual({ ok: true, failed: [] });
  });

  it('carries through that telemetry was not recorded, so the report can say so', () => {
    // `failedQueries` is empty here because nothing was retained, not because
    // nothing failed — `ok` alone would be a false green.
    const report = build({ telemetryRecording: false });
    expect({ recording: report.telemetryRecording, failed: report.failedQueries }).toEqual({
      recording: false,
      failed: [],
    });
  });

  it('reports the requested window alongside the one the queries ran at', () => {
    const report = build(
      {
        telemetry: {
          loadStart: 1_000,
          inspectables: [
            {
              id: 'root',
              queries: [
                {
                  id: 'span-1',
                  owner: { id: 'owner' },
                  sourceSQL: 'SELECT 1',
                  compiledSQL: 'SELECT 1',
                  start: 1_000,
                  end: 1_200,
                  status: 'ok',
                  context: { timerangeStart: 5_000, timerangeEnd: 9_000 },
                },
              ],
              errors: [],
              children: [],
            },
          ],
        },
      },
      { from: 'now-15m', to: 'now' },
    );

    expect(report.window).toEqual({
      requested: { from: 'now-15m', to: 'now' },
      effective: { start: 5_000, end: 9_000 },
    });
    expect(report.stats).toMatchObject({ queryCount: 1, dbTimeMs: 200 });
  });
});
