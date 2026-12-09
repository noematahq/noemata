import { float64, utf8 } from '@uwdata/flechette';
import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import type { WorkflowExecute } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { DetectionThreshold } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import type { AlertLevel } from '@noemata/frames-schema/workflows/records/record_severity.ts';
import { unavailableHTTPService } from '../../effects/http_service.ts';
import { unavailableAgentSessionService } from '../../effects/agent_session_service.ts';
import { materializeEmitBatch } from '../../effects/emit_records.ts';
import type { WorkflowRunWindow } from '../runtime/run_window.ts';
import { createMockDBEngine } from '../../blocks/nodes/testing/create_mock_db_runtime.ts';
import type {
  EffectEmitLogRecord,
  EffectEmitMetricGaugeRecord,
} from '../../effects/trigger_context.ts';
import { isEmitLogRecord } from '../../effects/trigger_context.ts';
import type { EncodedStepValue } from '../runtime/step_value_codec.ts';
import { runWorkflowPipeline } from '../runtime/run_pipeline.ts';
import { standaloneWorkflowRuntime } from '../runtime/testing/standalone_workflow_runtime.ts';
import { createWorkflowRegistries } from '../runtime/workflow_registries.ts';
import { workflowWorkspace } from '../../testing/workflow_workspace.ts';
import { WorkflowNode } from '../workflow_node.ts';
import { TEST_NODE_HOST } from '../../testing/test_node_host.ts';
import { decodeStepValue } from '../runtime/step_value_codec.ts';
import { unavailableCommandRunner } from '../../commands/unavailable_command_runner.ts';
import {
  alertTestFlags,
  alertTestKeys,
  carriedState,
  completedOutputs,
} from './alert_test_pipeline.ts';
import { ALERT_KEY_COLUMN } from './alert_state.ts';

const registries = createWorkflowRegistries();

const WINDOW = {
  from: '2026-08-30T11:59:00.000Z',
  to: '2026-08-30T12:00:00.000Z',
  interval_ms: 60_000,
};

/**
 * What the lowered threshold query produces for one occurrence — served as
 * the canned result of the run's one database query, since the mock engine
 * executes no SQL. Shapes must match the lowering: the group column, the
 * `value` reading, and the flag columns of the three levels, of which one
 * is configured.
 */
function flaggedTable(
  rows: Array<{ service: string; value: number }>,
  entered: readonly (AlertLevel | null)[],
): Table {
  const flags = alertTestFlags(entered);
  return Table.fromArrays(
    {
      ServiceName: rows.map((row) => row.service),
      value: rows.map((row) => row.value),
      ...flags,
      ...alertTestKeys(rows.map((row) => [row.service])),
    },
    {
      types: {
        ServiceName: utf8(),
        ...Object.fromEntries(['value', ...Object.keys(flags)].map((name) => [name, float64()])),
        [ALERT_KEY_COLUMN]: utf8(),
      },
    },
  );
}

function evaluationTable(rows: Array<{ service: string; value: number; breaching: boolean }>) {
  return flaggedTable(
    rows,
    rows.map((row) => (row.breaching ? 'warning' : null)),
  );
}

/**
 * What the lowered query of a detection whose levels are plain comparators
 * produces: the group column, the `value` reading and the key. The alert
 * transition computes the flags.
 */
function readingTable(rows: Array<{ service: string; value: number }>): Table {
  return Table.fromArrays(
    {
      ServiceName: rows.map((row) => row.service),
      value: rows.map((row) => row.value),
      ...alertTestKeys(rows.map((row) => [row.service])),
    },
    { types: { ServiceName: utf8(), value: float64(), [ALERT_KEY_COLUMN]: utf8() } },
  );
}

function recommendationEvaluationTable(): Table {
  return readingTable([{ service: 'checkout', value: 0.2 }]);
}

const DETECTION: DetectionThreshold = {
  from: 'traces',
  group_by: 'ServiceName',
  value: 'EntryErrorRate',
  alert: {
    levels: { warning: { enter: { above: 0.05 }, leave: { below: 0.03 } } },
    emit: { log: {} },
  },
  attributes: { 'subject.type': { literal: 'service' } },
};

