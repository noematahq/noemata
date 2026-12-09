import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { unavailableHTTPService } from '@noemata/frames/shared/effects/http_service.ts';
import { unavailableAgentSessionService } from '@noemata/frames/shared/effects/agent_session_service.ts';
import { withQueryKind } from '@noemata/workflows/server/executor/query_kind_engine.ts';
import type {
  EffectEmitMetricGaugeRecord,
  EffectEmitLogRecord,
} from '@noemata/frames/shared/effects/trigger_context.ts';
import { materializeEmitBatch } from '@noemata/frames/shared/effects/emit_records.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { isEmitLogRecord } from '@noemata/frames/shared/effects/trigger_context.ts';
import type {
  FramesIntegrationContext,
  IntegrationDataset,
} from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import type { Table } from '@noemata/table/table.ts';
import { FrameViews } from '@noemata/frames/shared/testing/frame_views.ts';
import { UNSCOPED } from '@noemata/frames/shared/view/model/view_scope.ts';
import { CHANGES_STATE_KEY } from '@noemata/frames/shared/workflows/detection/changes_cursor.ts';
import type { DetectionChanges } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import type { EncodedStepValue } from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';
import { decodeStepValue } from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';
import {
  exportedRunState,
  runWorkflowPipeline,
} from '@noemata/frames/shared/workflows/runtime/run_pipeline.ts';
import { createWorkflowRegistries } from '@noemata/frames/shared/workflows/runtime/workflow_registries.ts';
import { workflowWorkspace } from '@noemata/frames/shared/testing/workflow_workspace.ts';
import { WorkflowNode } from '@noemata/frames/shared/workflows/workflow_node.ts';
import { unroutedInstance } from '@noemata/frames/shared/testing/compile_view.ts';
import { documentFromDefinition } from '@noemata/frames/shared/testing/document_from_definition.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { unavailableCommandRunner } from '@noemata/frames/shared/commands/unavailable_command_runner.ts';
import { createClickHouseFramesDB } from '../frames/clickhouse_frames_db.ts';
import { clickhouseViewDialect } from '../../shared/db/query_compiler/lower_measures.ts';
import { occurrenceRuntime, ScenarioHost } from './detection_scenario.ts';

// The changes variant end to end on chDB: the bucket series, the detector,
// the settled-findings query, and the cursor queries over a real table.

const REF = '@frames/changes/detectors.workflows.json#detector';
const MINUTE = 60_000;
/** The series starts at 12:00; occurrence 1 is the minute ending 12:24. */
const T0 = Date.parse('2026-08-30T12:00:00.000Z');
const registries = createWorkflowRegistries();

let ctx: FramesIntegrationContext;

beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});

afterAll(async () => {
  await ctx?.dispose();
});

async function tracesHost(dataset: IntegrationDataset): Promise<ScenarioHost> {
  const document = documentFromDefinition(
    frameDocumentKind,
    {
      view: {
        tables: {
          traces: { table: { from: dataset.tableName('traces'), timestamp: 'Timestamp' } },
        },
      },
    },
    { path: '@frames/changes/index.frame.json' },
  );
  const compiled = await new FrameViews(async (name) => {
    throw new Error(`unexpected frame lookup: ${name}`);
  }, clickhouseViewDialect).view(document);
  return new ScenarioHost(
    withQueryKind(ctx.engine, 'workflow', null),
    unroutedInstance(compiled.parameterize(UNSCOPED)),
  );
}

/** Spans per one-minute bucket: `checkout` steps from 1 to 5 at bucket `stepAt` (or never), `cart` stays at 1. */
function spans(buckets: number, stepAt: number | null) {
  return Array.from({ length: buckets }, (_, bucket) =>
    ['checkout', 'cart'].flatMap((service) => {
      const count = service === 'checkout' && stepAt !== null && bucket >= stepAt ? 5 : 1;
      return Array.from({ length: count }, (_, at) => ({
        service,
        name: `op-${at}`,
        kind: 'server' as const,
        startMs: T0 + bucket * MINUTE + 1000 * (at + 1),
        durationMs: 5,
        status: 'ok' as const,
      }));
    }),
  ).flat();
}

