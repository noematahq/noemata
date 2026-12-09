import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { AlertStateDefinition } from '@noemata/frames-schema/workflows/detection/alert_schema.ts';
import {
  alertRecordEmit,
  type AlertRecordProps,
} from '@noemata/frames/shared/workflows/detection/alert_record_emit.ts';
import { unavailableHTTPService } from '@noemata/frames/shared/effects/http_service.ts';
import { unavailableAgentSessionService } from '@noemata/frames/shared/effects/agent_session_service.ts';
import { materializeEmitBatch } from '@noemata/frames/shared/effects/emit_records.ts';
import type { WorkflowRunWindow } from '@noemata/frames/shared/workflows/runtime/run_window.ts';
import { standaloneWorkflowRuntime } from '@noemata/frames/shared/workflows/runtime/testing/standalone_workflow_runtime.ts';
import type { EffectEmitRecord } from '@noemata/frames/shared/effects/trigger_context.ts';
import type { FramesIntegrationContext } from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import type { Table } from '@noemata/table/table.ts';
import { AlertStateStaging } from '@noemata/frames/shared/workflows/detection/alert_state_staging.ts';
import { AlertGroupsNode } from '@noemata/frames/shared/workflows/detection/alert_groups_node.ts';
import { AlertMachine } from '@noemata/frames/shared/workflows/detection/alert_machine.ts';
import {
  ALERT_RETIREMENT_CONTEXT_KEY,
  ALERT_RETIREMENT_EVALUATION_KEY,
  ALERT_STATE_KEY,
} from '@noemata/frames/shared/workflows/detection/alert_state.ts';
import {
  alertRetirementDefinition,
  readAlertRetirement,
} from '@noemata/frames/shared/workflows/detection/alert_retirement.ts';
import type { WorkflowStepsInput } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { EncodedStepValue } from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';
import { decodeStepValue } from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';
import {
  exportedRunState,
  runWorkflowPipeline,
} from '@noemata/frames/shared/workflows/runtime/run_pipeline.ts';
import { createWorkflowRegistries } from '@noemata/frames/shared/workflows/runtime/workflow_registries.ts';
import { workflowWorkspace } from '@noemata/frames/shared/testing/workflow_workspace.ts';
import { WorkflowNode } from '@noemata/frames/shared/workflows/workflow_node.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { unavailableCommandRunner } from '@noemata/frames/shared/commands/unavailable_command_runner.ts';
import { createClickHouseFramesDB } from '../frames/clickhouse_frames_db.ts';

// The alert machine's join, verdict and admission are queries
// (`alert_query.ts`), so its behaviour is exercised against a real
// ClickHouse: a mock engine cannot evaluate them. The evaluations are literal
// tables shaped as a variant's lowering would produce them.

const REF = '@frames/wf.workflows.json#detector';
const WINDOW = {
  from: '2026-08-30T11:59:00.000Z',
  to: '2026-08-30T12:00:00.000Z',
  interval_ms: 60_000,
};
const NEXT_WINDOW = {
  from: '2026-08-30T12:00:00.000Z',
  to: '2026-08-30T12:01:00.000Z',
  interval_ms: 60_000,
};
const registries = createWorkflowRegistries();

let ctx: FramesIntegrationContext;

beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});

afterAll(async () => {
  await ctx?.dispose();
});

/** The columns of {@link evaluationExpression}'s rows, in order. */
const EVALUATION_COLUMNS = [
  'service',
  'value',
  'noemata.internal.alert.present',
  'noemata.internal.alert.enter.critical',
  'noemata.internal.alert.leave.critical',
  'noemata.internal.alert.enter.warning',
  'noemata.internal.alert.leave.warning',
  'noemata.internal.alert.enter.info',
  'noemata.internal.alert.leave.info',
  'noemata.internal.alert.key',
];

/**
 * The lowered evaluation a threshold-like variant would compile: the critical
 * level and the key, one instance per row. Each service name is its own key.
 */
function evaluationExpression(rows: Array<{ service: string; value: number; breaching: boolean }>) {
  return {
    '@expr/data_table': {
      '@expr/literal': rows.map((row) => ({
        service: row.service,
        value: row.value,
        'noemata.internal.alert.present': 1,
        'noemata.internal.alert.enter.critical': row.breaching ? 1 : 0,
        'noemata.internal.alert.leave.critical': row.breaching ? 0 : 1,
        'noemata.internal.alert.enter.warning': 0,
        'noemata.internal.alert.leave.warning': 1,
        'noemata.internal.alert.enter.info': 0,
        'noemata.internal.alert.leave.info': 1,
        'noemata.internal.alert.key': row.service,
      })),
    },
  };
}