async function run(options: {
  execute?: WorkflowExecute;
  evaluation: Table;
  window?: WorkflowRunWindow | null;
  state?: { entries: Record<string, EncodedStepValue> } | null;
  emitAvailable?: boolean;
}) {
  const emits: EffectEmitLogRecord[][] = [];
  const gauges: EffectEmitMetricGaugeRecord[] = [];
  // The emit projections stay on the in-memory planner; the one query the
  // planner refuses — the grouped evaluation statement — is served the
  // canned table.
  const engine = createMockDBEngine({
    query: async () => options.evaluation,
  });
  const outcome = await runWorkflowPipeline({
    workspace: workflowWorkspace({}),
    runtime: await standaloneWorkflowRuntime(
      engine,
      WorkflowNode.of(
        {
          enabled: true,
          title: 'Threshold detector',
          schedule: false,
          execute: options.execute ?? { threshold: DETECTION },
        },
        { ref: '@frames/wf.workflows.json#detector', contextDocuments: [] },
        TEST_NODE_HOST,
      ),
    ),
    runId: 'run-1',
    window: options.window === undefined ? WINDOW : options.window,
    lookbackLimitMs: null,
    state: options.state ?? null,
    services: {
      log: () => {},
      emit: {
        send: (batch) => {
          const { records } = materializeEmitBatch(batch);
          const logs = records.filter(isEmitLogRecord);
          if (logs.length > 0) {
            emits.push(logs);
          }
          for (const record of records) {
            if (record.signal === 'metric_gauge') {
              gauges.push(record);
            }
          }
        },
        available: options.emitAvailable ?? true,
      },
      http: unavailableHTTPService,
      agentSessions: unavailableAgentSessionService,
      commands: unavailableCommandRunner,
    },
    signal: new AbortController().signal,
    completed: [],
    progress: null,
    onStepCompleted: async () => {},
    onProgress: async () => {},
    registries,
    timeoutMs: 5_000,
  });
  return { outcome, emits, gauges };
}

