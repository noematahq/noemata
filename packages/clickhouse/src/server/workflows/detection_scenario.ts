import { unavailableHTTPService } from '@noemata/frames/shared/effects/http_service.ts';
import { unavailableAgentSessionService } from '@noemata/frames/shared/effects/agent_session_service.ts';
import { materializeEmitBatch } from '@noemata/frames/shared/effects/emit_records.ts';
import type { EmitBatch } from '@noemata/frames/shared/effects/emit_batch.ts';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import { frameRuntime, type FrameRuntime } from '@noemata/frames/shared/db/frame_runtime.ts';
import type { WorkflowWorkspace } from '@noemata/frames/shared/workflows/runtime/workflow_workspace.ts';
import { workflowWorkspace } from '@noemata/frames/shared/testing/workflow_workspace.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import type { FrameSettings } from '@noemata/frames-schema/document/frame_settings.ts';
import type { ViewInstanceBody } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { workflowHostOf } from '@noemata/frames/shared/testing/workflow_view.ts';
import { fixedWorkflowRuntimeHost } from '@noemata/frames/shared/testing/workflow_instance.ts';
import type { WorkflowRuntimeHost } from '@noemata/frames/shared/workflows/runtime/workflow_runtime_host.ts';
import type {
  EffectEmitLogRecord,
  EffectEmitMetricRecord,
} from '@noemata/frames/shared/effects/trigger_context.ts';
import { isEmitLogRecord } from '@noemata/frames/shared/effects/trigger_context.ts';
import type {
  FramesIntegrationContext,
  IntegrationDataset,
  SyntheticSpan,
} from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import { FrameViews } from '@noemata/frames/shared/testing/frame_views.ts';

import type { EncodedStepValue } from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';
import type { AlertRetireReason } from '@noemata/frames/shared/workflows/detection/alert_config.ts';
import {
  alertRetirementDefinition,
  readAlertRetirement,
} from '@noemata/frames/shared/workflows/detection/alert_retirement.ts';
import {
  exportedRunState,
  runWorkflowPipeline,
  type RunWorkflowPipelineOptions,
} from '@noemata/frames/shared/workflows/runtime/run_pipeline.ts';
import { preloadWorkflowModules } from '@noemata/frames/shared/workflows/runtime/preload_workflow_modules.ts';
import { createWorkflowRegistries } from '@noemata/frames/shared/workflows/runtime/workflow_registries.ts';
import type { WorkflowExecute } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { WorkflowNode } from '@noemata/frames/shared/workflows/workflow_node.ts';
import type { WorkflowInstanceNode } from '@noemata/frames/shared/workflows/workflow_instance_node.ts';
import { documentFromDefinition } from '@noemata/frames/shared/testing/document_from_definition.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { unavailableCommandRunner } from '@noemata/frames/shared/commands/unavailable_command_runner.ts';

// The scenario harness the detection chDB suites share: a host frame over a
// dataset's spans, one-minute occurrence windows from a fixed origin, one
// occurrence of a workflow pipeline, and a script of occurrences played in
// order over data that arrives as time passes.

export const MINUTE = 60_000;
/** The origin of every scenario's clock. */
export const T0 = Date.parse('2026-08-30T12:00:00.000Z');

const registries = createWorkflowRegistries();

/**
 * Loads the compiler modules the occurrences evaluate with. A benchmark worker
 * that models a server awaits this before its first occurrence: the server's
 * executor pool starts the same load when it is created.
 */
export function preloadScenarioModules(): Promise<void> {
  return preloadWorkflowModules(registries);
}

/** The exported state one occurrence hands the next. */
export type ScenarioState = { entries: Record<string, EncodedStepValue> } | null;

export interface OccurrenceWindow {
  from: string;
  to: string;
  interval_ms: number;
}

/** The one-minute occurrence window `occurrence` (1-based) from {@link T0}. */
export function occurrenceWindow(occurrence: number): OccurrenceWindow {
  const start = T0 + (occurrence - 1) * MINUTE;
  return {
    from: new Date(start).toISOString(),
    to: new Date(start + MINUTE).toISOString(),
    interval_ms: MINUTE,
  };
}

/** The workflow reference a scenario named `name` runs under. */
function scenarioRef(name: string): string {
  return `@frames/${name}/detectors.workflows.json#detector`;
}

/**
 * What the occurrences of a scenario run on: an engine and a runtime host
 * whose every workflow runs on the view instance of one host frame. A
 * scenario declares it with `using`, and {@link occurrenceRuntime} discovers
 * the view's tables.
 */
export class ScenarioHost implements Disposable {
  readonly engine: DBEngine;
  readonly #host: WorkflowRuntimeHost;
  /** The leases of the instances that {@link instance} returned, released with the scenario host. */
  readonly #leases = new DisposableStack();

  /** `view` is what the view instance of the host frame is built from. */
  constructor(engine: DBEngine, view: ViewInstanceBody) {
    this.engine = engine;
    this.#host = fixedWorkflowRuntimeHost(engine, view);
  }

