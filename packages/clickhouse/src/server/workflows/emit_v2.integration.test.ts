import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { planSQL } from '@noemata/frames/shared/db/engine_plan.ts';
import { unavailableHTTPService } from '@noemata/frames/shared/effects/http_service.ts';
import { unavailableAgentSessionService } from '@noemata/frames/shared/effects/agent_session_service.ts';
import { materializeEmitBatch } from '@noemata/frames/shared/effects/emit_records.ts';
import type {
  EffectEmitLogRecord,
  EffectEmitMetricSumRecord,
  EffectEmitRecord,
} from '@noemata/frames/shared/effects/trigger_context.ts';
import { isEmitLogRecord } from '@noemata/frames/shared/effects/trigger_context.ts';
import type { EmitProjectionError } from '@noemata/frames/shared/effects/effect_errors.ts';
import { standaloneWorkflowRuntime } from '@noemata/frames/shared/workflows/runtime/testing/standalone_workflow_runtime.ts';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import type { FramesIntegrationContext } from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import type { WorkflowStepsInput } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { WorkflowPipelineOutcome } from '@noemata/frames/shared/workflows/runtime/run_pipeline.ts';
import { runWorkflowPipeline } from '@noemata/frames/shared/workflows/runtime/run_pipeline.ts';
import { createWorkflowRegistries } from '@noemata/frames/shared/workflows/runtime/workflow_registries.ts';
import { workflowWorkspace } from '@noemata/frames/shared/testing/workflow_workspace.ts';
import { WorkflowNode } from '@noemata/frames/shared/workflows/workflow_node.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { unavailableCommandRunner } from '@noemata/frames/shared/commands/unavailable_command_runner.ts';
import { createClickHouseFramesDB } from '../frames/clickhouse_frames_db.ts';
import { expectPlannerRefusals } from './planner_coverage_setup.ts';

// The emit paths a mock engine cannot execute: a `where` or a computed value
// sends the projection query to the database (chDB) through the inline
// external-table mechanism, and the time expressions produce real ClickHouse
// column types on the Arrow wire.

expectPlannerRefusals({
  'function "toDateTime64" is not supported in memory': 1,
  'function "toStartOfMinute" is not supported in memory': 1,
});

const REF = '@frames/emit.workflows.json#detector';
const WINDOW = {
  from: '2026-08-31T12:00:00.000Z',
  to: '2026-08-31T12:05:00.000Z',
  interval_ms: 300_000,
};

const registries = createWorkflowRegistries();

let ctx: FramesIntegrationContext;

beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});

afterAll(async () => {
  await ctx?.dispose();
});

function logRecords(emits: EffectEmitRecord[][]): EffectEmitLogRecord[] {
  return emits.flat().filter(isEmitLogRecord);
}

async function run(
  steps: WorkflowStepsInput,
  options: { engine?: DBEngine } = {},
): Promise<{
  outcome: WorkflowPipelineOutcome;
  emits: EffectEmitRecord[][];
  failures: EmitProjectionError[];
}> {
  const emits: EffectEmitRecord[][] = [];
  const failures: EmitProjectionError[] = [];
  const outcome = await runWorkflowPipeline({
    workspace: workflowWorkspace({}),
    runtime: await standaloneWorkflowRuntime(
      options.engine ?? ctx.engine,
      WorkflowNode.of(
        {
          enabled: true,
          title: 'Emit detector',
          schedule: false,
          execute: { steps },
        },
        { ref: REF, contextDocuments: [] },
        TEST_NODE_HOST,
      ),
    ),
    runId: 'run-1',
    window: WINDOW,
    lookbackLimitMs: null,
    services: {
      log: () => {},
      emit: {
        send: (batch) => {
          const { records, failures: projectionFailures } = materializeEmitBatch(batch);
          failures.push(...projectionFailures);
          emits.push(records);
        },
        available: true,
      },
      http: unavailableHTTPService,
      agentSessions: unavailableAgentSessionService,
      commands: unavailableCommandRunner,
    },
    signal: new AbortController().signal,
    completed: [],
    state: null,
    progress: null,
    onStepCompleted: async () => {},
    onProgress: async () => {},
    registries,
    timeoutMs: 15_000,
  });
  return { outcome, emits, failures };
}