const DETECTION: DetectionChanges = {
  from: 'traces',
  group_by: 'ServiceName',
  value: 'count()',
  interval: '1m',
  window: '24m',
  kinds: ['step'],
  attributes: { 'subject.type': { literal: 'service' } },
};

async function occurrence(options: {
  host: ScenarioHost;
  detection: DetectionChanges;
  /** The occurrence window's end, as a bucket index past T0. */
  endBucket: number;
  state: { entries: Record<string, EncodedStepValue> } | null;
}) {
  const end = T0 + options.endBucket * MINUTE;
  const emits: EffectEmitLogRecord[][] = [];
  const metrics: EffectEmitMetricGaugeRecord[] = [];
  const controller = new AbortController();
  const execute = async () =>
    runWorkflowPipeline({
      workspace: workflowWorkspace({}),
      runtime: await occurrenceRuntime(
        options.host,
        WorkflowNode.of(
          {
            enabled: true,
            title: 'Changes detector',
            schedule: false,
            execute: { changes: options.detection },
          },
          { ref: REF, contextDocuments: [] },
          TEST_NODE_HOST,
        ),
      ),
      runId: `run-${options.endBucket}`,
      window: {
        from: new Date(end - MINUTE).toISOString(),
        to: new Date(end).toISOString(),
        interval_ms: MINUTE,
      },
      lookbackLimitMs: null,
      state: options.state,
      progress: null,
      services: {
        log: () => {},
        emit: {
          send: (batch) => {
            const records = materializeEmitBatch(batch).records;
            emits.push(records.filter(isEmitLogRecord));
            metrics.push(
              ...records.filter(
                (record): record is EffectEmitMetricGaugeRecord => record.signal === 'metric_gauge',
              ),
            );
          },
          available: true,
        },
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
      },
      signal: controller.signal,
      completed: [],
      onStepCompleted: async () => {},
      onProgress: async () => {
        throw new Error('Changes detection must not checkpoint component progress');
      },
      registries,
      timeoutMs: 15_000,
    });
  let outcome: Awaited<ReturnType<typeof execute>>;
  try {
    outcome = await execute();
  } finally {
    controller.abort();
  }
  if (!('completed' in outcome)) {
    const messages: string[] = [];
    let current: unknown = (outcome as { failed: { error: unknown } }).failed.error;
    while (current instanceof Error) {
      messages.push(current.message);
      current = current.cause;
    }
    throw new Error(`occurrence failed: ${messages.join(' <- ')}`);
  }
  const next = exportedRunState(null, outcome.completed.outputs);
  if (next === null) {
    throw new Error('the occurrence exported no state');
  }
  return {
    records: emits.flat(),
    metrics,
    state: next,
    cursors: decodeStepValue(next.entries[CHANGES_STATE_KEY]!) as Table,
  };
}