  /**
   * The instance of `definition` on the host's view instance, which stays in
   * service until the scenario host is disposed. The runtime host keeps one
   * instance per resolved workflow, so the occurrences of one resolved
   * workflow share its detect step.
   */
  async instance(definition: WorkflowNode): Promise<WorkflowInstanceNode> {
    return this.#leases.use(await this.#host.lease(definition, definition.path)).instance;
  }

  [Symbol.dispose](): void {
    this.#leases.dispose();
    this.#host[Symbol.dispose]();
  }
}

/**
 * The host frame `name` with the route settings `settings`, whose `traces`
 * table exposes the dataset's spans with `Timestamp` as the source time. A
 * detection on it resolves its measures against that table.
 */
export async function tracesHost(
  ctx: FramesIntegrationContext,
  dataset: IntegrationDataset,
  name: string,
  settings: FrameSettings = {},
): Promise<ScenarioHost> {
  const document = documentFromDefinition(
    frameDocumentKind,
    {
      view: {
        tables: {
          traces: {
            table: {
              from: dataset.tableName('traces'),
              timestamp: 'Timestamp',
              with: {
                GoodRequests: {
                  counter: {
                    value: '1',
                    where: "StatusCode != 'Error'",
                    temporality: 'delta',
                    nullable: false,
                  },
                },
                Requests: { counter: { value: '1', temporality: 'delta', nullable: false } },
                Availability: { sli: { good: 'GoodRequests', total: 'Requests' } },
              },
            },
          },
        },
      },
    },
    { path: `@frames/${name}/index.frame.json` },
  );
  const compiled = await new FrameViews(async (frame) => {
    throw new Error(`unexpected frame lookup: ${frame}`);
  }, ctx.engine.viewDialect).view(document);
  return new ScenarioHost(
    ctx.engine,
    workflowHostOf({ frameDocumentId: name, view: compiled, settings }),
  );
}

export interface OccurrenceOutcome {
  /** Execution slices, including cooperative continuations. */
  slices: number;
  /** The records the occurrence emitted. */
  records: EffectEmitLogRecord[];
  metrics: EffectEmitMetricRecord[];
  /** The completed steps' outputs, the first being the detection's checkpoint. */
  outputs: unknown[];
  /** The state exported for the next occurrence. */
  state: ScenarioState;
}

/**
 * The resolved workflow of the scenario workflow `name` running `execute`. A
 * scenario passes one resolved workflow to all of its occurrences, as the
 * store's workflow file cache does, so they share the detection plan.
 */
export function scenarioDefinition(name: string, execute: WorkflowExecute): WorkflowNode {
  return WorkflowNode.of(
    {
      enabled: true,
      title: `${name} detector`,
      schedule: false,
      execute,
    },
    { ref: scenarioRef(name), contextDocuments: [] },
    TEST_NODE_HOST,
  );
}

/**
 * The resolved workflow `resolved` under the ref of the scenario workflow
 * `name`: the same definition and definition node, so its occurrences share
 * the detection plan with `resolved`.
 */
export function scenarioWorkflow(name: string, resolved: WorkflowNode): WorkflowNode {
  return new WorkflowNode(
    resolved.definition,
    resolved.source,
    {
      ref: scenarioRef(name),
      contextDocuments: resolved.contextDocuments,
      connectors: resolved.connectors,
    },
    TEST_NODE_HOST,
  );
}

/**
 * The runtime of an occurrence of `definition` on `host`: the host's engine
 * and the instance of the workflow on the host's view. See
 * {@link scenarioDefinition} and {@link scenarioWorkflow} for `definition`;
 * its ref names the run's workflow.
 */
export async function occurrenceRuntime(
  host: ScenarioHost,
  definition: WorkflowNode,
): Promise<FrameRuntime<WorkflowInstanceNode>> {
  return frameRuntime(host.engine, await host.instance(definition));
}

