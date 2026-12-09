// End-to-end telemetry over the real (chDB) ClickHouse runtime: render a frame,
// let its queries execute through `createClickHouseDBEngine`, and assert that
// the spans/logs the runtime emits are joined into `FrameRunTelemetry` with the
// attributes the debug panel / `runFrame` surface. Complements the pure-unit
// `build_frame_run_telemetry.test.ts` (which hand-builds spans): this file
// proves the real DB runtime actually stamps cache / rows / executed SQL / the
// in-memory fast path / errors, and that node + frame attribution flows.
import { context, trace } from '@opentelemetry/api';
import { logs } from '@opentelemetry/api-logs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initServerTelemetry } from '@noemata/telemetry/server';
import { TelemetryCapture, registerTelemetryCapture } from '@noemata/telemetry';
import { buildFrameRunTelemetry } from '@noemata/frames/shared/debug/build_frame_run_telemetry.ts';
import type {
  FrameRunTelemetry,
  RunError,
  RunQuery,
} from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import type { FrameHarness } from '@noemata/frames/shared/testing/integration/helpers/frame_harness.ts';
import { withFrame } from '@noemata/frames/shared/testing/integration/helpers/scenario.ts';
import { probe } from '@noemata/frames/shared/runner/probe_block.ts';
import { tracesViewFrame } from '@noemata/frames/shared/testing/integration/fixtures/frames.ts';
import { CANONICAL_DATASET } from '@noemata/frames/shared/testing/integration/fixtures/datasets.ts';
import { countByService } from '@noemata/frames/shared/testing/integration/helpers/reference.ts';
import type { FramesIntegrationContext } from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import type { GetSuiteContext } from '@noemata/frames/shared/testing/integration/suite_context.ts';
import { createClickHouseFramesDB } from './clickhouse_frames_db.ts';

/** All queries and errors across the joined inspectable tree, depth-first. */
function flatten(t: FrameRunTelemetry): { queries: RunQuery[]; errors: RunError[] } {
  const queries: RunQuery[] = [];
  const errors: RunError[] = [];
  const walk = (nodes: FrameRunTelemetry['inspectables']): void => {
    for (const node of nodes) {
      queries.push(...node.queries);
      errors.push(...node.errors);
      walk(node.children);
    }
  };
  walk(t.inspectables);
  return { queries, errors };
}

