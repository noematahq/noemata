import { mkdtempSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testListing } from '@noemata/workflows/server/scheduler/scheduler_test_context.ts';
import { unavailableHTTPService } from '@noemata/frames/shared/effects/http_service.ts';
import { unavailableAgentSessionService } from '@noemata/frames/shared/effects/agent_session_service.ts';
import { materializeEmitBatch } from '@noemata/frames/shared/effects/emit_records.ts';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import { DiskLayer } from '@noemata/cwd/host/disk_layer';
import { ALL_FILES } from '@noemata/cwd/file_layer';
import { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import { createAreaLayers } from '@noemata/cwd/file_store/area_layers';
import { DEFAULT_FILE_STORE_AREAS } from '@noemata/cwd/file_store/areas';
import { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import type {
  EffectEmitLogRecord,
  EffectLogRecord,
  EffectServices,
} from '@noemata/frames/shared/effects/trigger_context.ts';
import { isEmitLogRecord } from '@noemata/frames/shared/effects/trigger_context.ts';
import type {
  FramesIntegrationContext,
  IntegrationDataset,
  SyntheticLog,
  SyntheticMetricPoint,
} from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import type { Table } from '@noemata/table/table.ts';
import {
  decodeStepValue,
  type EncodedStepValue,
} from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { ResolvedWorkflowSchedule } from '@noemata/frames-schema/workflows/workflow_schedule.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { InProcessWorkflowExecutorPool } from '@noemata/workflows/server/executor/in_process_workflow_executor_pool.ts';
import { FileWorkflowStore } from '@noemata/workflows/server/store/file_workflow_store.ts';
import { WorkflowExecutionCapture } from '@noemata/workflows/server/testing/workflow_execution_capture.ts';
import { scheduledRunId } from '@noemata/workflows/server/scheduler/workflow_run_dispatcher.ts';
import { occurrenceDue, schedulePhase } from '@noemata/workflows/server/scheduler/schedule_math.ts';
import {
  runtimeHostLeases,
  WorkflowScheduler,
  type WorkflowSchedulerSource,
} from '@noemata/workflows/server/scheduler/workflow_scheduler.ts';
import { createWorkflowEventEmitter } from '@noemata/workflows/server/emit/workflow_event_emitter.ts';
import { workflowWorkspace } from '@noemata/frames/shared/testing/workflow_workspace.ts';
import { WorkflowNode } from '@noemata/frames/shared/workflows/workflow_node.ts';
import { fixedWorkflowRuntimeHost } from '@noemata/frames/shared/testing/workflow_instance.ts';
import { WorkflowRuntimeHost } from '@noemata/frames/shared/workflows/runtime/workflow_runtime_host.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { unavailableCommandRunner } from '@noemata/frames/shared/commands/unavailable_command_runner.ts';
import { createClickHouseFramesDB } from '../frames/clickhouse_frames_db.ts';
import { clickhouseViewDialect } from '../../shared/db/query_compiler/lower_measures.ts';

const coreDetectionsView = new URL(
  '../../../../../packages/integrations/core/@core/views/detections.frame.json',
  import.meta.url,
);

const gaugeView = new URL(
  '../../../../../packages/integrations/opentelemetry/frames/views/metrics_gauge.frame.json',
  import.meta.url,
);

/**
 * Copies `@core/views/detections` into the workspace at `root`, with the
 * `@opentelemetry/views/metrics_gauge` view it imports for `alert_readings`.
 */
async function writeCoreDetectionsView(root: string): Promise<void> {
  const dir = join(root, '@frames/@core/views');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'detections.frame.json'), await readFile(coreDetectionsView, 'utf-8'));
  const gaugeDir = join(root, '@frames/@opentelemetry/views');
  await mkdir(gaugeDir, { recursive: true });
  await writeFile(join(gaugeDir, 'metrics_gauge.frame.json'), await readFile(gaugeView, 'utf-8'));
}

// End-to-end verification of the workflow stack over the real (chDB)
// ClickHouse runtime: the resident scheduler dispatches a due occurrence
// through coordination, the executor runs real SQL, checkpoints land as Arrow
// IPC files in a disk capture, and crashed or raced runs converge through the
// capture's create-only arbitration. Everything below the API layer is the
// production wiring — only the clock, the workflow source, and the log sink
// are test-controlled.

/** The lifetime of the test process; nothing aborts it. */
const signal = new AbortController().signal;

const OCCURRENCE = new Date('2026-08-20T12:05:00Z');
const FIVE_MINUTES: ResolvedWorkflowSchedule = { every: '5m' };

/** The tick time one second after `occurrence` falls due for `ref`, including its schedule phase. */
function tickAfterDue(ref: string, occurrence = OCCURRENCE, schedule = FIVE_MINUTES): Date {
  const due = occurrenceDue(occurrence, schedulePhase(schedule, ref));
  return new Date(due.getTime() + 1000);
}

const REF = '@frames/e2e.workflows.json#detector';

/** Spans whose per-service counts the query workflow aggregates. */
const SPANS = [
  { service: 'cart', count: 2 },
  { service: 'checkout', count: 3 },
  { service: 'web', count: 1 },
].flatMap(({ service, count }) =>
  Array.from({ length: count }, (_, i) => ({
    service,
    name: `op-${i}`,
    kind: 'server' as const,
    startMs: Date.parse('2026-08-20T12:02:00Z') + i * 1000,
    durationMs: 25,
    status: 'ok' as const,
  })),
);

let ctx: FramesIntegrationContext;
let dataset: IntegrationDataset;
let root: string;
let wd: HostWorkingDirectory;
const lifetime = new AbortController();
const captured = new Map<
  string,
  NonNullable<Awaited<ReturnType<WorkflowExecutionCapture['getRun']>>>
>();

beforeAll(async () => {
  [ctx, root] = await Promise.all([
    createClickHouseFramesDB({ engine: 'Memory' }),
    mkdtemp(join(tmpdir(), 'wf-e2e-')),
  ]);
  dataset = await ctx.createDataset();
  await dataset.ingest({ spans: SPANS });
  wd = new HostWorkingDirectory({ cwd: root });
});

/** A store over the frames on disk; `refresh` lists the disk again and updates the store. */
function diskStore(): { store: FrameStore; refresh: () => Promise<void> } {
  const directory = new LayeredWorkingDirectory({
    layers: [
      new DiskLayer({ cwd: root, changes: null, ignore: () => false, signal: lifetime.signal }),
    ],
    scope: { patterns: ['@frames/**'], exclude: ['**/.shared/**'] },
    contents: null,
    onRefreshError: (error) => {
      throw error;
    },
    signal: lifetime.signal,
  });
  const store = new FrameStore(directory.select(ALL_FILES), {
    dialect: clickhouseViewDialect,
    credentials: null,
    planner: null,
  });
  return {
    store,
    refresh: async () => {
      await directory.refresh(lifetime.signal);
    },
  };
}

afterAll(async () => {
  lifetime.abort();
  await dataset?.dispose();
  await ctx?.dispose();
  await rm(root, { recursive: true, force: true });
});

function queryWorkflow(table: string): WorkflowDefinition {
  return {
    enabled: true,
    title: 'Per-service span counts',
    schedule: { every: '5m' },
    execute: {
      steps: [
        {
          '@expr/query': {
            from: table,
            select: { as: { ServiceName: 'ServiceName', cnt: 'count(*)' } },
            group_by: 'ServiceName',
            order_by: { by: { ServiceName: 'ASC' } },
          },
        },
        { '@expr/filter': { where: 'cnt > 1' } },
        { '@expr/log': { message: 'detector evaluated', level: 'warn' } },
      ],
    },
  };
}

const LITERAL_WORKFLOW: WorkflowDefinition = {
  enabled: true,
  title: 'Literal detector',
  schedule: { every: '5m' },
  execute: {
    steps: [
      { '@expr/data_table': { '@expr/literal': [{ service: 'checkout', value: 0.12 }] } },
      { '@expr/log': { message: 'literal evaluated', level: 'info' } },
    ],
  },
};

const COORDINATION_DIRECTORY = mkdtempSync(join(tmpdir(), 'workflow-stack-coordination-'));

function makeScheduler(options: {
  ref: string;
  definition: WorkflowDefinition;
  holder: string;
  coordinator?: Coordinator;
  logs?: EffectLogRecord[];
  /** Overrides the inline fake — the store-backed source for the view-borrowing case. */
  source?: WorkflowSchedulerSource;
  /** Overrides the capture services — the production emitter for the detect case. */
  services?: EffectServices;
}) {
  const logs = options.logs ?? [];
  const events: EffectEmitLogRecord[] = [];
  // Without a source of its own, every workflow runs on the host's instance of the empty view.
  const host = fixedWorkflowRuntimeHost(ctx.engine);
  const pool = new InProcessWorkflowExecutorPool({
    workspace: workflowWorkspace({}),
    host,
    services: options.services ?? {
      log: (record) => {
        logs.push(record);
      },
      emit: {
        send: (batch) => {
          const { records } = materializeEmitBatch(batch);
          events.push(...records.filter(isEmitLogRecord));
        },
        available: true,
      },
      http: unavailableHTTPService,
      agentSessions: unavailableAgentSessionService,
      commands: unavailableCommandRunner,
    },
  });
  const capture = new WorkflowExecutionCapture(pool, captured);
  // Claims and leases are per scheduler; current records are files all of them share.
  const coordinator =
    options.coordinator ?? new LocalCoordinator({ directory: COORDINATION_DIRECTORY });
  const store = new FileWorkflowStore({
    layers: createAreaLayers({ coordinator, files: wd, areas: DEFAULT_FILE_STORE_AREAS }),
    signal: lifetime.signal,
  });
  const scheduler = new WorkflowScheduler({
    commitWindowMs: 0,
    source: options.source ?? {
      listWorkflows: async () =>
        testListing([
          {
            ref: options.ref,
            path: '@frames/e2e.workflows.json',
            resolved: WorkflowNode.of(
              options.definition,
              {
                ref: options.ref,
                contextDocuments: [],
              },
              TEST_NODE_HOST,
            ),
          },
        ]),
      validate: async () => [],
      ...runtimeHostLeases(host),
    },
    store,
    pool: capture,
    coordinator,
    logger: SILENT_LOGGER,
    holder: options.holder,
    housekeeping: null,
    drain: null,
  });
  return { scheduler, capture, logs, events };
}

function decodeTable(output: EncodedStepValue): Table {
  if (!('table' in output)) {
    throw new Error(`expected a table checkpoint, got ${JSON.stringify(output)}`);
  }
  return decodeStepValue(output) as Table;
}

