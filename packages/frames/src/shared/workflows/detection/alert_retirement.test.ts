import { float64, utf8 } from '@uwdata/flechette';
import { describe, expect, test } from 'vitest';
import type { DetectionThreshold } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { Table } from '@noemata/table/table.ts';
import { decodeStepValue, encodeStepValue } from '../runtime/step_value_codec.ts';
import { ALERT_KEY_COLUMN, ALERT_RETIREMENT_CONTEXT_KEY } from './alert_state.ts';
import {
  alertRetirementDefinition,
  readAlertRetirement,
  withoutAlertState,
} from './alert_retirement.ts';
import { ALERT_RETIREMENT_CONTEXT_VERSION, type AlertRetirementContext } from './alert_compiler.ts';
import {
  alertTestKeys,
  completedOutputs,
  requireCarriedState,
  runAlertPipeline,
} from './alert_test_pipeline.ts';

const POD_DETECTION: DetectionThreshold = {
  from: 'pods',
  group_by: 'K8sPodName',
  value: 'max(Restarts)',
  observed_route: '@frames/pods/{K8sPodName}',
  alert: { levels: { critical: { above: 10 }, warning: { above: 3 } } },
  attributes: { 'subject.type': { literal: 'pod' } },
  resource_attributes: { 'k8s.node.name': { sql: 'any(K8sNodeName)' } },
  emit: false,
};