describe('frame run telemetry (chDB)', () => {
  let ctx: FramesIntegrationContext;
  let capture: TelemetryCapture;
  let detachCapture: () => void;
  let get: GetSuiteContext;

  beforeAll(async () => {
    ctx = await createClickHouseFramesDB({ engine: 'Memory' });
    get = () => ({
      engine: ctx.engine,
      conventions: ctx.conventions,
      createDataset: () => ctx.createDataset(),
    });
    // Recording providers must exist for anything to capture, and OTel globals
    // are first-write-wins — so clear whatever else the worker registered before
    // installing ours. No collector is configured, so this records without
    // exporting.
    trace.disable();
    logs.disable();
    context.disable();
    await initServerTelemetry({});
    capture = new TelemetryCapture();
    detachCapture = registerTelemetryCapture(capture);
  });

  afterAll(async () => {
    detachCapture?.();
    await ctx?.dispose();
    trace.disable();
    logs.disable();
    context.disable();
  });

  beforeEach(() => capture.clear());

  function build(harness: FrameHarness): FrameRunTelemetry {
    return buildFrameRunTelemetry({
      root: harness.blockEngine.buildSnapshot().root,
      readableNodeId: (id) => harness.blockEngine.readableNodeId(id),
      resolveSource: (id) => harness.blockEngine.getNodeSourceLocation(id),
      spans: capture.getSpans(),
      logs: capture.getLogs(),
    });
  }

  it('lifts real ClickHouse span attributes onto the query', async () => {
    await withFrame(
      get,
      (data) => tracesViewFrame(data.tableName('traces')),
      async ({ harness, data }) => {
        await data.ingest(CANONICAL_DATASET);
        // Clear the view-compilation / schema-inference spans from harness
        // setup, so only this query's telemetry is under assertion.
        capture.clear();
        await harness.settle(
          probe({
            '@expr/query': `SELECT ServiceName, count(*) AS Count FROM ${data.tableName('traces')} GROUP BY ServiceName`,
          }),
        );
        expect(harness.errors).toEqual([]);

        const { queries } = flatten(build(harness));
        const query = queries.find((q) => /count/i.test(q.compiledSQL));
        expect(query, 'the GROUP BY query should be captured').toBeDefined();
        expect(query!.operation).toBe('SELECT');
        expect(query!.format).toBe('arrow');
        expect(query!.status).toBe('ok');
        expect(typeof query!.cache).toBe('string');
        // Returned rows == one row per service group.
        expect(query!.returnedRows).toBe(countByService(CANONICAL_DATASET.spans).length);
        expect(query!.compiledSQL).toContain('SELECT');
        // The server-assigned query id is lifted off the transport provenance.
        // (chDB runs in-process and emits no `X-ClickHouse-Summary` header, so
        // the scan/result summary is only asserted in the unit tests, which
        // craft that header — `parseClickHouseSummary` /
        // `build_frame_run_telemetry`.)
        expect(query!.queryId, 'server query id should be surfaced').toBeTruthy();
        // Attributed to the session's initial render (index 0).
        expect(query!.renderSessionId, 'render session id should be surfaced').toBeTruthy();
        expect(query!.renderIndex).toBe(0);
        // Attributed to this frame's session.
        expect(query!.frameId).toBe(harness.runtime.frame.route?.frameId);
      },
    );
  });

  it('advances the render index across re-renders within one session', async () => {
    await withFrame(
      get,
      (data) => tracesViewFrame(data.tableName('traces')),
      async ({ harness, data }) => {
        await data.ingest(CANONICAL_DATASET);

        // First settle → the session's initial render (index 0).
        capture.clear();
        await harness.settle(
          probe({ '@expr/query': `SELECT ServiceName FROM ${data.tableName('traces')}` }),
        );
        const first = flatten(build(harness)).queries.find((q) =>
          /ServiceName/i.test(q.compiledSQL),
        );
        expect(first?.renderSessionId, 'first query carries a render session').toBeTruthy();
        expect(first?.renderIndex).toBe(0);

        // A second settle re-renders on the SAME engine → same session, next
        // render index — the session id is stable across refreshes, the index
        // advances.
        capture.clear();
        await harness.settle(
          probe({ '@expr/query': `SELECT SpanName FROM ${data.tableName('traces')}` }),
        );
        const second = flatten(build(harness)).queries.find((q) => /SpanName/i.test(q.compiledSQL));
        expect(second?.renderSessionId).toBe(first?.renderSessionId);
        expect(second?.renderIndex).toBe(1);
      },
    );
  });

  it('captures an in-memory-served query and tags it cache=memory', async () => {
    // A projection + ORDER BY over an inline `@expr/data_table` is exactly what
    // the in-memory planner accepts (GROUP BY goes to the database), so
    // this runs on the local fast path. Its span carries no remote-call
    // attributes, so the join must still recognize it (the drop bug this guards).
    const catalog = [
      { ServiceName: 'web', tier: 'frontend' },
      { ServiceName: 'api', tier: 'backend' },
      { ServiceName: 'db', tier: 'backend' },
    ];
    await withFrame(
      get,
      (data) => tracesViewFrame(data.tableName('traces')),
      async ({ harness, data }) => {
        await data.ingest(CANONICAL_DATASET);
        capture.clear();
        await harness.settle(
          probe({
            '@expr/query': {
              from: { '@expr/data_table': catalog },
              select: { as: { ServiceName: 'ServiceName', tier: 'tier' } },
              order_by: { by: { ServiceName: 'ASC' } },
              // A bound LIMIT is the one placeholder the in-memory planner
              // accepts, so it is what makes this query carry a parameter at
              // all — without it the capture assertions below prove nothing.
              limit: { sql: '{row_limit:Int32}', parameters: { row_limit: 2 } },
            },
          }),
        );
        expect(harness.errors).toEqual([]);

        const { queries } = flatten(build(harness));
        const inMemory = queries.find((q) => q.cache === 'memory');
        expect(inMemory, 'an in-memory-served query should be captured, not dropped').toBeDefined();
        expect(inMemory!.status).toBe('ok');
        // The captured statement is value-substituted on this path too. It is
        // the one path that never reaches the remote executor, so it is where
        // the inlining silently regressed to raw `{name:Type}` holes.
        // A name with a bound value prints as the name of its position.
        expect(inMemory!.compiledSQL, 'the fingerprint keeps its placeholder').toContain(
          '{qp0:Int32}',
        );
        expect(inMemory!.executedSQL, 'in-memory executed SQL should be captured').toBeDefined();
        expect(inMemory!.executedSQL).toContain('LIMIT 2');
        expect(inMemory!.executedSQL).not.toContain('{qp0');
      },
    );
  });

  it('surfaces a failing query as an errored query plus a correlated error', async () => {
    await withFrame(
      get,
      (data) => tracesViewFrame(data.tableName('traces')),
      async ({ harness, data }) => {
        await data.ingest(CANONICAL_DATASET);
        capture.clear();
        await harness.settle(
          probe({ '@expr/query': `SELECT NoSuchColumn FROM ${data.tableName('traces')}` }),
        );

        const { queries, errors } = flatten(build(harness));
        // The failed query span is captured with error status.
        expect(queries.some((q) => q.status === 'error')).toBe(true);
        // And a correlated error naming the offending column surfaces.
        expect(errors.some((e) => /NoSuchColumn/i.test(e.message))).toBe(true);
      },
    );
  });
});