describe('execute: { threshold }', () => {
  test('`alert.emit: false` opts out — the state machine runs, nothing is emitted', async () => {
    const threshold = {
      ...DETECTION,
      emit: false,
      alert: { ...DETECTION.alert!, emit: false as const },
    };
    const result = await run({
      execute: { threshold },
      emitAvailable: false,
      evaluation: evaluationTable([{ service: 'checkout', value: 0.2, breaching: true }]),
    });
    if ('failed' in result.outcome) {
      throw result.outcome.failed.error;
    }
    expect(result.outcome).toHaveProperty('completed');
    expect(result.emits).toEqual([]);
  });
  test('emits the alert-level gauge while firing and a final zero on resolution', async () => {
    const threshold = { ...DETECTION, emit: false, alert: { levels: DETECTION.alert!.levels } };
    const fired = await run({
      execute: { threshold },
      evaluation: evaluationTable([{ service: 'checkout', value: 0.2, breaching: true }]),
    });
    const resolved = await run({
      execute: { threshold },
      evaluation: evaluationTable([{ service: 'checkout', value: 0.01, breaching: false }]),
      window: { ...WINDOW, from: '2026-08-30T12:00:00.000Z', to: '2026-08-30T12:01:00.000Z' },
      state: carriedState(fired.outcome, null),
    });
    expect(
      [...fired.gauges, ...resolved.gauges].map(({ name, value, timestamp, attributes }) => ({
        name,
        value,
        timestamp: new Date(timestamp).toISOString(),
        attributes,
      })),
    ).toMatchInlineSnapshot(`
      [
        {
          "attributes": {
            "noemata.alert.fired_at": "2026-08-30T12:00:00.000Z",
            "noemata.alert.level_since": "2026-08-30T12:00:00.000Z",
            "noemata.detection.group.ServiceName": "checkout",
            "noemata.detection.instance": "7d9fe69c2b4bdc33c9bda8b08406ffc3a8143cadd93e5db1b5fb362440ac38e2",
            "noemata.detection.key": "checkout",
            "noemata.detection.kind": "threshold",
            "noemata.detection.label": "ServiceName="checkout"",
            "noemata.detection.name": "@frames/wf.workflows.json#detector",
            "subject.type": "service",
          },
          "name": "noemata.alert.level",
          "timestamp": "2026-08-30T12:00:00.000Z",
          "value": 2,
        },
        {
          "attributes": {
            "noemata.alert.fired_at": "2026-08-30T12:00:00.000Z",
            "noemata.alert.level_since": "2026-08-30T12:01:00.000Z",
            "noemata.detection.group.ServiceName": "checkout",
            "noemata.detection.instance": "7d9fe69c2b4bdc33c9bda8b08406ffc3a8143cadd93e5db1b5fb362440ac38e2",
            "noemata.detection.key": "checkout",
            "noemata.detection.kind": "threshold",
            "noemata.detection.label": "ServiceName="checkout"",
            "noemata.detection.name": "@frames/wf.workflows.json#detector",
            "subject.type": "service",
          },
          "name": "noemata.alert.level",
          "timestamp": "2026-08-30T12:01:00.000Z",
          "value": 0,
        },
      ]
    `);
  });

  test('carries a projected resource attribute from the firing occurrence onto the resolve record', async () => {
    const threshold: DetectionThreshold = {
      from: 'pods',
      group_by: 'K8sPodName',
      value: 'max(Restarts)',
      alert: { levels: { warning: { above: 3 } }, emit: { log: {} } },
      resource_attributes: { 'k8s.node.name': { sql: 'any(K8sNodeName)' } },
    };
    const evaluation = (rows: Array<{ pod: string; node: string | null; value: number }>) =>
      Table.fromArrays(
        {
          K8sPodName: rows.map((row) => row.pod),
          value: rows.map((row) => row.value),
          'noemata.internal.source.0': rows.map((row) => row.node),
          ...alertTestKeys(rows.map((row) => [row.pod])),
        },
        {
          types: {
            K8sPodName: utf8(),
            value: float64(),
            'noemata.internal.source.0': utf8(),
            [ALERT_KEY_COLUMN]: utf8(),
          },
        },
      );
    const fired = await run({
      execute: { threshold },
      evaluation: evaluation([{ pod: 'api-1', node: 'node-a', value: 5 }]),
    });
    expect(fired.outcome).toHaveProperty('completed');
    // The pod is gone from the source: the resolve row reads the stored node.
    const resolved = await run({
      execute: { threshold },
      evaluation: evaluation([]),
      window: { ...WINDOW, from: '2026-08-30T12:00:00.000Z', to: '2026-08-30T12:01:00.000Z' },
      state: carriedState(fired.outcome, null),
    });
    expect(resolved.outcome).toHaveProperty('completed');
    expect(
      [...fired.emits.flat(), ...resolved.emits.flat()].map((record) => ({
        transition: record.attributes['noemata.alert.transition'],
        resource: record.resourceAttributes,
      })),
    ).toEqual([
      { transition: 'fired', resource: { 'k8s.node.name': 'node-a' } },
      { transition: 'resolved', resource: { 'k8s.node.name': 'node-a' } },
    ]);
  });

  test('an unalerted threshold emits evaluation events by default', async () => {
    const { outcome, emits } = await run({
      execute: { threshold: { from: 'traces', group_by: 'ServiceName', value: 'count()' } },
      // An unalerted threshold selects the group dimensions and the reading.
      evaluation: Table.fromArrays(
        { ServiceName: ['checkout'], value: [3] },
        { types: { ServiceName: utf8(), value: float64() } },
      ),
    });
    expect(outcome).toHaveProperty('completed');
    expect(emits.flat()).toMatchObject([
      {
        eventName: 'noemata.detection.threshold',
        severity: 'info',
        attributes: { 'noemata.threshold.value': 3 },
      },
    ]);
  });

  test('renders a handlebars action per transition row over the group and alert columns', async () => {
    const { outcome, emits } = await run({
      execute: {
        threshold: {
          from: 'metrics',
          group_by: 'ServiceName',
          value: 'avg(Usage) / max(Request)',
          alert: { levels: { info: { below: 0.3 } }, emit: { log: {} } },
          recommend: {
            title: { literal: 'Review' },
            body: {
              handlebars:
                'Lower the CPU request of {{ServiceName}}: it uses {{[alert.value]}} of it.',
            },
          },
        },
      },
      evaluation: recommendationEvaluationTable(),
    });

    expect(outcome).toHaveProperty('completed');
    expect(emits[0]![0]).toMatchObject({
      eventName: 'noemata.detection.threshold',
      attributes: {
        'noemata.recommendation.body': 'Lower the CPU request of checkout: it uses 0.2 of it.',
        'noemata.alert.transition': 'fired',
      },
    });
  });

  test('emits authored recommendation attributes', async () => {
    const { outcome, emits } = await run({
      execute: {
        threshold: {
          from: 'metrics',
          group_by: 'ServiceName',
          value: 'avg(Usage) / max(Request)',
          alert: { levels: { info: { below: 0.3 } }, emit: { log: {} } },
          recommend: {
            title: { literal: 'Review' },
            body: { literal: 'Lower the CPU request.' },
            attributes: { savings: 0.8, unit: { literal: 'cores' } },
          },
        },
      },
      evaluation: recommendationEvaluationTable(),
    });

    expect(outcome).toHaveProperty('completed');
    expect(emits).toHaveLength(1);
    expect(emits[0]).toHaveLength(1);
    expect(emits[0]![0]).toMatchObject({
      eventName: 'noemata.detection.threshold',
      severity: 'info',
      attributes: {
        'noemata.recommendation.body': 'Lower the CPU request.',
        savings: 0.8,
        unit: 'cores',
        'noemata.alert.transition': 'fired',
      },
    });
  });

  test('a group with a NULL dimension value fires and resolves each instance by its key', async () => {
    const threshold: DetectionThreshold = {
      ...DETECTION,
      group_by: ['ServiceName', 'Region'],
      alert: { levels: { warning: { above: 0.05 } }, emit: { log: {} } },
    };
    const evaluation = (rows: Array<{ service: string; region: string | null; value: number }>) =>
      Table.fromArrays(
        {
          ServiceName: rows.map((row) => row.service),
          Region: rows.map((row) => row.region),
          value: rows.map((row) => row.value),
          ...alertTestKeys(rows.map((row) => [row.service, row.region])),
        },
        {
          types: {
            ServiceName: utf8(),
            Region: utf8(),
            value: float64(),
            [ALERT_KEY_COLUMN]: utf8(),
          },
        },
      );
    const fired = await run({
      execute: { threshold },
      evaluation: evaluation([
        { service: 'checkout', region: null, value: 0.2 },
        { service: 'checkout', region: 'eu', value: 0.3 },
      ]),
    });
    const resolved = await run({
      execute: { threshold },
      evaluation: evaluation([{ service: 'checkout', region: 'eu', value: 0.3 }]),
      window: { ...WINDOW, from: '2026-08-30T12:00:00.000Z', to: '2026-08-30T12:01:00.000Z' },
      state: carriedState(fired.outcome, null),
    });
    const output = (outcome: object) =>
      decodeStepValue(completedOutputs(outcome)[0] as never) as Table;
    expect({
      columns: output(fired.outcome).names,
      rows: [fired, resolved].map(({ outcome }) =>
        output(outcome)
          .toRecords()
          .map((row) => [row.ServiceName, row.Region, row.level, row.kind]),
      ),
      records: [...fired.emits.flat(), ...resolved.emits.flat()].map((record) => [
        record.attributes['noemata.alert.transition'],
        record.attributes['noemata.detection.key'],
        record.attributes['noemata.detection.label'],
        record.attributes['noemata.detection.instance'],
      ]),
    }).toMatchInlineSnapshot(`
      {
        "columns": [
          "ServiceName",
          "Region",
          "value",
          "level",
          "kind",
          "fired_at",
          "level_since",
          "has_data",
        ],
        "records": [
          [
            "fired",
            "checkout,~null",
            "ServiceName="checkout", Region=NULL",
            "aa771f6712a31ae09ab8dd5b3b439f7b6b4a7612db054c9052ffe4774913f6fe",
          ],
          [
            "fired",
            "checkout,eu",
            "ServiceName="checkout", Region="eu"",
            "30644eebdb04405d26b02a5596869f33cb34c6e8e711b8d8c3160573c153e9b2",
          ],
          [
            "resolved",
            "checkout,~null",
            "ServiceName="checkout", Region=NULL",
            "aa771f6712a31ae09ab8dd5b3b439f7b6b4a7612db054c9052ffe4774913f6fe",
          ],
        ],
        "rows": [
          [
            [
              "checkout",
              null,
              "warning",
              "fired",
            ],
            [
              "checkout",
              "eu",
              "warning",
              "fired",
            ],
          ],
          [
            [
              "checkout",
              "eu",
              "warning",
              null,
            ],
            [
              "checkout",
              null,
              null,
              "resolved",
            ],
          ],
        ],
      }
    `);
  });
});