describe('changes detection on chDB', () => {
  it.each(['count()', 'avg(Duration)', 'quantileExact(0.95)(Duration)'])(
    'evaluates %s without component data or publications',
    async (value) => {
      const dataset = await ctx.createDataset();
      try {
        await dataset.ingest({
          spans: spans(25, 18).map((span) => ({
            ...span,
            durationMs: span.service === 'checkout' && span.startMs >= T0 + 18 * MINUTE ? 25 : 5,
          })),
        });
        using host = await tracesHost(dataset);
        const detection = { ...DETECTION, value };
        const first = await occurrence({ host, detection, endBucket: 24, state: null });
        expect(first.records).toHaveLength(1);
        expect(first.records[0]).toMatchObject({
          timestamp: T0 + 18 * MINUTE,
          attributes: { 'noemata.changes.type': 'step' },
        });
        expect(first.metrics).toEqual([]);
        expect(Object.keys(first.state.entries)).toEqual([CHANGES_STATE_KEY]);
        const second = await occurrence({ host, detection, endBucket: 25, state: first.state });
        expect(second.records).toEqual([]);
        expect(second.cursors.toRecords()).toEqual(first.cursors.toRecords());
      } finally {
        await dataset.dispose();
      }
    },
  );
  it('a flat series records nothing and stages empty cursors', async () => {
    const dataset = await ctx.createDataset();
    try {
      await dataset.ingest({ spans: spans(24, null) });
      using host = await tracesHost(dataset);
      const first = await occurrence({ host, detection: DETECTION, endBucket: 24, state: null });
      expect(first.records).toEqual([]);
      expect(first.cursors.numRows).toBe(0);
    } finally {
      await dataset.dispose();
    }
  });

  it('a confirmed step records one change at its boundary, then the cursor holds it', async () => {
    const dataset = await ctx.createDataset();
    try {
      // Bucket 18 of 24 starts the new level: six complete buckets follow.
      await dataset.ingest({ spans: spans(25, 18) });
      using host = await tracesHost(dataset);
      const boundary = T0 + 18 * MINUTE;
      const first = await occurrence({ host, detection: DETECTION, endBucket: 24, state: null });
      expect(first.records).toHaveLength(1);
      expect(first.records[0]).toMatchObject({
        eventName: 'noemata.detection.changes',
        severity: 'warn',
        timestamp: boundary,
        attributes: {
          'noemata.detection.name': REF,
          'noemata.detection.kind': 'changes',
          'noemata.detection.instance': expect.stringMatching(/^[a-f0-9]{64}$/),
          'noemata.detection.group.ServiceName': 'checkout',
          'noemata.changes.of': 'count()',
          'noemata.changes.type': 'step',
          'noemata.changes.severity_text': 'warning',
          'noemata.changes.direction': 'up',
          'subject.type': 'service',
        },
      });
      expect(first.records[0]!.attributes['noemata.changes.from']).toBeCloseTo(1, 6);
      expect(first.records[0]!.attributes['noemata.changes.to']).toBeCloseTo(5, 6);
      expect(first.cursors.toRecords()).toEqual([
        { ServiceName: 'checkout', cursor: BigInt(boundary) },
      ]);

      // The next occurrence sees the same step one bucket further from the
      // edge: the cursor keeps it from recording twice.
      const second = await occurrence({
        host,
        detection: DETECTION,
        endBucket: 25,
        state: first.state,
      });
      expect(second.records).toEqual([]);
      expect(second.cursors.toRecords()).toEqual([
        { ServiceName: 'checkout', cursor: BigInt(boundary) },
      ]);
    } finally {
      await dataset.dispose();
    }
  });

  it.each([
    { alerting: false, override: false },
    { alerting: true, override: false },
    { alerting: false, override: true },
    { alerting: true, override: true },
  ])(
    'preserves downward changes and emit overrides ($alerting, $override)',
    async ({ alerting, override }) => {
      const dataset = await ctx.createDataset();
      try {
        await dataset.ingest({ spans: spans(24, 18) });
        using host = await tracesHost(dataset);
        const result = await occurrence({
          host,
          detection: {
            ...DETECTION,
            value: '-count()',
            recommend: {
              title: { literal: 'Review' },
              where: "severity = 'warn'",
              body: { literal: 'Detected warning' },
            },
            ...(override && { emit: { log: { severity: 'debug', time: T0 } } }),
            ...(alerting ? { alert: { levels: { critical: "change_direction = 'up'" } } } : {}),
          },
          endBucket: 24,
          state: null,
        });
        expect(result.records).toHaveLength(1);
        expect(result.records[0]).toMatchObject({
          eventName: 'noemata.detection.changes',
          severity: override ? 'debug' : 'warn',
          timestamp: override ? T0 : T0 + 18 * MINUTE,
          attributes: {
            'noemata.recommendation.body': 'Detected warning',
            'noemata.changes.severity_text': 'warning',
            'noemata.changes.direction': 'down',
            'noemata.changes.from': expect.closeTo(-1, 6),
            'noemata.changes.to': expect.closeTo(-5, 6),
          },
        });
        expect(
          Object.keys(result.records[0]!.attributes).filter((name) =>
            name.startsWith('noemata.alert.'),
          ),
        ).toEqual([]);
      } finally {
        await dataset.dispose();
      }
    },
  );

  it('an ungrouped series is one series: the step records once and the cursor holds it', async () => {
    const dataset = await ctx.createDataset();
    try {
      // Both services together: 2 spans per bucket, then 6 from bucket 18.
      await dataset.ingest({ spans: spans(25, 18) });
      using host = await tracesHost(dataset);
      const { group_by: _grouped, ...ungrouped } = DETECTION;
      const boundary = T0 + 18 * MINUTE;
      const first = await occurrence({ host, detection: ungrouped, endBucket: 24, state: null });
      expect(first.records).toHaveLength(1);
      expect(first.records[0]).toMatchObject({
        timestamp: boundary,
        attributes: {
          'noemata.detection.kind': 'changes',
          'noemata.detection.instance': expect.stringMatching(/^[a-f0-9]{64}$/),
          'noemata.changes.severity_text': 'warning',
          'noemata.changes.direction': 'up',
        },
      });
      expect(first.cursors.toRecords()).toEqual([{ cursor: BigInt(boundary) }]);
      const second = await occurrence({
        host,
        detection: ungrouped,
        endBucket: 25,
        state: first.state,
      });
      expect(second.records).toEqual([]);
      expect(second.cursors.toRecords()).toEqual([{ cursor: BigInt(boundary) }]);
    } finally {
      await dataset.dispose();
    }
  });

  it('levels classify confirmed changes into one-shot fired records with the finding read onto them', async () => {
    const dataset = await ctx.createDataset();
    try {
      await dataset.ingest({ spans: spans(24, 18) });
      using host = await tracesHost(dataset);
      const first = await occurrence({
        host,
        detection: {
          ...DETECTION,
          alert: { levels: { critical: "change_direction = 'up' AND change_magnitude >= 1" } },
        },
        endBucket: 24,
        state: null,
      });
      expect(first.records.map((record) => record.eventName).sort()).toEqual([
        'noemata.detection.changes',
      ]);
      const boundary = new Date(T0 + 18 * MINUTE).toISOString();
      const fired = first.records.find(
        (record) => record.attributes['noemata.alert.transition'] !== undefined,
      )!;
      expect(fired).toMatchObject({
        severity: 'error',
        timestamp: T0 + 18 * MINUTE,
        attributes: {
          'noemata.alert.transition': 'fired',
          'noemata.alert.level': 'critical',
          'noemata.detection.instance': expect.stringMatching(/^[a-f0-9]{64}$/),
          'noemata.detection.group.ServiceName': 'checkout',
          'noemata.changes.boundary': boundary,
          'noemata.changes.severity_text': 'warning',
          'noemata.changes.direction': 'up',
          'noemata.changes.type': 'step',
          'noemata.alert.condition': "change_direction = 'up' AND change_magnitude >= 1",
          'subject.type': 'service',
        },
      });
      const unclassified = await occurrence({
        host,
        detection: DETECTION,
        endBucket: 24,
        state: null,
      });
      expect(fired.attributes['noemata.detection.instance']).toEqual(
        unclassified.records[0]!.attributes['noemata.detection.instance'],
      );
      expect(fired.attributes).not.toHaveProperty('noemata.detection.group.change_boundary');
      expect(fired.attributes['noemata.changes.magnitude']).toBeGreaterThan(1);
      // One-shot: only the cursors are carried, never machine state.
      expect(Object.keys(first.state.entries)).toEqual([CHANGES_STATE_KEY]);
    } finally {
      await dataset.dispose();
    }
  });

  it('an authored emit copies confirmed findings timestamped at their boundary', async () => {
    const dataset = await ctx.createDataset();
    try {
      await dataset.ingest({ spans: spans(24, 18) });
      using host = await tracesHost(dataset);
      const first = await occurrence({
        host,
        detection: { ...DETECTION, emit: { log: {} } },
        endBucket: 24,
        state: null,
      });
      const copies = first.records.filter(
        (record) => record.eventName === 'noemata.detection.changes',
      );
      expect(copies).toHaveLength(1);
      const boundary = T0 + 18 * MINUTE;
      expect(copies[0]).toMatchObject({
        timestamp: boundary,
        attributes: {
          'noemata.detection.group.ServiceName': 'checkout',
          'noemata.changes.boundary': new Date(boundary).toISOString(),
          'noemata.changes.type': 'step',
          'noemata.changes.severity_text': 'warning',
          'noemata.changes.direction': 'up',
          'subject.type': 'service',
        },
      });
      expect(
        Object.keys(copies[0]!.attributes).filter((name) => name.startsWith('noemata.change.')),
      ).toEqual([]);
    } finally {
      await dataset.dispose();
    }
  });
});