/** Records projected to the columns under test, past whatever else a step carries. */
function authoredRecords(table: Table, columns: string[]): Record<string, unknown>[] {
  return table
    .toRecords()
    .map((row) => Object.fromEntries(columns.map((column) => [column, row[column]])));
}

/** One OTLP/JSON KeyValue list as a plain map. */
function kvMap(list: Array<{ key: string; value: Record<string, unknown> }>) {
  return Object.fromEntries(list.map((kv) => [kv.key, kv.value]));
}

/** An OTLP/JSON AnyValue as the string ClickHouse's attribute maps store. */
function anyValueText(value: Record<string, unknown> | undefined): string {
  if (value === undefined) {
    return '';
  }
  if (typeof value.stringValue === 'string') {
    return value.stringValue;
  }
  if (typeof value.doubleValue === 'number') {
    return String(value.doubleValue);
  }
  if (typeof value.boolValue === 'boolean') {
    return String(value.boolValue);
  }
  return '';
}

type OTLPLogsRequest = {
  resourceLogs: Array<{
    resource: { attributes: Array<{ key: string; value: Record<string, unknown> }> };
    scopeLogs: Array<{
      scope: {
        name: string;
        version: string;
        attributes: Array<{ key: string; value: Record<string, unknown> }>;
      };
      logRecords: Array<{
        timeUnixNano: string;
        severityText: string;
        eventName: string;
        body?: Record<string, unknown>;
        attributes: Array<{ key: string; value: Record<string, unknown> }>;
      }>;
    }>;
  }>;
};

/**
 * The captured wire request as synthetic logs, so the emitted records land in
 * `otel_logs` through the suite's production writer — the test's stand-in for
 * the collector hop.
 */
function requestToSyntheticLogs(request: OTLPLogsRequest): SyntheticLog[] {
  return request.resourceLogs.flatMap((resourceEntry) => {
    const resource = Object.fromEntries(
      resourceEntry.resource.attributes.map((kv) => [kv.key, anyValueText(kv.value)]),
    );
    const { 'service.name': service, ...resourceAttributes } = resource;
    return resourceEntry.scopeLogs.flatMap((scopeEntry) =>
      scopeEntry.logRecords.map((record): SyntheticLog => ({
        service: service ?? '',
        severity: record.severityText as SyntheticLog['severity'],
        body: anyValueText(record.body),
        timestampMs: Number(record.timeUnixNano) / 1_000_000,
        attributes: Object.fromEntries(
          record.attributes.map((kv) => [kv.key, anyValueText(kv.value)]),
        ),
        eventName: record.eventName,
        scope: {
          name: scopeEntry.scope.name,
          version: scopeEntry.scope.version,
          attributes: Object.fromEntries(
            scopeEntry.scope.attributes.map((kv) => [kv.key, anyValueText(kv.value)]),
          ),
        },
        resourceAttributes,
      })),
    );
  });
}

type OTLPMetricsRequest = {
  resourceMetrics: Array<{
    resource: { attributes: Array<{ key: string; value: Record<string, unknown> }> };
    scopeMetrics: Array<{
      scope: {
        name: string;
        version: string;
        attributes: Array<{ key: string; value: Record<string, unknown> }>;
      };
      metrics: Array<{
        name: string;
        unit?: string;
        sum: {
          aggregationTemporality: number;
          isMonotonic: boolean;
          dataPoints: Array<{
            attributes: Array<{ key: string; value: Record<string, unknown> }>;
            startTimeUnixNano: string;
            timeUnixNano: string;
            asDouble: number;
          }>;
        };
      }>;
    }>;
  }>;
};

/**
 * The captured wire request as synthetic sum points, so the emitted data
 * points land in `otel_metrics_sum` through the suite's production writer —
 * the metrics sibling of {@link requestToSyntheticLogs}.
 */
function requestToSyntheticMetrics(request: OTLPMetricsRequest): SyntheticMetricPoint[] {
  return request.resourceMetrics.flatMap((resourceEntry) => {
    const resource = Object.fromEntries(
      resourceEntry.resource.attributes.map((kv) => [kv.key, anyValueText(kv.value)]),
    );
    return resourceEntry.scopeMetrics.flatMap((scopeEntry) =>
      scopeEntry.metrics.flatMap((metric) =>
        metric.sum.dataPoints.map((point): SyntheticMetricPoint => ({
          kind: 'sum',
          service: resource['service.name'] ?? '',
          metric: metric.name,
          unit: metric.unit,
          value: point.asDouble,
          timestampMs: Number(point.timeUnixNano) / 1_000_000,
          startTimeMs: Number(point.startTimeUnixNano) / 1_000_000,
          attributes: Object.fromEntries(
            point.attributes.map((kv) => [kv.key, anyValueText(kv.value)]),
          ),
          scope: {
            name: scopeEntry.scope.name,
            version: scopeEntry.scope.version,
            attributes: Object.fromEntries(
              scopeEntry.scope.attributes.map((kv) => [kv.key, anyValueText(kv.value)]),
            ),
          },
        })),
      ),
    );
  });
}