function detectionStep(
  rows: Array<{ service: string; value: number; breaching: boolean }>,
  definition: AlertStateDefinition<string> = { levels: { critical: 'value > 10' } },
) {
  const groups = testInterning.cached.object(AlertGroupsNode, { names: ['service'] });
  const { identity } = groups;
  const machine = new AlertMachine(testInterning.cached, {
    definition,
    groups,
    carriedColumns: [],
    valueColumn: 'value',
    evaluationColumns: EVALUATION_COLUMNS,
    conditions: {},
    retire: null,
    flags: 'evaluation',
    stepIndex: 0,
    kept: false,
  });
  return {
    '@expr/pipeline': [
      evaluationExpression(rows),
      { '@expr/alert': { machine, persistState: true } },
      {
        '@expr/alert_record': {
          records: [
            alertRecordEmit(
              testInterning.cached,
              {
                emissionIndex: 0,
                emit: { log: {} },
                body: definition.body ?? null,
                attributes: null,
                resourceAttributes: null,
                persistent: true,
              },
              {
                kind: 'threshold',
                columns: machine.transitionColumns,
                identity,
                observedRoute: null,
              },
              machine.kept,
            ),
          ],
          metrics: null,
          workflowFrame: null,
        } satisfies AlertRecordProps,
      },
      {
        // The retirement run rebuilds these alert stages from the stored
        // detection. Its authored leave makes its evaluation select the flag
        // columns, as the evaluation above does.
        '@expr/set_step_state': new AlertStateStaging(
          {
            threshold: {
              from: 'events',
              value: 'value',
              group_by: ['service'],
              alert: {
                levels: { critical: { enter: { above: 10 }, leave: { below: 10 } } },
                emit: { log: {} },
              },
            },
          },
          null,
          [],
        ),
      },
    ],
  } as unknown as WorkflowStepsInput[0];
}

async function run(options: {
  steps: WorkflowStepsInput;
  window?: WorkflowRunWindow;
  state?: { entries: Record<string, EncodedStepValue> } | null;
  completed?: readonly EncodedStepValue[];
}) {
  const emits: EffectEmitRecord[][] = [];
  const outcome = await runWorkflowPipeline({
    workspace: workflowWorkspace({}),
    runtime: await standaloneWorkflowRuntime(
      ctx.engine,
      WorkflowNode.of(
        {
          enabled: true,
          title: 'Alert detector',
          schedule: false,
          execute: { steps: options.steps },
        },
        { ref: REF, contextDocuments: [] },
        TEST_NODE_HOST,
      ),
    ),
    runId: 'run-1',
    window: options.window ?? WINDOW,
    lookbackLimitMs: null,
    state: options.state ?? null,
    progress: null,
    services: {
      log: () => {},
      emit: {
        send: (batch) => {
          const { records } = materializeEmitBatch(batch);
          emits.push(records);
        },
        available: true,
      },
      http: unavailableHTTPService,
      agentSessions: unavailableAgentSessionService,
      commands: unavailableCommandRunner,
    },
    signal: new AbortController().signal,
    completed: options.completed ?? [],
    onStepCompleted: async () => {},
    onProgress: async () => {},
    registries,
    timeoutMs: 15_000,
  });
  return { outcome, emits };
}

function completed(outcome: object): { outputs: unknown[] } {
  if (!('completed' in outcome)) {
    const messages: string[] = [];
    let current: unknown = (outcome as { failed: { error: unknown } }).failed.error;
    while (current instanceof Error) {
      messages.push(current.message);
      current = current.cause;
    }
    throw new Error(`expected completion, got: ${messages.join(' <- ')}`);
  }
  return (outcome as { completed: { outputs: unknown[] } }).completed;
}