const ROWS = [
  { service: 'checkout', value: 0.5, at: 1_700_000_000_500 },
  { service: 'cart', value: 0.01, at: 1_700_000_060_500 },
];

describe('@expr/emit v2 over chDB', () => {
  it('evaluates where and computed values in one database query, defaulting time to the window end', async () => {
    const { outcome, emits } = await run([
      { '@expr/data_table': { '@expr/literal': ROWS } },
      {
        '@expr/emit': {
          log: {
            event_name: 'acme.breach',
            where: 'value > 0.05',
            attributes: {
              svc: { sql: 'service' },
              pct: { sql: 'value * 100' },
              kind: { literal: 'fired' },
            },
          },
        },
      },
    ]);
    expect('completed' in outcome, JSON.stringify(outcome)).toBe(true);
    expect(emits.flat()).toHaveLength(1);
    expect(emits[0]![0]).toMatchObject({
      eventName: 'acme.breach',
      attributes: { svc: 'checkout', pct: 50, kind: 'fired' },
      timestamp: Date.parse(WINDOW.to),
      occurrence: WINDOW.to,
    });
  });

  it('multi narrows per child from one evaluation, uploading the input table once', async () => {
    const queries: string[] = [];
    // One plan executed is one upload of its inline table.
    const engine: DBEngine = {
      ...ctx.engine,
      execute: (plan, options) => {
        queries.push(planSQL(plan));
        return ctx.engine.execute(plan, options);
      },
    };
    const { outcome, emits } = await run(
      [
        { '@expr/data_table': { '@expr/literal': ROWS } },
        {
          '@expr/emit': {
            multi: {
              attributes: { svc: { sql: 'service' } },
              events: [
                { log: { event_name: 'acme.high', where: 'value > 0.05' } },
                { log: { event_name: 'acme.all', attributes: { val: { sql: 'value' } } } },
              ],
            },
          },
        },
      ],
      { engine },
    );
    expect('completed' in outcome, JSON.stringify(outcome)).toBe(true);
    const records = logRecords(emits);
    expect(records.filter((r) => r.eventName === 'acme.high').map((r) => r.attributes.svc)).toEqual(
      ['checkout'],
    );
    expect(records.filter((r) => r.eventName === 'acme.all')).toHaveLength(2);
    expect(queries).toHaveLength(1);
  });

  it('reads per-row severity from SQL and rejects a value outside the four', async () => {
    const { outcome, emits } = await run([
      { '@expr/data_table': { '@expr/literal': ROWS } },
      {
        '@expr/emit': {
          log: {
            severity: { sql: "if(value > 0.05, 'error', 'warn')" },
            attributes: { svc: { sql: 'service' } },
          },
        },
      },
    ]);
    expect('completed' in outcome, JSON.stringify(outcome)).toBe(true);
    expect(logRecords(emits).map((record) => [record.attributes.svc, record.severity])).toEqual([
      ['checkout', 'error'],
      ['cart', 'warn'],
    ]);

    const invalid = await run([
      { '@expr/data_table': { '@expr/literal': ROWS } },
      {
        '@expr/emit': {
          multi: {
            events: [
              { log: { event_name: 'acme.ok' } },
              { log: { event_name: 'acme.bad', severity: { sql: "'critical'" } } },
            ],
          },
        },
      },
    ]);
    expect('completed' in invalid.outcome).toBe(true);
    expect(invalid.failures.map((error) => error.label)).toEqual(['acme.bad']);
    expect(logRecords(invalid.emits).map((record) => record.eventName)).toEqual([
      'acme.ok',
      'acme.ok',
    ]);
  });

  it('reads DateTime (uint32 seconds) and DateTime64 record times correctly', async () => {
    const { outcome, emits } = await run([
      { '@expr/data_table': { '@expr/literal': ROWS } },
      {
        '@expr/emit': {
          multi: {
            where: "service = 'checkout'",
            events: [
              // toStartOfMinute returns a bare DateTime — uint32 epoch seconds
              // on the Arrow wire; read as seconds, not milliseconds (the
              // minute floor of 1_700_000_000.5s is 1_699_999_980s).
              {
                log: {
                  event_name: 'acme.dt',
                  time: { sql: 'toStartOfMinute(toDateTime64(at / 1000, 3))' },
                },
              },
              { log: { event_name: 'acme.dt64', time: { sql: 'toDateTime64(at / 1000, 3)' } } },
            ],
          },
        },
      },
    ]);
    expect('completed' in outcome, JSON.stringify(outcome)).toBe(true);
    const byName = Object.fromEntries(logRecords(emits).map((r) => [r.eventName, r.timestamp]));
    expect(byName).toEqual({
      'acme.dt': 1_699_999_980_000,
      'acme.dt64': 1_700_000_000_500,
    });
  });

  it('an unparseable time fails one projection, not the batch', async () => {
    const { outcome, emits, failures } = await run([
      { '@expr/data_table': { '@expr/literal': ROWS } },
      {
        '@expr/emit': {
          multi: {
            where: "service = 'checkout'",
            events: [
              { log: { event_name: 'acme.ok' } },
              { log: { event_name: 'acme.bad', time: { literal: 'not a date' } } },
            ],
          },
        },
      },
    ]);
    expect('completed' in outcome).toBe(true);
    expect(failures.map((error) => error.label)).toEqual(['acme.bad']);
    expect(logRecords(emits).map((record) => record.eventName)).toEqual(['acme.ok']);
  });

  it('computes metric readings and DateTime bucket bounds in the projection query', async () => {
    const { outcome, emits } = await run([
      { '@expr/data_table': { '@expr/literal': ROWS } },
      {
        '@expr/emit': {
          metric_sum: {
            name: 'acme.pct',
            unit: '%',
            value: 'value * 100',
            time: { sql: 'toDateTime64(at / 1000, 3)' },
            start_time: 'toDateTime64(at / 1000 - 60, 3)',
            attributes: { svc: { sql: 'service' } },
          },
        },
      },
    ]);
    expect('completed' in outcome, JSON.stringify(outcome)).toBe(true);
    const points = emits
      .flat()
      .filter((record): record is EffectEmitMetricSumRecord => record.signal === 'metric_sum')
      .map((record) => [
        record.attributes.svc,
        record.value,
        'startTimestamp' in record ? record.startTimestamp : null,
        record.timestamp,
      ]);
    expect(points).toEqual([
      ['checkout', 50, 1_699_999_940_500, 1_700_000_000_500],
      ['cart', 1, 1_700_000_000_500, 1_700_000_060_500],
    ]);
  });

  it('a metric with no authored times carries the occurrence bucket bounds', async () => {
    const { outcome, emits } = await run([
      { '@expr/data_table': { '@expr/literal': [ROWS[0]!] } },
      { '@expr/emit': { metric_gauge: { name: 'acme.reading', value: 'value' } } },
    ]);
    expect('completed' in outcome, JSON.stringify(outcome)).toBe(true);
    const [point] = emits.flat();
    expect(point).toMatchObject({
      signal: 'metric_gauge',
      value: 0.5,
      timestamp: Date.parse(WINDOW.to),
      occurrence: WINDOW.to,
    });
  });

  it('attribute names spelling SQL literals are quoted aliases, never parsed', async () => {
    const { outcome, emits } = await run([
      { '@expr/data_table': { '@expr/literal': [ROWS[0]!] } },
      {
        '@expr/emit': {
          log: {
            where: 'value > 0',
            attributes: {
              null: { sql: 'service' },
              true: { sql: 'value' },
              inf: { sql: 'value * 2' },
            },
          },
        },
      },
    ]);
    expect('completed' in outcome, JSON.stringify(outcome)).toBe(true);
    expect(emits[0]![0]!.attributes).toEqual({ null: 'checkout', true: 0.5, inf: 1 });
  });
});