describe('workflow stack end-to-end (chDB)', () => {
  it('runs a scheduled query workflow: dispatch → real SQL → Arrow checkpoints → capture', async () => {
    const ref = `${REF}-full`;
    const { scheduler, capture, logs } = makeScheduler({
      ref,
      definition: queryWorkflow(dataset.tableName('traces')),
      holder: 'instance-a',
    });
    try {
      await scheduler.tick(tickAfterDue(ref));
      await scheduler.idle();

      const runId = scheduledRunId(ref, OCCURRENCE);
      const run = await capture.getRun(runId);
      expect(run?.status).toEqual({ completed: {} });
      expect(run?.trigger).toEqual({
        schedule: {
          occurrence: OCCURRENCE.toISOString(),
          phaseMs: schedulePhase(FIVE_MINUTES, ref),
        },
      });
      expect(run?.window).toEqual({
        from: '2026-08-20T12:00:00.000Z',
        to: OCCURRENCE.toISOString(),
        interval_ms: 300_000,
      });

      // Step 0: the aggregation over real ClickHouse data, with types intact
      // through the Arrow IPC round-trip. The result is exactly what the query
      // selected — the window it ran under rides on the table's metadata, which
      // survives the checkpoint, and is proof the seeded window reached the SQL.
      expect(run?.steps).toHaveLength(3);
      const step0 = decodeTable(run!.steps[0]);
      expect(Object.keys(step0.toRecords()[0]!).sort()).toEqual(['ServiceName', 'cnt']);
      expect(step0.meta.time?.window).toEqual({
        start: Date.parse('2026-08-20T12:00:00Z'),
        end: OCCURRENCE.valueOf(),
      });
      expect(authoredRecords(step0, ['ServiceName', 'cnt'])).toEqual([
        { ServiceName: 'cart', cnt: 2n },
        { ServiceName: 'checkout', cnt: 3n },
        { ServiceName: 'web', cnt: 1n },
      ]);
      // Step 1: the filter drops the single-span service.
      expect(authoredRecords(decodeTable(run!.steps[1]), ['ServiceName', 'cnt'])).toEqual([
        { ServiceName: 'cart', cnt: 2n },
        { ServiceName: 'checkout', cnt: 3n },
      ]);
      // Step 2: the log effect is a tap — output equals its input, and the
      // sink fired exactly once with the run's identity.
      expect(decodeTable(run!.steps[2]).toRecords()).toEqual(
        decodeTable(run!.steps[1]).toRecords(),
      );
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({ runId, stepIndex: 2, level: 'warn' });

      expect((await wd.find({ patterns: ['**/runs/**'] }, signal)).items).toEqual([]);
    } finally {
      await scheduler.dispose();
    }
  });

  it('records a failing query as a failed run and keeps the schedule advancing', async () => {
    const ref = `${REF}-failing`;
    const { scheduler, capture } = makeScheduler({
      ref,
      definition: queryWorkflow('no_such_db.no_such_table'),
      holder: 'instance-a',
    });
    try {
      await scheduler.tick(tickAfterDue(ref));
      await scheduler.idle();

      const run = await capture.getRun(scheduledRunId(ref, OCCURRENCE));
      expect(run && 'failed' in run.status).toBe(true);
      if (run && 'failed' in run.status) {
        expect(run.status.failed.stepIndex).toBe(0);
        expect(run.status.failed.message).not.toBe('');
      }

      // The occurrence advanced despite the failure: the same tick again
      // dispatches nothing new.
      const before = (await capture.listRuns()).runs.length;
      await scheduler.tick(tickAfterDue(ref));
      await scheduler.idle();
      expect((await capture.listRuns()).runs.length).toBe(before);
    } finally {
      await scheduler.dispose();
    }
  });

  it('converges to one run when two instances race without shared coordination', async () => {
    // Two instances with *independent* local coordinators — the
    // deployment shape before `clickhouse_keeper` is configured. Claims and
    // leases dedupe nothing across them, so correctness rests entirely on the
    // designed backstop: deterministic run ids plus the capture's create-only
    // `meta.json` — exactly one instance wins `startRun`, the other's dispatch
    // fails and is logged, and the capture stays consistent.
    const ref = `${REF}-race`;
    const first = makeScheduler({ ref, definition: LITERAL_WORKFLOW, holder: 'instance-a' });
    const second = makeScheduler({ ref, definition: LITERAL_WORKFLOW, holder: 'instance-b' });
    try {
      await Promise.all([
        first.scheduler.tick(tickAfterDue(ref)),
        second.scheduler.tick(tickAfterDue(ref)),
      ]);
      await Promise.all([first.scheduler.idle(), second.scheduler.idle()]);

      const runId = scheduledRunId(ref, OCCURRENCE);
      const run = await first.capture.getRun(runId);
      expect(run?.status).toEqual({ completed: {} });
      expect(run?.steps).toHaveLength(2);
      expect(decodeTable(run!.steps[0]).toRecords()).toEqual([
        { service: 'checkout', value: 0.12 },
      ]);
      // Effects are at-least-once across a lost race — but never zero and
      // never more than one per instance.
      const fired = first.logs.length + second.logs.length;
      expect(fired).toBeGreaterThanOrEqual(1);
      expect(fired).toBeLessThanOrEqual(2);

      // Both instances settle on the advanced occurrence: nothing re-dispatches.
      await Promise.all([
        first.scheduler.tick(new Date(tickAfterDue(ref).getTime() + 1000)),
        second.scheduler.tick(new Date(tickAfterDue(ref).getTime() + 1000)),
      ]);
      await Promise.all([first.scheduler.idle(), second.scheduler.idle()]);
      const { runs } = await first.capture.listRuns();
      expect(runs.filter((r) => r.workflowRef === ref)).toHaveLength(1);
    } finally {
      await first.scheduler.dispose();
      await second.scheduler.dispose();
    }
  });

  it('chains @expr/workflow_state across scheduled occurrences: join, write-back, transitions', async () => {
    // The full alerting scaffold in primitives: query the window, FULL JOIN
    // the flow (operator-form query) against the previous occurrence's state
    // (a workflow_state read with a typed-empty default), write the joined
    // table back, and filter to transitions. Occurrence 1 fires cart and
    // checkout; before occurrence 2, one more web span crosses web over the
    // threshold — and only web transitions, because the seeded state
    // remembers the others were already firing.
    const stateDataset = await ctx.createDataset();
    await stateDataset.ingest({ spans: SPANS });
    const ref = `${REF}-state`;
    const definition: WorkflowDefinition = {
      enabled: true,
      title: 'Stateful detector',
      schedule: { every: '5m' },
      execute: {
        steps: [
          {
            '@expr/query': {
              from: stateDataset.tableName('traces'),
              select: { as: { ServiceName: 'ServiceName', cnt: 'count(*)' } },
              group_by: 'ServiceName',
              order_by: { by: { ServiceName: 'ASC' } },
            },
          },
          {
            '@expr/query': {
              as: 'c',
              full_join: {
                from: {
                  '@expr/workflow_state': {
                    key: 'state',
                    defaults: {
                      '@expr/empty_table': { ServiceName: 'string', firing: 'number' },
                    },
                  },
                },
                as: 'p',
                on: 'c.ServiceName = p.ServiceName',
              },
              select: {
                as: {
                  ServiceName: 'coalesce(c.ServiceName, p.ServiceName)',
                  firing: 'if(coalesce(c.cnt, 0) > 1, 1, 0)',
                  was_firing: 'coalesce(p.firing, 0)',
                },
              },
              order_by: { by: { ServiceName: 'ASC' } },
            },
          },
          { '@expr/set_workflow_state': 'state' },
          { '@expr/filter': { where: 'firing != was_firing' } },
          {
            '@expr/emit': {
              log: {
                event_name: 'e2e.alert.transition',
                severity: 'warn',
                attributes: {
                  'alert.subject.service.name': { sql: 'ServiceName' },
                  'alert.firing': { sql: 'firing' },
                },
              },
            },
          },
        ],
      },
    };
    const first = makeScheduler({ ref, definition, holder: 'instance-a' });
    try {
      await first.scheduler.tick(tickAfterDue(ref));
      await first.scheduler.idle();
    } finally {
      await first.scheduler.dispose();
    }
    const firstRunId = scheduledRunId(ref, OCCURRENCE);
    const firstRun = await first.capture.getRun(firstRunId);
    expect(firstRun?.status).toEqual({ completed: {} });
    // Transitions of occurrence 1: cart (2 spans) and checkout (3) cross the
    // threshold; web (1) does not.
    expect(authoredRecords(decodeTable(firstRun!.steps[3]), ['ServiceName', 'firing'])).toEqual([
      { ServiceName: 'cart', firing: 1 },
      { ServiceName: 'checkout', firing: 1 },
    ]);
    // The transitions went onto the event sink, one record per row, with the
    // authored subject attributes and the run's identity.
    expect(first.events.map((event) => ({ name: event.eventName, ...event.attributes }))).toEqual([
      { name: 'e2e.alert.transition', 'alert.subject.service.name': 'cart', 'alert.firing': 1 },
      {
        name: 'e2e.alert.transition',
        'alert.subject.service.name': 'checkout',
        'alert.firing': 1,
      },
    ]);
    expect(first.events[0]).toMatchObject({ runId: firstRunId, workflowRef: ref });
    const firstState = await first.capture.readRunState(firstRunId);
    expect(
      authoredRecords(decodeTable(firstState!.entries.state), [
        'ServiceName',
        'firing',
        'was_firing',
      ]),
    ).toEqual([
      { ServiceName: 'cart', firing: 1, was_firing: 0 },
      { ServiceName: 'checkout', firing: 1, was_firing: 0 },
      { ServiceName: 'web', firing: 0, was_firing: 0 },
    ]);

    // Web crosses the threshold before occurrence 2, which a different
    // instance dispatches. Only web transitions: cart and checkout are still
    // firing, and the seeded state is what suppresses their re-firing.
    await stateDataset.ingest({
      spans: [
        {
          service: 'web',
          name: 'op-extra',
          kind: 'server' as const,
          startMs: Date.parse('2026-08-20T12:07:00Z'),
          durationMs: 25,
          status: 'ok' as const,
        },
      ],
    });
    const second = makeScheduler({ ref, definition, holder: 'instance-b' });
    try {
      await second.scheduler.tick(tickAfterDue(ref, new Date('2026-08-20T12:10:00Z')));
      await second.scheduler.idle();
    } finally {
      await second.scheduler.dispose();
    }
    const runId = scheduledRunId(ref, new Date('2026-08-20T12:10:00Z'));
    const run = await second.capture.getRun(runId);
    expect(run?.status).toEqual({ completed: {} });
    // The pinned seed is the prior run's export — the frozen snapshot every
    // read in this run saw.
    expect(decodeTable(run!.state!.entries.state).toRecords()).toEqual(
      decodeTable(firstState!.entries.state).toRecords(),
    );
    expect(
      authoredRecords(decodeTable(run!.steps[3]), ['ServiceName', 'firing', 'was_firing']),
    ).toEqual([{ ServiceName: 'web', firing: 1, was_firing: 0 }]);
    // Only the newly-breaching instance produced an event.
    expect(second.events.map((event) => event.attributes['alert.subject.service.name'])).toEqual([
      'web',
    ]);
    expect((await wd.find({ patterns: ['**/runs/**'] }, signal)).items).toEqual([]);
    await stateDataset.dispose();
  });

  it('borrows the frame view: semantic vocabulary in SQL, and the window bounds the data', async () => {
    // Files on disk, resolved through a real FrameStore — the production
    // dispatch path: the workflows file borrows the co-located frame's view,
    // resolved at dispatch, and the view's `timestamp` is
    // what finally makes the occurrence window bound the query (a raw-table
    // workflow has no time column to scope by).
    const viewDataset = await ctx.createDataset();
    await viewDataset.ingest({ spans: SPANS });
    const dir = join(root, '@frames/e2e');
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'index.frame.json'),
      JSON.stringify({
        view: {
          tables: {
            traces: {
              table: {
                from: viewDataset.tableName('traces'),
                timestamp: 'Timestamp',
                with: { SvcUpper: 'upper(ServiceName)' },
              },
            },
          },
        },
      }),
    );
    await writeFile(
      join(dir, 'detectors.workflows.json'),
      JSON.stringify({
        workflows: {
          state_rule: {
            title: 'Stateful over the view',
            enabled: true,
            schedule: { every: '5m' },
            execute: {
              steps: [
                {
                  '@expr/query': {
                    from: 'traces',
                    select: { as: { Svc: 'SvcUpper', cnt: 'count(*)' } },
                    group_by: 'SvcUpper',
                    order_by: { by: { Svc: 'ASC' } },
                  },
                },
                {
                  '@expr/query': {
                    as: 'c',
                    full_join: {
                      from: {
                        '@expr/workflow_state': {
                          key: 'state',
                          defaults: { '@expr/empty_table': { Svc: 'string', firing: 'number' } },
                        },
                      },
                      as: 'p',
                      on: 'c.Svc = p.Svc',
                    },
                    select: {
                      as: {
                        Svc: 'coalesce(c.Svc, p.Svc)',
                        firing: 'if(coalesce(c.cnt, 0) > 1, 1, 0)',
                        was_firing: 'coalesce(p.firing, 0)',
                      },
                    },
                    order_by: { by: { Svc: 'ASC' } },
                    // The unmatched side reads as NULL for `coalesce`, as in the shipped packs.
                    settings: { clickhouse: { join_use_nulls: 1 } },
                  },
                },
                { '@expr/set_workflow_state': 'state' },
                { '@expr/filter': { where: 'firing != was_firing' } },
                {
                  '@expr/emit': {
                    log: {
                      event_name: 'e2e.view.transition',
                      attributes: {
                        'alert.subject.service.name': { sql: 'Svc' },
                        'alert.firing': { sql: 'firing' },
                      },
                    },
                  },
                },
              ],
            },
          },
        },
      }),
    );
    const ref = '@frames/e2e/detectors.workflows.json#state_rule';
    const storeSource = (): WorkflowSchedulerSource => {
      const { store, refresh } = diskStore();
      return {
        listWorkflows: async () => {
          await refresh();
          const { entries } = await store.listWorkflows();
          return testListing(entries);
        },
        validate: async (path) => {
          const { diagnostics } = await store.validateAll({ only: new Set([path]) });
          return diagnostics.errors.map(({ message }) => message);
        },
        ...runtimeHostLeases(new WorkflowRuntimeHost(ctx.engine, store)),
      };
    };

    const first = makeScheduler({
      ref,
      definition: LITERAL_WORKFLOW,
      holder: 'instance-a',
      source: storeSource(),
    });
    try {
      await first.scheduler.tick(tickAfterDue(ref));
      await first.scheduler.idle();
    } finally {
      await first.scheduler.dispose();
    }
    const firstRunId = scheduledRunId(ref, OCCURRENCE);
    const firstRun = await first.capture.getRun(firstRunId);
    expect(firstRun?.status).toEqual({ completed: {} });
    // The view scalar reached the SQL: upper-cased services, window-included.
    expect(authoredRecords(decodeTable(firstRun!.steps[0]), ['Svc', 'cnt'])).toEqual([
      { Svc: 'CART', cnt: 2n },
      { Svc: 'CHECKOUT', cnt: 3n },
      { Svc: 'WEB', cnt: 1n },
    ]);
    expect(authoredRecords(decodeTable(firstRun!.steps[3]), ['Svc', 'firing'])).toEqual([
      { Svc: 'CART', firing: 1 },
      { Svc: 'CHECKOUT', firing: 1 },
    ]);
    expect(first.events.map((event) => event.attributes['alert.subject.service.name'])).toEqual([
      'CART',
      'CHECKOUT',
    ]);

    // Occurrence 2's window (12:05–12:10) holds no spans, and the view's
    // timestamp makes that window real: the current side is empty, the seeded
    // state is the instance universe, and the firing services resolve.
    const second = makeScheduler({
      ref,
      definition: LITERAL_WORKFLOW,
      holder: 'instance-b',
      source: storeSource(),
    });
    try {
      await second.scheduler.tick(tickAfterDue(ref, new Date('2026-08-20T12:10:00Z')));
      await second.scheduler.idle();
    } finally {
      await second.scheduler.dispose();
    }
    const runId = scheduledRunId(ref, new Date('2026-08-20T12:10:00Z'));
    const run = await second.capture.getRun(runId);
    expect(run?.status).toEqual({ completed: {} });
    expect(authoredRecords(decodeTable(run!.steps[0]), ['Svc', 'cnt'])).toEqual([]);
    expect(authoredRecords(decodeTable(run!.steps[3]), ['Svc', 'firing', 'was_firing'])).toEqual([
      { Svc: 'CART', firing: 0, was_firing: 1 },
      { Svc: 'CHECKOUT', firing: 0, was_firing: 1 },
    ]);
    expect(second.events.map((event) => event.attributes['alert.firing'])).toEqual([0, 0]);
    expect((await wd.find({ patterns: ['**/runs/**'] }, signal)).items).toEqual([]);
    await viewDataset.dispose();
  });

  it('runs an extract detection end to end: detector, OTLP wire, ClickHouse, extractions view', async () => {
    const extractDataset = await ctx.createDataset();
    try {
      await extractDataset.ingest({ spans: SPANS });
      const ref = `${REF}-extract`;
      const definition: WorkflowDefinition = {
        enabled: true,
        title: 'Forward classified spans',
        schedule: { every: '5m' },
        execute: {
          detect: {
            extract: {
              from: {
                from: extractDataset.tableName('traces'),
                select: [
                  { as: { _ts: 'Timestamp' } },
                  { as: { EventName: "'source.span'" } },
                  { as: { Body: "concat(ServiceName, ' ', SpanName)" } },
                  'ServiceName',
                  {
                    as: {
                      SeverityLevel:
                        "CASE WHEN ServiceName = 'checkout' THEN 17 WHEN ServiceName = 'web' THEN 13 ELSE 9 END",
                    },
                  },
                ],
              },
              alert: {
                levels: { critical: 'SeverityLevel >= 17', warning: 'SeverityLevel >= 13' },
              },
              resource_attributes: { 'service.name': { sql: 'ServiceName' } },
              emit: { log: {} },
            },
          },
        },
      };

      // The production emitter, with the collector POST captured at the fetch
      // seam — the one hop this suite cannot host.
      const posts: OTLPLogsRequest[] = [];
      const emitterLifetime = new AbortController();
      const emitter = createWorkflowEventEmitter({
        upstream: 'http://collector.test',
        resourceAttributes: { 'service.name': 'noemata-server', 'service.version': '9.9.9' },
        logger: SILENT_LOGGER,
        signal: emitterLifetime.signal,
        fetchImpl: (async (_url: unknown, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body)) as OTLPLogsRequest;
          if (body.resourceLogs !== undefined) {
            posts.push(body);
          }
          return new Response(null, { status: 200 });
        }) as typeof fetch,
      });
      const { scheduler, capture } = makeScheduler({
        ref,
        definition,
        holder: 'extract-a',
        services: {
          log: () => {},
          emit: { send: emitter.emit, available: true },
          http: unavailableHTTPService,
          agentSessions: unavailableAgentSessionService,
          commands: unavailableCommandRunner,
        },
      });
      try {
        await scheduler.tick(tickAfterDue(ref));
        await scheduler.idle();
      } finally {
        await scheduler.dispose();
      }
      await emitter.flush();
      emitterLifetime.abort();

      // One checkpointed step, stateless.
      const run = await capture.getRun(scheduledRunId(ref, OCCURRENCE));
      expect(run?.status).toEqual({ completed: {} });
      expect(run?.steps).toHaveLength(1);
      expect(run?.state).toBeNull();

      // One POST, one resource per distinct subject (the detector writes
      // `service.name`, so cart, checkout, and web each get their own
      // resource entry); one detector scope per resource carrying the stable
      // detector identity; six copied rows across all three resources.
      expect(posts).toHaveLength(1);
      const resourceLogs = posts[0]!.resourceLogs;
      expect(resourceLogs).toHaveLength(3);
      const scopes = resourceLogs.flatMap((entry) => entry.scopeLogs);
      const scopeEntry = scopes[0]!;
      expect(scopes.every((scope) => scope.scope.name === 'noemata.workflows')).toBe(true);
      expect(scopes.every((scope) => scope.scope.version === '9.9.9')).toBe(true);
      const scopeAttributes = kvMap(scopeEntry.scope.attributes);
      expect(scopeAttributes['noemata.workflow.ref']).toEqual({ stringValue: ref });
      expect(anyValueText(scopeAttributes['noemata.workflow.hash'])).toMatch(/^[0-9a-f]{64}$/);
      const allRecords = scopes.flatMap((scope) => scope.logRecords);
      expect(allRecords).toHaveLength(6);
      // The severity derives from the stamped level in memory: checkout's
      // critical rows at ERROR, web's warning row at WARN, cart's
      // unclassified rows at INFO.
      const severities = allRecords.reduce<Record<string, number>>(
        (counts, record) => ({
          ...counts,
          [record.severityText]: (counts[record.severityText] ?? 0) + 1,
        }),
        {},
      );
      expect(severities).toEqual({ ERROR: 3, WARN: 1, INFO: 2 });

      // The wire request lands in this dataset's `otel_logs` through the
      // production writer, and the untouched pack views read it back: the
      // logs view re-pointed at the dataset table, the extractions view
      // byte-identical to what the pack ships.
      await extractDataset.ingest({ spans: [], logs: requestToSyntheticLogs(posts[0]!) });
      const packViews = fileURLToPath(
        new URL(
          '../../../../../packages/integrations/opentelemetry/frames/views/',
          import.meta.url,
        ),
      );
      const viewsDir = join(root, '@frames/@opentelemetry/views');
      await mkdir(viewsDir, { recursive: true });
      const logsView = JSON.parse(await readFile(join(packViews, 'logs.frame.json'), 'utf-8')) as {
        view: { tables: { logs: { table: { from: string } } } };
      };
      logsView.view.tables.logs.table.from = extractDataset.tableName('logs');
      await writeFile(join(viewsDir, 'logs.frame.json'), JSON.stringify(logsView));
      await writeFile(
        join(viewsDir, 'extractions.frame.json'),
        await readFile(join(packViews, 'extractions.frame.json'), 'utf-8'),
      );
      const checkDir = join(root, '@frames/extract-check');
      await mkdir(checkDir, { recursive: true });
      await writeFile(
        join(checkDir, 'index.frame.json'),
        JSON.stringify({
          view: {
            imports: { '@opentelemetry/views/extractions': { tables: ['extractions'] } },
            tables: {},
          },
        }),
      );
      await writeFile(
        join(checkDir, 'read.workflows.json'),
        JSON.stringify({
          workflows: {
            read_extractions: {
              title: 'Read extractions',
              enabled: true,
              schedule: { every: '5m' },
              execute: {
                steps: [
                  {
                    '@expr/query': {
                      from: 'extractions',
                      select: [
                        { as: { Body: 'Body' } },
                        { as: { ExtractionName: 'ExtractionName' } },
                        { as: { Level: 'Level' } },
                        { as: { Source: 'SourceEventName' } },
                        { as: { Service: 'SubjectService' } },
                        { as: { EventId: 'EventId' } },
                      ],
                      order_by: { by: { Body: 'ASC' } },
                    },
                  },
                ],
              },
            },
          },
        }),
      );
      const { store, refresh } = diskStore();
      const checkRef = '@frames/extract-check/read.workflows.json#read_extractions';
      const check = makeScheduler({
        ref: checkRef,
        definition: LITERAL_WORKFLOW,
        holder: 'extract-b',
        source: {
          listWorkflows: async () => {
            await refresh();
            const { entries } = await store.listWorkflows();
            return testListing(entries.filter((entry) => entry.ref === checkRef));
          },
          validate: async () => [],
          ...runtimeHostLeases(new WorkflowRuntimeHost(ctx.engine, store)),
        },
      });
      try {
        await check.scheduler.tick(tickAfterDue(checkRef));
        await check.scheduler.idle();
      } finally {
        await check.scheduler.dispose();
      }
      const checkRun = await check.capture.getRun(scheduledRunId(checkRef, OCCURRENCE));
      expect(checkRun?.status).toEqual({ completed: {} });
      const rows = decodeTable(checkRun!.steps[0]).toRecords();
      expect(new Set(rows.map((row) => row.EventId)).size).toBe(6);
      expect(
        rows.map(({ Body, ExtractionName, Level, Source, Service }) => ({
          Body,
          ExtractionName,
          Level,
          Source,
          Service,
        })),
      ).toEqual([
        {
          Body: 'cart op-0',
          ExtractionName: ref,
          Level: 'INFO',
          Source: 'source.span',
          Service: 'cart',
        },
        {
          Body: 'cart op-1',
          ExtractionName: ref,
          Level: 'INFO',
          Source: 'source.span',
          Service: 'cart',
        },
        {
          Body: 'checkout op-0',
          ExtractionName: ref,
          Level: 'ERROR',
          Source: 'source.span',
          Service: 'checkout',
        },
        {
          Body: 'checkout op-1',
          ExtractionName: ref,
          Level: 'ERROR',
          Source: 'source.span',
          Service: 'checkout',
        },
        {
          Body: 'checkout op-2',
          ExtractionName: ref,
          Level: 'ERROR',
          Source: 'source.span',
          Service: 'checkout',
        },
        {
          Body: 'web op-0',
          ExtractionName: ref,
          Level: 'WARN',
          Source: 'source.span',
          Service: 'web',
        },
      ]);
    } finally {
      await extractDataset.dispose();
    }
  });

  it('runs a metric recording detector end to end: detector, OTLP metrics wire, ClickHouse', async () => {
    const recordingDataset = await ctx.createDataset();
    try {
      await recordingDataset.ingest({ spans: SPANS });
      const ref = `${REF}-recording`;
      // A recording detector: an emit and no alert — the detection's output rows
      // become delta-sum data points, the group column their series identity.
      const definition: WorkflowDefinition = {
        enabled: true,
        title: 'Record per-service span counts',
        schedule: { every: '5m' },
        execute: {
          detect: {
            threshold: {
              from: recordingDataset.tableName('traces'),
              group_by: 'ServiceName',
              value: 'count(*)',
              resource_attributes: { 'service.name': { sql: 'ServiceName' } },
              emit: { metric_sum: { name: 'e2e.span.count', unit: '1', value: 'value' } },
            },
          },
        },
      };

      const posts: Array<{ path: string; body: OTLPMetricsRequest }> = [];
      const emitterLifetime = new AbortController();
      const emitter = createWorkflowEventEmitter({
        upstream: 'http://collector.test',
        resourceAttributes: { 'service.name': 'noemata-server', 'service.version': '9.9.9' },
        logger: SILENT_LOGGER,
        signal: emitterLifetime.signal,
        fetchImpl: (async (url: unknown, init?: RequestInit) => {
          posts.push({
            path: new URL(String(url)).pathname,
            body: JSON.parse(String(init?.body)) as OTLPMetricsRequest,
          });
          return new Response(null, { status: 200 });
        }) as typeof fetch,
      });
      const { scheduler, capture } = makeScheduler({
        ref,
        definition,
        holder: 'recording-a',
        services: {
          log: () => {},
          emit: { send: emitter.emit, available: true },
          http: unavailableHTTPService,
          agentSessions: unavailableAgentSessionService,
          commands: unavailableCommandRunner,
        },
      });
      try {
        await scheduler.tick(tickAfterDue(ref));
        await scheduler.idle();
      } finally {
        await scheduler.dispose();
      }
      await emitter.flush();
      emitterLifetime.abort();

      const run = await capture.getRun(scheduledRunId(ref, OCCURRENCE));
      expect(run?.status).toEqual({ completed: {} });

      // One POST, to the metrics endpoint: a delta monotonic sum under the
      // detector's scope. The detector writes `service.name` from its group
      // column. Each subject therefore has its own OTel resource, and the
      // metric aggregates points across the three resource entries.
      expect(posts.map((post) => post.path)).toEqual(['/v1/metrics']);
      const request = posts[0]!.body;
      expect(request.resourceMetrics).toHaveLength(3);
      const scopes = request.resourceMetrics.flatMap((entry) => entry.scopeMetrics);
      const scoped = scopes[0]!;
      expect(scopes.every((scope) => scope.scope.name === 'noemata.workflows')).toBe(true);
      const scopeAttributes = kvMap(scoped.scope.attributes);
      expect(scopeAttributes['noemata.workflow.ref']).toEqual({ stringValue: ref });
      expect(anyValueText(scopeAttributes['noemata.workflow.hash'])).toMatch(/^[0-9a-f]{64}$/);
      const metrics = scopes.flatMap((scope) => scope.metrics);
      expect(metrics.length).toBeGreaterThanOrEqual(1);
      expect(metrics.every((metric) => metric.name === 'e2e.span.count')).toBe(true);
      expect(metrics.every((metric) => metric.unit === '1')).toBe(true);
      expect(metrics.every((metric) => metric.sum.aggregationTemporality === 1)).toBe(true);
      expect(metrics.every((metric) => metric.sum.isMonotonic === true)).toBe(true);
      const points = metrics
        .flatMap((metric) => metric.sum.dataPoints)
        .map((point) => ({
          service: anyValueText(kvMap(point.attributes)['noemata.detection.group.ServiceName']),
          value: point.asDouble,
          start: point.startTimeUnixNano,
          time: point.timeUnixNano,
        }))
        .sort((left, right) => left.service.localeCompare(right.service));
      const nano = (iso: string) => String(Date.parse(iso) * 1_000_000);
      expect(points).toEqual([
        {
          service: 'cart',
          value: 2,
          start: nano('2026-08-20T12:00:00Z'),
          time: nano('2026-08-20T12:05:00Z'),
        },
        {
          service: 'checkout',
          value: 3,
          start: nano('2026-08-20T12:00:00Z'),
          time: nano('2026-08-20T12:05:00Z'),
        },
        {
          service: 'web',
          value: 1,
          start: nano('2026-08-20T12:00:00Z'),
          time: nano('2026-08-20T12:05:00Z'),
        },
      ]);
      // Expected series attributes: the detection kind, name, instance, key, and group.
      expect(Object.keys(kvMap(metrics[0]!.sum.dataPoints[0]!.attributes))).toEqual([
        'noemata.detection.kind',
        'noemata.detection.name',
        'noemata.detection.instance',
        'noemata.detection.key',
        'noemata.detection.label',
        'noemata.detection.group.ServiceName',
      ]);

      // The wire request lands in this dataset's `otel_metrics_sum` through
      // the production writer — scope identity, series attributes, and the
      // bucket bounds all read back from the table.
      await recordingDataset.ingest({ spans: [], metrics: requestToSyntheticMetrics(request) });
      const rows = await ctx.engine.query<{
        MetricName: string;
        WorkflowRef: string;
        Svc: string;
        Value: number;
        StartMs: number;
        TimeMs: number;
      }>(
        `SELECT MetricName, ScopeAttributes['noemata.workflow.ref'] AS WorkflowRef,
                Attributes['noemata.detection.group.ServiceName'] AS Svc, Value,
                toFloat64(toUnixTimestamp(StartTimeUnix)) * 1000 AS StartMs,
                toFloat64(toUnixTimestamp(TimeUnix)) * 1000 AS TimeMs
         FROM ${recordingDataset.tableName('metricsSum')} ORDER BY Svc`,
        { kind: 'workflow', signal: new AbortController().signal },
      );
      expect(rows).toEqual([
        {
          MetricName: 'e2e.span.count',
          WorkflowRef: ref,
          Svc: 'cart',
          Value: 2,
          StartMs: Date.parse('2026-08-20T12:00:00Z'),
          TimeMs: Date.parse('2026-08-20T12:05:00Z'),
        },
        {
          MetricName: 'e2e.span.count',
          WorkflowRef: ref,
          Svc: 'checkout',
          Value: 3,
          StartMs: Date.parse('2026-08-20T12:00:00Z'),
          TimeMs: Date.parse('2026-08-20T12:05:00Z'),
        },
        {
          MetricName: 'e2e.span.count',
          WorkflowRef: ref,
          Svc: 'web',
          Value: 1,
          StartMs: Date.parse('2026-08-20T12:00:00Z'),
          TimeMs: Date.parse('2026-08-20T12:05:00Z'),
        },
      ]);
    } finally {
      await recordingDataset.dispose();
    }
  });

  it('runs a threshold detection across occurrences: fire, carried state, resolve, alerts view', async () => {
    const thresholdDataset = await ctx.createDataset();
    try {
      // Occurrence 1: checkout's three spans all error (rate 1.0, over the
      // 0.5 enter); cart's two are fine.
      await thresholdDataset.ingest({
        spans: [
          ...Array.from({ length: 3 }, (_, i) => ({
            service: 'checkout',
            name: `op-${i}`,
            kind: 'server' as const,
            startMs: Date.parse('2026-08-20T12:02:00Z') + i * 1000,
            durationMs: 25,
            status: 'error' as const,
          })),
          ...Array.from({ length: 2 }, (_, i) => ({
            service: 'cart',
            name: `op-${i}`,
            kind: 'server' as const,
            startMs: Date.parse('2026-08-20T12:02:00Z') + i * 1000,
            durationMs: 25,
            status: 'ok' as const,
          })),
        ],
      });
      const ref = `${REF}-threshold`;
      const definition: WorkflowDefinition = {
        enabled: true,
        title: 'Service error rate',
        schedule: { every: '5m' },
        execute: {
          threshold: {
            from: thresholdDataset.tableName('traces'),
            group_by: 'ServiceName',
            value: "countIf(StatusCode = 'Error') / count(*)",
            require: 'count(*) >= 2',
            alert: {
              levels: {
                warning: {
                  enter: { above: { '@expr/get_context': 'threshold' } },
                  leave: { below: { '@expr/get_context': 'recovery_threshold' } },
                },
              },
              emit: { log: {} },
            },
            resource_attributes: { 'service.name': { sql: 'ServiceName' } },
          },
        },
        template: {
          ref: '@frames/workflows.templates.json#/workflow/error-rate',
          params: { threshold: 0.5, recovery_threshold: 0.2 },
        },
      };

      const posts: OTLPLogsRequest[] = [];
      const emitterLifetime = new AbortController();
      const emitter = createWorkflowEventEmitter({
        upstream: 'http://collector.test',
        resourceAttributes: { 'service.name': 'noemata-server', 'service.version': '9.9.9' },
        logger: SILENT_LOGGER,
        signal: emitterLifetime.signal,
        fetchImpl: (async (_url: unknown, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body)) as OTLPLogsRequest;
          if (body.resourceLogs !== undefined) {
            posts.push(body);
          }
          return new Response(null, { status: 200 });
        }) as typeof fetch,
      });
      const services = {
        log: () => {},
        emit: { send: emitter.emit, available: true },
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
      };

      const first = makeScheduler({ ref, definition, holder: 'threshold-a', services });
      try {
        await first.scheduler.tick(tickAfterDue(ref));
        await first.scheduler.idle();
      } finally {
        await first.scheduler.dispose();
      }
      await emitter.flush();

      const firstRunId = scheduledRunId(ref, OCCURRENCE);
      const firstRun = await first.capture.getRun(firstRunId);
      expect(firstRun?.status).toEqual({ completed: {} });
      expect(firstRun?.steps).toHaveLength(1);
      // The machine state rode the one checkpoint into the run's exported
      // state, as a queryable Arrow table.
      const firstState = await first.capture.readRunState(firstRunId);
      expect(
        authoredRecords(decodeTable(firstState!.entries['noemata.alert']!), [
          'ServiceName',
          'level',
        ]).sort((a, b) => String(a.ServiceName).localeCompare(String(b.ServiceName))),
      ).toEqual([
        { ServiceName: 'cart', level: null },
        { ServiceName: 'checkout', level: 'warning' },
      ]);

      // One fired record on the wire, carrying the machine's verdict, the
      // entered condition, and the inherited subject mapping.
      expect(posts).toHaveLength(1);
      const firedScope = posts[0]!.resourceLogs[0]!.scopeLogs[0]!;
      expect(firedScope.scope.name).toBe('noemata.workflows');
      expect(firedScope.logRecords).toHaveLength(1);
      const fired = firedScope.logRecords[0]!;
      expect(fired.eventName).toBe('noemata.detection.threshold');
      expect(fired.severityText).toBe('WARN');
      const firedAttributes = kvMap(fired.attributes);
      expect(anyValueText(firedAttributes['noemata.alert.transition'])).toBe('fired');
      expect(anyValueText(firedAttributes['noemata.alert.level'])).toBe('warning');
      expect(anyValueText(firedAttributes['noemata.detection.instance'])).toMatch(/^[a-f0-9]{64}$/);
      expect(anyValueText(firedAttributes['noemata.detection.group.ServiceName'])).toBe('checkout');
      expect(firedAttributes['noemata.threshold.value']).toEqual({ doubleValue: 1 });
      expect(firedAttributes['noemata.alert.condition.above']).toEqual({ doubleValue: 0.5 });
      const firedResource = kvMap(posts[0]!.resourceLogs[0]!.resource!.attributes);
      expect(anyValueText(firedResource['service.name'])).toBe('checkout');
      expect(anyValueText(firedAttributes['noemata.alert.fired_at'])).toBe(
        OCCURRENCE.toISOString(),
      );

      // Before occurrence 2, checkout recovers: seventeen clean spans drop
      // its rate to 3/20 = 0.15, under the 0.2 leave.
      await thresholdDataset.ingest({
        spans: Array.from({ length: 17 }, (_, i) => ({
          service: 'checkout',
          name: `recovered-${i}`,
          kind: 'server' as const,
          startMs: Date.parse('2026-08-20T12:07:00Z') + i * 1000,
          durationMs: 25,
          status: 'ok' as const,
        })),
      });
      const second = makeScheduler({ ref, definition, holder: 'threshold-b', services });
      try {
        await second.scheduler.tick(tickAfterDue(ref, new Date('2026-08-20T12:10:00Z')));
        await second.scheduler.idle();
      } finally {
        await second.scheduler.dispose();
      }
      await emitter.flush();
      emitterLifetime.abort();

      const secondRunId = scheduledRunId(ref, new Date('2026-08-20T12:10:00Z'));
      const secondRun = await second.capture.getRun(secondRunId);
      expect(secondRun?.status).toEqual({ completed: {} });
      // The seed is the prior occurrence's export — the stateful chain.
      expect(
        authoredRecords(decodeTable(secondRun!.state!.entries['noemata.alert']!), [
          'ServiceName',
          'level',
        ]).sort((a, b) => String(a.ServiceName).localeCompare(String(b.ServiceName))),
      ).toEqual([
        { ServiceName: 'cart', level: null },
        { ServiceName: 'checkout', level: 'warning' },
      ]);

      expect(posts).toHaveLength(2);
      const resolved = posts[1]!.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!;
      const resolvedAttributes = kvMap(resolved.attributes);
      expect(resolved.severityText).toBe('INFO');
      expect(anyValueText(resolvedAttributes['noemata.alert.transition'])).toBe('resolved');
      expect(anyValueText(resolvedAttributes['noemata.alert.previous_level'])).toBe('warning');
      expect(anyValueText(resolvedAttributes['noemata.alert.fired_at'])).toBe(
        OCCURRENCE.toISOString(),
      );
      expect(resolvedAttributes['noemata.alert.condition.above']).toBeUndefined();

      // Both wire requests land in `otel_logs`, and the shipped `alerts`
      // view reads the lifecycle back.
      await thresholdDataset.ingest({
        spans: [],
        logs: posts.flatMap((post) => requestToSyntheticLogs(post)),
      });
      const packViews = fileURLToPath(
        new URL(
          '../../../../../packages/integrations/opentelemetry/frames/views/',
          import.meta.url,
        ),
      );
      const viewsDir = join(root, '@frames/@opentelemetry/views');
      await mkdir(viewsDir, { recursive: true });
      const logsView = JSON.parse(await readFile(join(packViews, 'logs.frame.json'), 'utf-8')) as {
        view: { tables: { logs: { table: { from: string } } } };
      };
      logsView.view.tables.logs.table.from = thresholdDataset.tableName('logs');
      await writeFile(join(viewsDir, 'logs.frame.json'), JSON.stringify(logsView));
      await writeCoreDetectionsView(root);
      await writeFile(
        join(viewsDir, 'alerts.frame.json'),
        await readFile(join(packViews, 'alerts.frame.json'), 'utf-8'),
      );
      const checkDir = join(root, '@frames/threshold-check');
      await mkdir(checkDir, { recursive: true });
      await writeFile(
        join(checkDir, 'index.frame.json'),
        JSON.stringify({
          view: { imports: { '@opentelemetry/views/alerts': { tables: ['alerts'] } }, tables: {} },
        }),
      );
      await writeFile(
        join(checkDir, 'read.workflows.json'),
        JSON.stringify({
          workflows: {
            read_alerts: {
              title: 'Read alerts',
              enabled: true,
              // Hourly, so the read's evaluation window spans both alert
              // records (timestamped at their occurrence ends, 12:05 and 12:10).
              schedule: { every: '1h' },
              execute: {
                steps: [
                  {
                    '@expr/query': {
                      from: 'alerts',
                      select: [
                        { as: { Kind: 'Kind' } },
                        { as: { Level: 'Level' } },
                        { as: { PreviousLevel: 'PreviousLevel' } },
                        { as: { Value: 'Value' } },
                        { as: { Instance: 'Instance' } },
                        { as: { Service: 'SubjectService' } },
                        { as: { AlertName: 'AlertName' } },
                        { as: { EventId: 'EventId' } },
                      ],
                      order_by: { by: { Kind: 'ASC' } },
                    },
                  },
                ],
              },
            },
          },
        }),
      );
      const { store, refresh } = diskStore();
      const checkRef = '@frames/threshold-check/read.workflows.json#read_alerts';
      const check = makeScheduler({
        ref: checkRef,
        definition: LITERAL_WORKFLOW,
        holder: 'threshold-c',
        source: {
          listWorkflows: async () => {
            await refresh();
            const { entries } = await store.listWorkflows();
            return testListing(entries.filter((entry) => entry.ref === checkRef));
          },
          validate: async () => [],
          ...runtimeHostLeases(new WorkflowRuntimeHost(ctx.engine, store)),
        },
      });
      try {
        await check.scheduler.tick(
          tickAfterDue(checkRef, new Date('2026-08-20T13:00:00Z'), { every: '1h' }),
        );
        await check.scheduler.idle();
      } finally {
        await check.scheduler.dispose();
      }
      const checkRun = await check.capture.getRun(
        scheduledRunId(checkRef, new Date('2026-08-20T13:00:00Z')),
      );
      expect(checkRun?.status).toEqual({ completed: {} });
      const rows = decodeTable(checkRun!.steps[0]).toRecords();
      expect(new Set(rows.map((row) => row.EventId)).size).toBe(2);
      expect(
        rows.map(({ Kind, Level, PreviousLevel, Value, Instance, Service, AlertName }) => ({
          Kind,
          Level,
          PreviousLevel,
          Value,
          Instance,
          Service,
          AlertName,
        })),
      ).toEqual([
        {
          Kind: 'fired',
          Level: 'warning',
          PreviousLevel: '',
          Value: 1,
          Instance: expect.stringMatching(/^[a-f0-9]{64}$/),
          Service: 'checkout',
          AlertName: ref,
        },
        {
          Kind: 'resolved',
          Level: '',
          PreviousLevel: 'warning',
          // The leave fired with the instance still present, so the resolve
          // carries the occurrence's reading.
          Value: 0.15,
          Instance: expect.stringMatching(/^[a-f0-9]{64}$/),
          Service: 'checkout',
          AlertName: ref,
        },
      ]);
    } finally {
      await thresholdDataset.dispose();
    }
  });

  it('runs a disappears detection across occurrences: seed, fire, resolve, changes view', async () => {
    const identityDataset = await ctx.createDataset();
    try {
      // Both services report inside the seed lookback (spans at 12:02).
      await identityDataset.ingest({
        spans: ['checkout', 'checkout', 'checkout', 'cart', 'cart'].map((service, i) => ({
          service,
          name: `op-${i}`,
          kind: 'server' as const,
          startMs: Date.parse('2026-08-20T12:02:00Z') + (i % 3) * 1000,
          durationMs: 25,
          status: 'ok' as const,
        })),
      });
      // The sightings query needs a source time (`_ts`), so the detector borrows
      // a co-located frame view — the production shape for identity detectors.
      const dir = join(root, '@frames/identity-e2e');
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, 'index.frame.json'),
        JSON.stringify({
          view: {
            tables: {
              traces: {
                table: { from: identityDataset.tableName('traces'), timestamp: 'Timestamp' },
              },
            },
          },
        }),
      );
      const ref = '@frames/identity-e2e/detectors.workflows.json#service_vanished';
      await writeFile(
        join(dir, 'detectors.workflows.json'),
        JSON.stringify({
          workflows: {
            service_vanished: {
              title: 'Service stopped reporting',
              enabled: true,
              schedule: { every: '5m' },
              execute: {
                disappears: {
                  from: 'traces',
                  group_by: 'ServiceName',
                  forget: '30m',
                  alert: { levels: { warning: 'misses >= 1' }, emit: { log: {} } },
                  resource_attributes: { 'service.name': { sql: 'ServiceName' } },
                },
              },
            },
          },
        }),
      );
      const { store, refresh } = diskStore();
      const source = (): WorkflowSchedulerSource => ({
        listWorkflows: async () => {
          await refresh();
          const { entries } = await store.listWorkflows();
          return testListing(entries.filter((entry) => entry.ref === ref));
        },
        validate: async () => [],
        ...runtimeHostLeases(new WorkflowRuntimeHost(ctx.engine, store)),
      });

      const posts: OTLPLogsRequest[] = [];
      const emitterLifetime = new AbortController();
      const emitter = createWorkflowEventEmitter({
        upstream: 'http://collector.test',
        resourceAttributes: { 'service.name': 'noemata-server', 'service.version': '9.9.9' },
        logger: SILENT_LOGGER,
        signal: emitterLifetime.signal,
        fetchImpl: (async (_url: unknown, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body)) as OTLPLogsRequest;
          if (body.resourceLogs !== undefined) {
            posts.push(body);
          }
          return new Response(null, { status: 200 });
        }) as typeof fetch,
      });
      const services = {
        log: () => {},
        emit: { send: emitter.emit, available: true },
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
      };
      const occurrenceRecords = async () => {
        await emitter.flush();
        const drained = posts.splice(0);
        return drained.flatMap((post) => requestToSyntheticLogs(post));
      };

      // Occurrence 1 (12:05): first run — the seen set seeds over the 30m
      // lookback and registers both services silently.
      const first = makeScheduler({
        ref,
        definition: LITERAL_WORKFLOW,
        holder: 'identity-a',
        services,
        source: source(),
      });
      const firstRunId = scheduledRunId(ref, OCCURRENCE);
      try {
        // The seed yields between batches; each tick admits the next slice of the occurrence.
        for (let slice = 0; slice < 10; slice++) {
          await first.scheduler.tick(tickAfterDue(ref));
          await first.scheduler.idle();
          const run = await first.capture.getRun(firstRunId);
          if (run !== undefined && run !== null && !('yielded' in run.status)) {
            break;
          }
        }
      } finally {
        await first.scheduler.dispose();
      }
      expect(await occurrenceRecords()).toEqual([]);
      const firstRun = await first.capture.getRun(firstRunId);
      expect(firstRun?.status).toEqual({ completed: {} });
      const firstState = await first.capture.readRunState(firstRunId);
      expect(
        authoredRecords(decodeTable(firstState!.entries['noemata.seen']!), [
          'ServiceName',
          'misses',
          'recorded',
        ]).sort((a, b) => String(a.ServiceName).localeCompare(String(b.ServiceName))),
      ).toEqual([
        { ServiceName: 'cart', misses: 0, recorded: true },
        { ServiceName: 'checkout', misses: 0, recorded: true },
      ]);

      // Cart keeps reporting; checkout goes dark. Occurrence 2 (12:10)
      // fires the alert and records the concluded disappearance.
      await identityDataset.ingest({
        spans: [
          {
            service: 'cart',
            name: 'alive',
            kind: 'server' as const,
            startMs: Date.parse('2026-08-20T12:07:00Z'),
            durationMs: 25,
            status: 'ok' as const,
          },
        ],
      });
      const second = makeScheduler({
        ref,
        definition: LITERAL_WORKFLOW,
        holder: 'identity-b',
        services,
        source: source(),
      });
      try {
        await second.scheduler.tick(tickAfterDue(ref, new Date('2026-08-20T12:10:00Z')));
        await second.scheduler.idle();
      } finally {
        await second.scheduler.dispose();
      }
      const secondRecords = await occurrenceRecords();
      expect(secondRecords.map((record) => record.eventName).sort()).toEqual([
        'noemata.detection.disappears',
      ]);
      const fired = secondRecords.find(
        (record) => record.attributes?.['noemata.alert.transition'] !== undefined,
      )!;
      expect(fired.severity).toBe('WARN');
      expect(fired.attributes).toMatchObject({
        'noemata.alert.transition': 'fired',
        'noemata.alert.level': 'warning',
        'noemata.detection.instance': expect.stringMatching(/^[a-f0-9]{64}$/),
        'noemata.detection.group.ServiceName': 'checkout',
        'noemata.alert.condition': 'misses >= 1',
      });
      expect(fired.service).toBe('checkout');
      const change = secondRecords.find(
        (record) => record.attributes?.['noemata.detection.kind'] !== undefined,
      )!;
      expect(change.severity).toBe('WARN');
      // Timestamped at the occurrence that concluded absence, with the last
      // sighting carried in change.last_seen.
      expect(change.timestampMs).toBe(Date.parse('2026-08-20T12:10:00Z'));
      expect(change.attributes).toMatchObject({
        'noemata.detection.kind': 'disappears',
        'noemata.detection.instance': expect.stringMatching(/^[a-f0-9]{64}$/),
        'noemata.detection.group.ServiceName': 'checkout',
        'noemata.disappears.of': 'ServiceName',
        'noemata.disappears.last_seen': '2026-08-20T12:02:02.000Z',
      });
      expect(change.service).toBe('checkout');
      const seenLogs = [fired];

      // Checkout returns (and cart stays alive): occurrence 3 (12:15)
      // resolves the alert; no new change record.
      await identityDataset.ingest({
        spans: ['checkout', 'cart'].map((service) => ({
          service,
          name: 'back',
          kind: 'server' as const,
          startMs: Date.parse('2026-08-20T12:12:00Z'),
          durationMs: 25,
          status: 'ok' as const,
        })),
      });
      const third = makeScheduler({
        ref,
        definition: LITERAL_WORKFLOW,
        holder: 'identity-c',
        services,
        source: source(),
      });
      try {
        await third.scheduler.tick(tickAfterDue(ref, new Date('2026-08-20T12:15:00Z')));
        await third.scheduler.idle();
      } finally {
        await third.scheduler.dispose();
      }
      const thirdRecords = await occurrenceRecords();
      emitterLifetime.abort();
      expect(thirdRecords.map((record) => record.eventName)).toEqual([
        'noemata.detection.disappears',
      ]);
      expect(thirdRecords[0]!.attributes).toMatchObject({
        'noemata.alert.transition': 'resolved',
        'noemata.detection.instance': expect.stringMatching(/^[a-f0-9]{64}$/),
      });

      // The records land in `otel_logs`, and the shipped `changes` view
      // reads the concluded disappearance back.
      await identityDataset.ingest({ spans: [], logs: [...seenLogs, ...thirdRecords] });
      const packViews = fileURLToPath(
        new URL(
          '../../../../../packages/integrations/opentelemetry/frames/views/',
          import.meta.url,
        ),
      );
      const viewsDir = join(root, '@frames/@opentelemetry/views');
      await mkdir(viewsDir, { recursive: true });
      const logsView = JSON.parse(await readFile(join(packViews, 'logs.frame.json'), 'utf-8')) as {
        view: { tables: { logs: { table: { from: string } } } };
      };
      logsView.view.tables.logs.table.from = identityDataset.tableName('logs');
      await writeFile(join(viewsDir, 'logs.frame.json'), JSON.stringify(logsView));
      await writeCoreDetectionsView(root);
      await writeFile(
        join(viewsDir, 'changes.frame.json'),
        await readFile(join(packViews, 'changes.frame.json'), 'utf-8'),
      );
      const checkDir = join(root, '@frames/identity-check');
      await mkdir(checkDir, { recursive: true });
      await writeFile(
        join(checkDir, 'index.frame.json'),
        JSON.stringify({
          view: {
            imports: { '@opentelemetry/views/changes': { tables: ['changes'] } },
            tables: {},
          },
        }),
      );
      await writeFile(
        join(checkDir, 'read.workflows.json'),
        JSON.stringify({
          workflows: {
            read_changes: {
              title: 'Read changes',
              enabled: true,
              // Hourly, so the read's window spans the change record at 12:10.
              schedule: { every: '1h' },
              execute: {
                steps: [
                  {
                    '@expr/query': {
                      from: 'changes',
                      select: [
                        { as: { Kind: 'Kind' } },
                        { as: { ChangeName: 'ChangeName' } },
                        { as: { Instance: 'Instance' } },
                        { as: { Of: 'Of' } },
                        { as: { LastSeenMs: 'toUnixTimestamp64Milli(LastSeen)' } },
                        { as: { Service: 'SubjectService' } },
                        { as: { EventId: 'EventId' } },
                      ],
                    },
                  },
                ],
              },
            },
          },
        }),
      );
      const checkRef = '@frames/identity-check/read.workflows.json#read_changes';
      const { store: checkStore, refresh: refreshCheck } = diskStore();
      const check = makeScheduler({
        ref: checkRef,
        definition: LITERAL_WORKFLOW,
        holder: 'identity-d',
        source: {
          listWorkflows: async () => {
            await refreshCheck();
            const { entries } = await checkStore.listWorkflows();
            return testListing(entries.filter((entry) => entry.ref === checkRef));
          },
          validate: async () => [],
          ...runtimeHostLeases(new WorkflowRuntimeHost(ctx.engine, checkStore)),
        },
      });
      try {
        await check.scheduler.tick(
          tickAfterDue(checkRef, new Date('2026-08-20T13:00:00Z'), { every: '1h' }),
        );
        await check.scheduler.idle();
      } finally {
        await check.scheduler.dispose();
      }
      const checkRun = await check.capture.getRun(
        scheduledRunId(checkRef, new Date('2026-08-20T13:00:00Z')),
      );
      expect(checkRun?.status).toEqual({ completed: {} });
      const rows = decodeTable(checkRun!.steps[0]).toRecords();
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        Kind: 'disappears',
        ChangeName: ref,
        Instance: expect.stringMatching(/^[a-f0-9]{64}$/),
        Of: 'ServiceName',
        LastSeenMs: BigInt(Date.parse('2026-08-20T12:02:02.000Z')),
        Service: 'checkout',
      });
      expect(rows[0]!.EventId).toBeTruthy();
    } finally {
      await identityDataset.dispose();
    }
  });

  it('runs a changes detection across occurrences: confirmed step, wire, cursor, changes view', async () => {
    const changesDataset = await ctx.createDataset();
    try {
      // 24 five-minute buckets of entry spans from 10:05 to 12:05, checkout's
      // p95 latency stepping from ~100ms to ~400ms at the 11:35 bucket (five
      // complete buckets follow it inside the first occurrence's window);
      // cart stays flat.
      const bucketStart = Date.parse('2026-08-20T10:05:00Z');
      const spansFor = (bucket: number, service: string, durationMs: number) =>
        Array.from({ length: 4 }, (_, i) => ({
          service,
          name: `op-${i}`,
          kind: 'server' as const,
          startMs: bucketStart + bucket * 5 * 60_000 + i * 20_000,
          durationMs: durationMs + i,
          status: 'ok' as const,
        }));
      await changesDataset.ingest({
        spans: Array.from({ length: 24 }, (_, bucket) => [
          ...spansFor(bucket, 'checkout', bucket >= 18 ? 400 : 100),
          ...spansFor(bucket, 'cart', 100),
        ]).flat(),
      });
      // The series query needs the view's timestamp, so the detector borrows a
      // co-located frame view, as the identity detectors do.
      const dir = join(root, '@frames/changes-e2e');
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, 'index.frame.json'),
        JSON.stringify({
          view: {
            tables: {
              traces: {
                table: { from: changesDataset.tableName('traces'), timestamp: 'Timestamp' },
              },
            },
          },
        }),
      );
      const ref = '@frames/changes-e2e/detectors.workflows.json#latency_step';
      await writeFile(
        join(dir, 'detectors.workflows.json'),
        JSON.stringify({
          workflows: {
            latency_step: {
              title: 'Service p95 latency stepped',
              enabled: true,
              schedule: { every: '5m' },
              execute: {
                changes: {
                  from: 'traces',
                  group_by: 'ServiceName',
                  value: 'quantile(0.95)(Duration) / 1000000',
                  window: '2h',
                  kinds: ['step'],
                  alert: { levels: { warning: "change_direction = 'up'" }, emit: { log: {} } },
                  resource_attributes: { 'service.name': { sql: 'ServiceName' } },
                },
              },
            },
          },
        }),
      );
      const { store, refresh } = diskStore();
      const source = (): WorkflowSchedulerSource => ({
        listWorkflows: async () => {
          await refresh();
          const { entries } = await store.listWorkflows();
          return testListing(entries.filter((entry) => entry.ref === ref));
        },
        validate: async () => [],
        ...runtimeHostLeases(new WorkflowRuntimeHost(ctx.engine, store)),
      });

      const posts: OTLPLogsRequest[] = [];
      const emitterLifetime = new AbortController();
      const emitter = createWorkflowEventEmitter({
        upstream: 'http://collector.test',
        resourceAttributes: { 'service.name': 'noemata-server', 'service.version': '9.9.9' },
        logger: SILENT_LOGGER,
        signal: emitterLifetime.signal,
        fetchImpl: (async (_url: unknown, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body)) as OTLPLogsRequest;
          if (body.resourceLogs !== undefined) {
            posts.push(body);
          }
          return new Response(null, { status: 200 });
        }) as typeof fetch,
      });
      const services = {
        log: () => {},
        emit: { send: emitter.emit, available: true },
        http: unavailableHTTPService,
        agentSessions: unavailableAgentSessionService,
        commands: unavailableCommandRunner,
      };
      const occurrenceRecords = async () => {
        await emitter.flush();
        const drained = posts.splice(0);
        return drained.flatMap((post) => requestToSyntheticLogs(post));
      };

      // Occurrence 1 (12:05): the series window is [10:05, 12:05); the step
      // at 11:35 has five complete buckets after it and confirms.
      const first = makeScheduler({
        ref,
        definition: LITERAL_WORKFLOW,
        holder: 'changes-a',
        services,
        source: source(),
      });
      try {
        await first.scheduler.tick(tickAfterDue(ref));
        await first.scheduler.idle();
      } finally {
        await first.scheduler.dispose();
      }
      const firstRecords = await occurrenceRecords();
      expect(firstRecords.map((record) => record.eventName).sort()).toEqual([
        'noemata.detection.changes',
      ]);
      const boundary = '2026-08-20T11:35:00.000Z';
      const change = firstRecords.find(
        (record) => record.attributes?.['noemata.detection.kind'] !== undefined,
      )!;
      expect(change.severity).toBe('WARN');
      expect(change.timestampMs).toBe(Date.parse(boundary));
      expect(change.attributes).toMatchObject({
        'noemata.detection.kind': 'changes',
        'noemata.detection.instance': expect.stringMatching(/^[a-f0-9]{64}$/),
        'noemata.detection.group.ServiceName': 'checkout',
        'noemata.changes.of': 'quantile(0.95)(Duration) / 1000000',
        'noemata.changes.type': 'step',
        'noemata.changes.direction': 'up',
      });
      expect(change.service).toBe('checkout');
      const changeAttributes = change.attributes ?? {};
      expect(Number(changeAttributes['noemata.changes.from'])).toBeGreaterThan(90);
      expect(Number(changeAttributes['noemata.changes.from'])).toBeLessThan(110);
      expect(Number(changeAttributes['noemata.changes.to'])).toBeGreaterThan(390);
      expect(Number(changeAttributes['noemata.changes.magnitude'])).toBeGreaterThan(1);
      const fired = firstRecords.find(
        (record) => record.attributes?.['noemata.alert.transition'] !== undefined,
      )!;
      expect(fired.severity).toBe('WARN');
      expect(fired.attributes).toMatchObject({
        'noemata.alert.transition': 'fired',
        'noemata.alert.level': 'warning',
        'noemata.detection.instance': expect.stringMatching(/^[a-f0-9]{64}$/),
        'noemata.detection.group.ServiceName': 'checkout',
        'noemata.changes.boundary': boundary,
        'noemata.changes.direction': 'up',
        'noemata.changes.type': 'step',
        'noemata.alert.condition': "change_direction = 'up'",
      });
      expect(fired.service).toBe('checkout');
      const firstRunId = scheduledRunId(ref, OCCURRENCE);
      const firstState = await first.capture.readRunState(firstRunId);
      // The only carried state is the cursor: the machine ran one-shot.
      expect(Object.keys(firstState!.entries)).toEqual(['noemata.changes']);
      expect(
        authoredRecords(decodeTable(firstState!.entries['noemata.changes']!), [
          'ServiceName',
          'cursor',
        ]),
      ).toEqual([{ ServiceName: 'checkout', cursor: BigInt(Date.parse(boundary)) }]);

      // Occurrence 2 (12:10): one more stepped bucket; the same boundary sits
      // a bucket further from the edge, and the cursor keeps it from
      // recording again.
      await changesDataset.ingest({ spans: spansFor(24, 'checkout', 400) });
      const second = makeScheduler({
        ref,
        definition: LITERAL_WORKFLOW,
        holder: 'changes-b',
        services,
        source: source(),
      });
      try {
        await second.scheduler.tick(tickAfterDue(ref, new Date('2026-08-20T12:10:00Z')));
        await second.scheduler.idle();
      } finally {
        await second.scheduler.dispose();
      }
      expect(await occurrenceRecords()).toEqual([]);
      emitterLifetime.abort();
      const secondState = await second.capture.readRunState(
        scheduledRunId(ref, new Date('2026-08-20T12:10:00Z')),
      );
      expect(
        authoredRecords(decodeTable(secondState!.entries['noemata.changes']!), ['cursor']),
      ).toEqual([{ cursor: BigInt(Date.parse(boundary)) }]);

      // The records land in `otel_logs`, and the shipped `changes` view reads
      // the confirmed change back with its finding columns.
      await changesDataset.ingest({ spans: [], logs: firstRecords });
      const packViews = fileURLToPath(
        new URL(
          '../../../../../packages/integrations/opentelemetry/frames/views/',
          import.meta.url,
        ),
      );
      const viewsDir = join(root, '@frames/@opentelemetry/views');
      await mkdir(viewsDir, { recursive: true });
      const logsView = JSON.parse(await readFile(join(packViews, 'logs.frame.json'), 'utf-8')) as {
        view: { tables: { logs: { table: { from: string } } } };
      };
      logsView.view.tables.logs.table.from = changesDataset.tableName('logs');
      await writeFile(join(viewsDir, 'logs.frame.json'), JSON.stringify(logsView));
      await writeCoreDetectionsView(root);
      await writeFile(
        join(viewsDir, 'changes.frame.json'),
        await readFile(join(packViews, 'changes.frame.json'), 'utf-8'),
      );
      const checkDir = join(root, '@frames/changes-check');
      await mkdir(checkDir, { recursive: true });
      await writeFile(
        join(checkDir, 'index.frame.json'),
        JSON.stringify({
          view: {
            imports: { '@opentelemetry/views/changes': { tables: ['changes'] } },
            tables: {},
          },
        }),
      );
      await writeFile(
        join(checkDir, 'read.workflows.json'),
        JSON.stringify({
          workflows: {
            read_changes: {
              title: 'Read changes',
              enabled: true,
              // Hourly, so the read's window spans the change at 11:35.
              schedule: { every: '1h' },
              execute: {
                steps: [
                  {
                    '@expr/query': {
                      from: 'changes',
                      select: [
                        { as: { Kind: 'Kind' } },
                        { as: { Instance: 'Instance' } },
                        { as: { Of: 'Of' } },
                        { as: { ChangeType: 'ChangeType' } },
                        { as: { Direction: 'Direction' } },
                        { as: { Magnitude: 'Magnitude' } },
                        { as: { ValueBefore: 'toFloat64OrNull(ValueBefore)' } },
                        { as: { ValueAfter: 'toFloat64OrNull(ValueAfter)' } },
                        { as: { Service: 'SubjectService' } },
                      ],
                    },
                  },
                ],
              },
            },
          },
        }),
      );
      const checkRef = '@frames/changes-check/read.workflows.json#read_changes';
      const { store: checkStore, refresh: refreshCheck } = diskStore();
      const check = makeScheduler({
        ref: checkRef,
        definition: LITERAL_WORKFLOW,
        holder: 'changes-c',
        source: {
          listWorkflows: async () => {
            await refreshCheck();
            const { entries } = await checkStore.listWorkflows();
            return testListing(entries.filter((entry) => entry.ref === checkRef));
          },
          validate: async () => [],
          ...runtimeHostLeases(new WorkflowRuntimeHost(ctx.engine, checkStore)),
        },
      });
      try {
        await check.scheduler.tick(
          tickAfterDue(checkRef, new Date('2026-08-20T12:00:00Z'), { every: '1h' }),
        );
        await check.scheduler.idle();
      } finally {
        await check.scheduler.dispose();
      }
      const checkRun = await check.capture.getRun(
        scheduledRunId(checkRef, new Date('2026-08-20T12:00:00Z')),
      );
      expect(checkRun?.status).toEqual({ completed: {} });
      const rows = decodeTable(checkRun!.steps[0]).toRecords();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        Kind: 'changes',
        Instance: expect.stringMatching(/^[a-f0-9]{64}$/),
        Of: 'quantile(0.95)(Duration) / 1000000',
        ChangeType: 'step',
        Direction: 'up',
        Service: 'checkout',
      });
      expect(Number(rows[0]!.Magnitude)).toBeGreaterThan(1);
      expect(Number(rows[0]!.ValueAfter)).toBeGreaterThan(Number(rows[0]!.ValueBefore));
    } finally {
      await changesDataset.dispose();
    }
  });

  it('catches up after downtime by running only the newest missed occurrence', async () => {
    const ref = `${REF}-catchup`;
    const { scheduler, capture } = makeScheduler({
      ref,
      definition: LITERAL_WORKFLOW,
      holder: 'instance-a',
    });
    try {
      await scheduler.tick(tickAfterDue(ref));
      await scheduler.idle();
      // Offline across five 5-minute occurrences; the default `latest` policy
      // owes only the newest one.
      const later = tickAfterDue(ref, new Date('2026-08-20T12:30:00Z'));
      await scheduler.tick(later);
      await scheduler.idle();

      const runs = (await capture.listRuns()).runs.filter((run) => run.workflowRef === ref);
      const occurrences = runs
        .map((run) => ('schedule' in run.trigger ? run.trigger.schedule.occurrence : null))
        .sort();
      expect(occurrences).toEqual(['2026-08-20T12:05:00.000Z', '2026-08-20T12:30:00.000Z']);
      const newest = runs.find(
        (run) =>
          'schedule' in run.trigger &&
          run.trigger.schedule.occurrence === '2026-08-20T12:30:00.000Z',
      );
      expect(newest?.window).toEqual({
        from: '2026-08-20T12:25:00.000Z',
        to: '2026-08-20T12:30:00.000Z',
        interval_ms: 300_000,
      });
      expect(newest?.status).toEqual({ completed: {} });
    } finally {
      await scheduler.dispose();
    }
  });
});