/** Run one occurrence of the workflow of `runtime` over `window`, carrying `state` in. */
export async function runOccurrence(options: {
  /** See {@link occurrenceRuntime}; a benchmark passes the runtime `frameRuntime` builds. */
  runtime: FrameRuntime<WorkflowInstanceNode>;
  runId: string;
  window: OccurrenceWindow;
  state: ScenarioState;
  /** The workspace the run reads. Defaults to a workspace without workflows or files. */
  workspace?: WorkflowWorkspace;
  lookbackLimitMs?: number;
  /**
   * Receives each emit batch instead of materializing it. When provided, the
   * outcome contains no emitted records or metrics.
   */
  emit?: (batch: EmitBatch) => void;
}): Promise<OccurrenceOutcome> {
  const emits: EffectEmitLogRecord[][] = [];
  const metrics: EffectEmitMetricRecord[] = [];
  const controller = new AbortController();
  const runOptions: RunWorkflowPipelineOptions = {
    startedAt: performance.now(),
    workspace: options.workspace ?? workflowWorkspace({}),
    runtime: options.runtime,
    runId: options.runId,
    window: options.window,
    lookbackLimitMs: options.lookbackLimitMs ?? null,
    state: options.state,
    progress: null,
    services: {
      log: () => {},
      emit: {
        send: (batch) => {
          if (options.emit !== undefined) {
            options.emit(batch);
            return;
          }
          const materialized = materializeEmitBatch(batch);
          if (materialized.failures.length > 0) {
            throw new AggregateError(
              materialized.failures,
              `Invalid detection emission: ${JSON.stringify(materialized.failures)}`,
            );
          }
          emits.push(materialized.records.filter(isEmitLogRecord));
          metrics.push(
            ...materialized.records.filter(
              (record): record is EffectEmitMetricRecord => !isEmitLogRecord(record),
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
    onProgress: async (progress) => {
      runOptions.progress = progress;
    },
    registries,
    timeoutMs: 15_000,
  };
  let outcome;
  let slices = 1;
  try {
    outcome = await runWorkflowPipeline(runOptions);
    while ('yielded' in outcome) {
      slices += 1;
      // The scheduler admits each continuation as a new run with its own timeout budget.
      runOptions.startedAt = performance.now();
      runOptions.completed = outcome.yielded.outputs;
      outcome = await runWorkflowPipeline(runOptions);
    }
  } finally {
    controller.abort();
  }
  if (!('completed' in outcome)) {
    throw new Error(`occurrence ${options.runId} failed: ${failureChain(outcome)}`);
  }
  return {
    slices,
    records: emits.flat(),
    metrics,
    outputs: outcome.completed.outputs,
    state: exportedRunState(null, outcome.completed.outputs as []),
  };
}

/** The messages down a failed outcome's cause chain, joined with ` <- `. */
function failureChain(outcome: object): string {
  const messages: string[] = [];
  let current: unknown = (outcome as { failed: { error: unknown } }).failed.error;
  while (current instanceof Error) {
    messages.push(current.message);
    current = current.cause;
  }
  return messages.join(' <- ');
}

export interface Played {
  /** The records each occurrence emitted, in occurrence order. */
  records: EffectEmitLogRecord[][];
  metrics: EffectEmitMetricRecord[][];
  /** Each occurrence's first step output, the detection's checkpoint. */
  checkpoints: unknown[];
  /** Each occurrence's exported state. */
  states: ScenarioState[];
  /** The retirement run after the script; `null` when the script requested none. */
  retirement: OccurrenceOutcome | null;
}

/**
 * Play a script over a fresh dataset: before occurrence `n`, the spans
 * `spans(script[n - 1], window)` are ingested, then the occurrence runs
 * over the window {@link occurrenceWindow}(n) with the previous
 * occurrence's state.
 */
export async function playOccurrences<T>(options: {
  ctx: FramesIntegrationContext;
  name: string;
  execute: WorkflowExecute;
  script: readonly T[];
  spans: (entry: T, window: OccurrenceWindow) => SyntheticSpan[];
  /** Retires the final state's firing instances with this reason in the occurrence after the script. */
  retire?: AlertRetireReason;
  /** Called before each occurrence of the script runs, with the occurrence's index. */
  beforeOccurrence?: (index: number) => void;
}): Promise<Played> {
  const dataset = await options.ctx.createDataset();
  using host = await tracesHost(options.ctx, dataset, options.name);
  const runtime = await occurrenceRuntime(host, scenarioDefinition(options.name, options.execute));
  const played: Played = {
    records: [],
    metrics: [],
    checkpoints: [],
    states: [],
    retirement: null,
  };
  let state: ScenarioState = null;
  try {
    for (const [index, entry] of options.script.entries()) {
      const window = occurrenceWindow(index + 1);
      await dataset.ingest({ spans: options.spans(entry, window) });
      options.beforeOccurrence?.(index);
      const outcome = await runOccurrence({
        runtime,
        runId: `run-${index + 1}`,
        window,
        state,
      });
      played.records.push(outcome.records);
      played.metrics.push(outcome.metrics);
      played.checkpoints.push(outcome.outputs[0]);
      played.states.push(outcome.state);
      state = outcome.state;
    }
    if (options.retire !== undefined) {
      const retirement = state === null ? { none: {} } : readAlertRetirement(state.entries);
      if (!('ready' in retirement)) {
        throw new Error('expected the final state to hold a retirement context');
      }
      played.retirement = await runOccurrence({
        runtime: await occurrenceRuntime(
          host,
          WorkflowNode.of(
            alertRetirementDefinition({
              context: retirement.ready.context,
              reason: options.retire,
              title: `${options.name} detector`,
            }),
            { ref: scenarioRef(options.name), contextDocuments: [] },
            TEST_NODE_HOST,
          ),
        ),
        runId: 'retire',
        window: occurrenceWindow(options.script.length + 1),
        state,
      });
    }
  } finally {
    await dataset.dispose();
  }
  return played;
}