describe('@expr/alert on chDB', () => {
  it('retires the firing instances of a carried state', async () => {
    const fired = await run({
      steps: [
        detectionStep([
          { service: 'checkout', value: 20, breaching: true },
          { service: 'cart', value: 1, breaching: false },
        ]),
      ],
    });
    const state = exportedRunState(null, completed(fired.outcome).outputs as EncodedStepValue[])!;
    const retirement = readAlertRetirement(state.entries);
    if (!('ready' in retirement)) {
      throw new Error('expected a retirement context');
    }
    const definition = alertRetirementDefinition({
      context: retirement.ready.context,
      reason: 'disabled',
      title: 'Alert detector',
    });
    const { outcome, emits } = await run({
      steps: (definition.execute as { steps: WorkflowStepsInput }).steps,
      window: NEXT_WINDOW,
      state,
    });
    const output = decodeStepValue(completed(outcome).outputs[0] as never) as Table;
    expect(output.toRecords().map((record) => [record.service, record.kind])).toEqual([
      ['checkout', 'retired'],
    ]);
    expect(emits.flat()).toMatchObject([
      {
        severity: 'info',
        body: '@frames/wf.workflows.json#detector: service="checkout" retired from critical',
        attributes: {
          'noemata.alert.transition': 'retired',
          'noemata.alert.state': 'quiet',
          'noemata.alert.previous_level': 'critical',
          'noemata.alert.reason': 'disabled',
          'noemata.alert.fired_at': WINDOW.to,
          'noemata.detection.group.service': 'checkout',
        },
      },
    ]);
  });

  it('fires, records through the emit path, and stages its state on the checkpoint', async () => {
    const { outcome, emits } = await run({
      steps: [
        detectionStep([
          { service: 'checkout', value: 20, breaching: true },
          { service: 'cart', value: 1, breaching: false },
        ]),
      ],
    });
    const outputs = completed(outcome).outputs;
    const records = emits.flat();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      eventName: 'noemata.detection.threshold',
      severity: 'error',
      timestamp: Date.parse(WINDOW.to),
      body: '@frames/wf.workflows.json#detector: service="checkout" fired at critical (value 20)',
      attributes: {
        'noemata.detection.name': REF,
        'noemata.alert.transition': 'fired',
        'noemata.alert.level': 'critical',
        'noemata.detection.instance': expect.stringMatching(/^[a-f0-9]{64}$/),
        'noemata.detection.group.service': 'checkout',
        'noemata.threshold.value': 20,
        'noemata.alert.fired_at': WINDOW.to,
        'noemata.threshold.values': [20],
        'noemata.alert.evaluated_levels': ['critical'],
        'noemata.alert.evaluated_level': 'critical',
      },
    });
    expect(
      (records[0] as { attributes: Record<string, unknown> }).attributes[
        'noemata.alert.previous_level'
      ],
    ).toBeUndefined();

    const checkpoint = outputs[0]!;
    if (typeof checkpoint !== 'object' || checkpoint === null || !('entries' in checkpoint)) {
      throw new Error('expected the alert checkpoint to stage state entries');
    }
    const staged = checkpoint as { entries: Record<string, EncodedStepValue> };
    expect(Object.keys(staged.entries)).toEqual([
      ALERT_STATE_KEY,
      ALERT_RETIREMENT_CONTEXT_KEY,
      ALERT_RETIREMENT_EVALUATION_KEY,
    ]);
    const output = decodeStepValue(checkpoint as never) as Table;
    expect(
      output
        .toRecords()
        .map((record) => [record.service, record.level, record.kind])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ).toEqual([
      ['cart', null, null],
      ['checkout', 'critical', 'fired'],
    ]);
    expect(output.names.filter((name) => name.startsWith('noemata.'))).toEqual([]);
    const state = decodeStepValue(staged.entries[ALERT_STATE_KEY]!) as Table;
    expect(
      state
        .toRecords()
        .map((record) => [
          record.service,
          record.level,
          record.fired_at,
          Array.from(record.history_values as ArrayLike<unknown>),
          Array.from(record.history_levels as ArrayLike<unknown>),
        ])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ).toEqual([
      ['cart', null, null, [1], ['']],
      ['checkout', 'critical', WINDOW.to, [20], ['critical']],
    ]);
  });

  it('the next occurrence reads the exported state and resolves an absent instance', async () => {
    const first = await run({
      steps: [detectionStep([{ service: 'checkout', value: 20, breaching: true }])],
    });
    const state = exportedRunState(null, completed(first.outcome).outputs as []);
    const second = await run({ steps: [detectionStep([])], window: NEXT_WINDOW, state });
    completed(second.outcome);
    const records = second.emits.flat();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      severity: 'info',
      attributes: {
        'noemata.alert.transition': 'resolved',
        'noemata.alert.previous_level': 'critical',
        'noemata.detection.instance': expect.stringMatching(/^[a-f0-9]{64}$/),
        'noemata.alert.fired_at': WINDOW.to,
        'noemata.threshold.values': [20, null],
        'noemata.alert.evaluated_levels': ['critical', null],
      },
    });
  });

  it('a limit admits worst-first by default, and in the authored order when one is spelled', async () => {
    const rows = [
      { service: 'checkout', value: 20, breaching: true },
      { service: 'cart', value: 12, breaching: true },
    ];
    const ranked = await run({
      steps: [detectionStep(rows, { levels: { critical: 'value > 10' }, limit: 1 })],
    });
    completed(ranked.outcome);
    expect(
      ranked.emits.flat().map((record) => record.attributes['noemata.detection.group.service']),
    ).toEqual(['checkout']);
    const ordered = await run({
      steps: [
        detectionStep(rows, {
          levels: { critical: 'value > 10' },
          limit: 1,
          order_by: { by: { value: 'ASC' } },
        }),
      ],
    });
    completed(ordered.outcome);
    expect(
      ordered.emits.flat().map((record) => record.attributes['noemata.detection.group.service']),
    ).toEqual(['cart']);
  });

  it('a journal hit answers from the checkpoint without re-running the emit', async () => {
    const first = await run({
      steps: [detectionStep([{ service: 'checkout', value: 20, breaching: true }])],
    });
    const resumed = await run({
      steps: [detectionStep([{ service: 'checkout', value: 20, breaching: true }])],
      completed: completed(first.outcome).outputs as EncodedStepValue[],
    });
    completed(resumed.outcome);
    expect(resumed.emits).toEqual([]);
  });
});