/** The lowered evaluation of {@link POD_DETECTION} for one occurrence. */
function podEvaluation(rows: Array<{ pod: string; node: string; value: number }>): Table {
  return Table.fromArrays(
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
}

/** Fires `api-1` at critical and leaves `api-2` quiet, then returns the carried state. */
async function firingState(overrides: Partial<DetectionThreshold> = {}) {
  const { outcome } = await runAlertPipeline({
    execute: { threshold: { ...POD_DETECTION, ...overrides } },
    evaluation: podEvaluation([
      { pod: 'api-1', node: 'node-a', value: 12 },
      { pod: 'api-2', node: 'node-b', value: 1 },
    ]),
  });
  return requireCarriedState(outcome);
}

/** Runs the retirement workflow over `state` with `context`, at 12:05. */
async function retire(
  state: Awaited<ReturnType<typeof firingState>>,
  context: AlertRetirementContext,
) {
  const definition = alertRetirementDefinition({
    context,
    reason: 'version',
    title: 'Threshold detector',
  });
  return runAlertPipeline({
    execute: definition.execute,
    window: {
      from: '2026-08-30T12:04:00.000Z',
      to: '2026-08-30T12:05:00.000Z',
      interval_ms: 60_000,
    },
    state,
  });
}

function readyContext(state: Awaited<ReturnType<typeof firingState>>) {
  const retirement = readAlertRetirement(state.entries);
  if (!('ready' in retirement)) {
    throw new Error('expected a retirement context');
  }
  return retirement.ready.context;
}

describe('alert retirement', () => {
  test('reads the firing count and the context from the carried state', async () => {
    const state = await firingState();
    const retirement = readAlertRetirement(state.entries);
    expect('ready' in retirement && retirement.ready.firing).toBe(1);
    const { [ALERT_RETIREMENT_CONTEXT_KEY]: _context, ...withoutContext } = state.entries;
    expect(readAlertRetirement(withoutContext)).toEqual({ unsupported: { firing: 1 } });
    expect(readAlertRetirement({})).toEqual({ none: {} });
    expect(withoutAlertState(state)).toBeNull();
  });

  test('stores the detection, observed route, aggregate scalars, and record frame without then branches', async () => {
    const state = await firingState({ then: { '@expr/log': { message: 'fired' } } });
    expect(decodeStepValue(state.entries[ALERT_RETIREMENT_CONTEXT_KEY]!)).toEqual({
      version: ALERT_RETIREMENT_CONTEXT_VERSION,
      detection: { threshold: POD_DETECTION },
      observedRoute: {
        routeId: '@frames/pods/{K8sPodName}',
        segments: [{ literal: '@frames' }, { literal: 'pods' }, { column: 'K8sPodName' }],
      },
      aggregateScalars: [],
      workflowFrame: null,
    });
  });

  test('reads a context stored by another version as unsupported', async () => {
    const state = await firingState();
    const withContext = (context: unknown) => ({
      ...state.entries,
      [ALERT_RETIREMENT_CONTEXT_KEY]: encodeStepValue(context),
    });
    const earlier = { machine: { groupBy: ['K8sPodName'] }, records: [], metrics: null };
    const later = { ...readyContext(state), version: ALERT_RETIREMENT_CONTEXT_VERSION + 1 };
    expect(readAlertRetirement(withContext(earlier))).toEqual({ unsupported: { firing: 1 } });
    expect(readAlertRetirement(withContext(later))).toEqual({ unsupported: { firing: 1 } });
  });

  test('retires each firing instance with the records and metrics the detection emits', async () => {
    const state = await firingState();
    const { outcome, emits } = await retire(state, readyContext(state));
    const [output] = completedOutputs(outcome);
    expect(
      (decodeStepValue(output as never) as Table)
        .toRecords()
        .map((row) => [row.K8sPodName, row.level, row.kind]),
    ).toEqual([['api-1', null, 'retired']]);
    expect(
      emits.flat().map((record) => ({
        signal: record.signal,
        ...(record.signal === 'metric_gauge' && { name: record.name, value: record.value }),
        ...('body' in record && { body: record.body, severity: record.severity }),
        timestamp: new Date(record.timestamp).toISOString(),
        attributes: record.attributes,
        resourceAttributes: record.resourceAttributes,
      })),
    ).toMatchInlineSnapshot(`
      [
        {
          "attributes": {
            "noemata.alert.evaluated_levels": [
              "critical",
              null,
            ],
            "noemata.alert.fired_at": "2026-08-30T12:00:00.000Z",
            "noemata.alert.previous_level": "critical",
            "noemata.alert.reason": "version",
            "noemata.alert.state": "quiet",
            "noemata.alert.transition": "retired",
            "noemata.detection.group.K8sPodName": "api-1",
            "noemata.detection.instance": "93534ab4f8fec4840aa5f781ba2e6db5e59d6f9a019acd1f06e2ea13d8228259",
            "noemata.detection.key": "api-1",
            "noemata.detection.kind": "threshold",
            "noemata.detection.label": "K8sPodName="api-1"",
            "noemata.detection.name": "@frames/wf.workflows.json#detector",
            "noemata.frame_id": "@frames/pods/api-1",
            "noemata.route": "@frames/pods/{K8sPodName}",
            "noemata.threshold.values": [
              12,
              null,
            ],
            "subject.type": "pod",
          },
          "body": "@frames/wf.workflows.json#detector: K8sPodName="api-1" retired from critical",
          "resourceAttributes": {
            "k8s.node.name": "node-a",
          },
          "severity": "info",
          "signal": "log",
          "timestamp": "2026-08-30T12:05:00.000Z",
        },
        {
          "attributes": {
            "noemata.alert.fired_at": "2026-08-30T12:00:00.000Z",
            "noemata.alert.level_since": "2026-08-30T12:05:00.000Z",
            "noemata.detection.group.K8sPodName": "api-1",
            "noemata.detection.instance": "93534ab4f8fec4840aa5f781ba2e6db5e59d6f9a019acd1f06e2ea13d8228259",
            "noemata.detection.key": "api-1",
            "noemata.detection.kind": "threshold",
            "noemata.detection.label": "K8sPodName="api-1"",
            "noemata.detection.name": "@frames/wf.workflows.json#detector",
            "noemata.frame_id": "@frames/pods/api-1",
            "noemata.route": "@frames/pods/{K8sPodName}",
            "subject.type": "pod",
          },
          "name": "noemata.alert.level",
          "resourceAttributes": {
            "k8s.node.name": "node-a",
          },
          "signal": "metric_gauge",
          "timestamp": "2026-08-30T12:05:00.000Z",
          "value": 0,
        },
      ]
    `);
  });

  test('stamps the stored frame on the retirement records', async () => {
    const state = await firingState();
    // The test runtime has no view, so the stored frame stands for the frame
    // of the run that fired the alert.
    const frame = { frameId: '@frames/pods/api-1', routeId: '@frames/pods/{K8sPodName}' };
    const { emits } = await retire(state, { ...readyContext(state), workflowFrame: frame });
    expect(emits.flat().map((record) => record.workflowFrame)).toEqual([frame, frame]);
  });
});
