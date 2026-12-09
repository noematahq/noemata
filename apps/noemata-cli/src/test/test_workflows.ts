import type { RuntimeError } from '@noemata/frames/shared/blocks/runtime/engine_errors.ts';
import { WorkflowRunTimeoutError } from '@noemata/frames/shared/workflows/runtime/workflow_runtime_errors.ts';
import {
  createPreviewAgentSessionService,
  type AgentSessionPreview,
} from '@noemata/frames/shared/effects/agent_session_service.ts';
import {
  createPreviewHTTPService,
  type HTTPPreview,
} from '@noemata/frames/shared/effects/http_service.ts';
import { describeError } from '@noemata/std/error.ts';
import { mapConcurrent } from '@noemata/std/map_concurrent.ts';
import { materializeEmitBatch } from '@noemata/frames/shared/effects/emit_records.ts';
import type { Logger } from '@noemata/telemetry/logger';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import type { FrameStore, WorkflowEntry } from '@noemata/frames/shared/store/frame_store.ts';
import type { WorkflowRunWindow } from '@noemata/frames/shared/workflows/runtime/run_window.ts';
import type { ResolvedWorkflowSchedule } from '@noemata/frames-schema/workflows/workflow_schedule.ts';
import type { WorkflowPipelineOutcome } from '@noemata/frames/shared/workflows/runtime/run_pipeline.ts';
import type { EncodedStepValue } from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';
import { runWorkflow } from '@noemata/frames/shared/workflows/runtime/run_workflow.ts';
import { createWorkflowRegistries } from '@noemata/frames/shared/workflows/runtime/workflow_registries.ts';
import { WorkflowRuntimeHost } from '@noemata/frames/shared/workflows/runtime/workflow_runtime_host.ts';
import type { WorkflowInstanceNode } from '@noemata/frames/shared/workflows/workflow_instance_node.ts';
import { capTimerange } from '@noemata/frames/shared/runner/test_window.ts';
import {
  clampWindowToInterval,
  nextOccurrence,
  occurrenceWindow,
} from '@noemata/workflows/server/scheduler/schedule_math.ts';
import {
  createPreviewCommandRunner,
  type CommandPreview,
} from '@noemata/frames/shared/commands/preview_command_runner.ts';
import type { CheckCredentialAvailability } from './credential_availability.ts';

/** Result of validating one workflow as a preview pipeline. */
export interface WorkflowTestOutcome {
  ref: string;
  path: string;
  /** True on a completed run and on a disabled workflow. */
  ok: boolean;
  /** Set when the workflow was not executed (disabled, or the run was aborted). */
  skipped?: string;
  /** Failure message when the run did not complete. */
  error?: string;
  /** Source of the failed workflow step, or the definition when no step ran. */
  source?: RuntimeError['source'];
  /** Suspended engine nodes captured before a timeout aborts the run. */
  pendingNodes?: readonly string[];
  /** The failing step index reported by the pipeline, when a step failed. */
  stepIndex?: number;
  /**
   * Records the run's `@expr/emit` steps produced. Captured for reporting only:
   * the preview emit service validates and counts records without
   * publishing them to the OTLP collector.
   */
  emitted: number;
  /** HTTP requests captured without sending; dependent steps remain unevaluated. */
  requests?: HTTPPreview[];
  /** Agent sessions captured without queueing a prompt; later steps remain unevaluated. */
  agentSessions?: AgentSessionPreview[];
  /** Commands captured without running them; each preview run completes with no result. */
  commands?: CommandPreview[];
  /** First step whose result requires execution. */
  stoppedAtStep?: number;
}

export interface WorkflowTestReport {
  ok: boolean;
  outcomes: WorkflowTestOutcome[];
  /** Load-time errors surfaced by {@link FrameStore.listWorkflows}, keyed by file path. */
  loadErrors: Map<string, Error[]>;
}

/** Where a workflow preview has got to: one workflow out of the total it will run. */
interface WorkflowTestProgress {
  ref: string;
  /** 1-based position of this workflow in the run. */
  index: number;
  /** Workflows this run will preview in total. */
  total: number;
}

/** How one workflow preview ran, for progress reporting. */
export interface WorkflowRunDetail {
  /** The window the run read; null when the workflow was disabled or its runtime failed to build. */
  window: WorkflowRunWindow | null;
  /** Pipeline passes: one, plus one per yield while a detector seeds its state. */
  passes: number;
}

/** Emitted as each workflow preview starts and finishes. */
export type WorkflowTestEvent =
  | { started: WorkflowTestProgress }
  | {
      finished: WorkflowTestProgress & {
        outcome: WorkflowTestOutcome;
        detail: WorkflowRunDetail;
      };
    };

export interface TestWorkflowsOptions {
  checkCredential: CheckCredentialAvailability;
  frameStore: FrameStore;
  dbEngine: DBEngine;
  /**
   * Restrict the run to workflows defined in these workspace paths. Matches
   * {@link WorkflowEntry.path}; workflows outside the set are not included in
   * {@link WorkflowTestReport.outcomes} at all (like the frame validator's
   * `only`), so callers reading `outcomes.length` see the count of workflows
   * this run touched.
   */
  only?: ReadonlySet<string>;
  signal: AbortSignal;
  logger: Logger;
  /** Per-run settle budget passed through to the pipeline. */
  timeoutMs?: number;
  /**
   * The widest window a preview reads. Caps the occurrence window (its
   * `interval_ms` is unchanged) and the history a stateful detector seeds from.
   */
  maxWindowMs: number;
  /**
   * Upper bound on workflows previewed in parallel. Defaults to 1: an unbounded
   * fan-out floods a live ClickHouse with more concurrent queries than its
   * client-side connection cap admits, and every workflow then times out
   * queued for a slot. See `TestFramesOptions.concurrency` in
   * `test_frames.ts` for the matching frame-phase semantics.
   */
  concurrency?: number;
  /** Progress reporter, called as each workflow starts and finishes. */
  onEvent?: (event: WorkflowTestEvent) => void;
}

/** Preview workflows against the live query backend with captured effects and isolated state. */
export async function testWorkflows(options: TestWorkflowsOptions): Promise<WorkflowTestReport> {
  const {
    frameStore,
    dbEngine,
    only,
    signal,
    logger,
    timeoutMs,
    maxWindowMs,
    onEvent,
    concurrency = 1,
  } = options;
  const { entries, errors: loadErrors } = await frameStore.listWorkflows();
  const registries = createWorkflowRegistries();
  // The node host of the instance nodes that the previews of this command run.
  using host = new WorkflowRuntimeHost(dbEngine, frameStore);
  const now = new Date();

  const candidates = entries.filter((entry) => !only || only.has(entry.path));
  await Promise.all(
    [...new Set(candidates.map((entry) => entry.path))].map(async (path) => {
      const errors = await frameStore.validateWorkflowFile(path);
      if (errors.length > 0) {
        loadErrors.set(path, errors);
      }
    }),
  );
  const selected = candidates.filter((entry) => !loadErrors.has(entry.path));

  const checked = new Map<string, Promise<string | null>>();

  // At concurrency=1 one workflow runs at a time; higher values overlap
  // previews up to the ClickHouse client's connection cap.
  const outcomes = await mapConcurrent(selected, concurrency, async (entry, position) => {
    const progress: WorkflowTestProgress = {
      ref: entry.ref,
      index: position + 1,
      total: selected.length,
    };
    onEvent?.({ started: progress });
    const failures = await Promise.all(
      Object.entries(entry.resolved.definition.secret_sources ?? {}).map(([path, definition]) => {
        const key = JSON.stringify([path, definition.source]);
        let check = checked.get(key);
        if (!check) {
          check = options.checkCredential(path, definition, signal).then(
            () => null,
            (error: unknown) => {
              signal.throwIfAborted();
              return describeError(error);
            },
          );
          checked.set(key, check);
        }
        return check;
      }),
    );
    const errors = failures.filter((failure) => failure !== null);
    if (errors.length > 0) {
      const outcome: WorkflowTestOutcome = {
        ref: entry.ref,
        path: entry.path,
        ok: false,
        error: errors.join('; '),
        source: await frameStore.locateWorkflowStep(entry.path, entry.name, null),
        emitted: 0,
      };
      onEvent?.({ finished: { ...progress, outcome, detail: { window: null, passes: 0 } } });
      return outcome;
    }
    const { outcome, detail } = await runOneWorkflow(entry, {
      frameStore,
      host,
      now,
      signal,
      registries,
      timeoutMs,
      maxWindowMs,
      logger,
    });
    if (!outcome.ok) {
      outcome.source = await frameStore.locateWorkflowStep(
        entry.path,
        entry.name,
        outcome.stepIndex ?? null,
      );
    }
    onEvent?.({ finished: { ...progress, outcome, detail } });
    return outcome;
  });

  const ok =
    loadErrors.size === 0 &&
    outcomes.every((outcome) => outcome.ok || outcome.skipped !== undefined);
  return { ok, outcomes, loadErrors };
}

interface RunOneOptions {
  frameStore: FrameStore;
  /** The runtime host that the preview leases its instance from and whose engine it queries. */
  host: WorkflowRuntimeHost;
  now: Date;
  signal: AbortSignal;
  registries: ReturnType<typeof createWorkflowRegistries>;
  timeoutMs: number | undefined;
  maxWindowMs: number;
  logger: Logger;
}

async function runOneWorkflow(
  entry: WorkflowEntry,
  opts: RunOneOptions,
): Promise<{ outcome: WorkflowTestOutcome; detail: WorkflowRunDetail }> {
  const { resolved } = entry;
  let runWindow: WorkflowRunWindow | null = null;
  let passes = 0;
  const requests: HTTPPreview[] = [];
  const agentSessions: AgentSessionPreview[] = [];
  const commands: CommandPreview[] = [];
  const finish = (outcome: WorkflowTestOutcome) => ({
    outcome: { ...outcome, requests, agentSessions, commands },
    detail: { window: runWindow, passes },
  });
  if (!resolved.definition.enabled) {
    return finish({ ref: entry.ref, path: entry.path, ok: true, skipped: 'disabled', emitted: 0 });
  }

  // A failed view resolution is a setup outcome: the workflow ran nothing, so
  // `emitted` stays 0.
  using leases = new DisposableStack();
  let instance: WorkflowInstanceNode;
  try {
    instance = leases.use(await opts.host.lease(resolved, entry.path)).instance;
  } catch (error) {
    return finish({
      ref: entry.ref,
      path: entry.path,
      ok: false,
      error: describeError(error),
      emitted: 0,
    });
  }

  runWindow = previewWindow(resolved.definition.schedule, opts.now, opts.maxWindowMs);

  let emitted = 0;
  const emissionFailures: Error[] = [];
  let completed: readonly EncodedStepValue[] = [];
  let progress: EncodedStepValue | null = null;
  const run = () =>
    runWorkflow(instance, {
      runId: `preview:${entry.ref}:${opts.now.getTime()}`,
      window: runWindow,
      state: null,
      completed,
      progress,
      onStepCompleted: async () => {},
      onProgress: async (value) => {
        progress = value;
      },
      signal: opts.signal,
      timeoutMs: opts.timeoutMs ?? null,
      startedAt: performance.now(),
      // Bound detector history through the workflow run context.
      lookbackLimitMs: opts.maxWindowMs,
      engine: opts.host.engine,
      services: {
        log: (record) => {
          opts.logger[record.level](
            { workflow: entry.ref, step: record.stepIndex },
            record.message ?? `workflow ${entry.ref}: step ${record.stepIndex}`,
          );
        },
        // Validation materializes locally and reports projection failures without delivering.
        emit: {
          send: (batch) => {
            const { records, failures } = materializeEmitBatch(batch);
            emitted += records.length;
            emissionFailures.push(...failures);
          },
          available: true,
        },
        http: createPreviewHTTPService((request) => requests.push(request)),
        agentSessions: createPreviewAgentSessionService((preview) => agentSessions.push(preview)),
        commands: createPreviewCommandRunner((preview) => commands.push(preview)),
      },
      workspace: opts.frameStore,
      registries: opts.registries,
    });
  // A run that throws, such as one whose runtime cannot be built, reports the error.
  let outcome: WorkflowPipelineOutcome;
  try {
    outcome = await run();
    passes += 1;
    while ('yielded' in outcome) {
      completed = outcome.yielded.outputs;
      outcome = await run();
      passes += 1;
    }
  } catch (error) {
    return finish({
      ref: entry.ref,
      path: entry.path,
      ok: false,
      error: describeError(error),
      emitted,
    });
  }

  if ('completed' in outcome || 'previewed' in outcome) {
    if (emissionFailures.length > 0) {
      return finish({
        ref: entry.ref,
        path: entry.path,
        ok: false,
        error: emissionFailures.map((error) => describeError(error)).join('; '),
        emitted,
      });
    }
    return finish({
      ref: entry.ref,
      path: entry.path,
      ok: true,
      emitted,
      ...('previewed' in outcome ? { stoppedAtStep: outcome.previewed.stepIndex } : {}),
    });
  }
  if ('aborted' in outcome) {
    // A signal-aborted run (user Ctrl+C, or a parent lifetime tearing down)
    // is not a workflow failure; report it as skipped so the summary and
    // exit code stay honest.
    return finish({ ref: entry.ref, path: entry.path, ok: true, skipped: 'aborted', emitted });
  }
  return finish({
    ref: entry.ref,
    path: entry.path,
    ok: false,
    stepIndex: outcome.failed.stepIndex,
    error: WorkflowRunTimeoutError.is(outcome.failed.error)
      ? `Workflow run did not settle within ${outcome.failed.error.timeoutMs}ms`
      : describeError(outcome.failed.error),
    ...(WorkflowRunTimeoutError.is(outcome.failed.error)
      ? { pendingNodes: outcome.failed.error.pendingNodes }
      : {}),
    emitted,
  });
}

/**
 * The window a preview reads, at most `maxWindowMs` wide.
 *
 * A scheduled workflow reads the most recent occurrence its schedule resolves
 * at `now`, capped to one interval, so a burn-rate or interval-sensitive
 * detection sees the `interval_ms` production would give it and only the
 * lookback shrinks. A `schedule: false` workflow has no occurrence; it reads the
 * last `maxWindowMs` before `now` with that width as its interval, because a
 * windowless run scans all history and a detection refuses to run without one.
 */
export function previewWindow(
  schedule: ResolvedWorkflowSchedule | false,
  now: Date,
  maxWindowMs: number,
): WorkflowRunWindow {
  if (schedule === false) {
    return {
      from: new Date(now.getTime() - maxWindowMs).toISOString(),
      to: now.toISOString(),
      interval_ms: maxWindowMs,
    };
  }
  const window = clampWindowToInterval(
    occurrenceWindow(schedule, nextOccurrence(schedule, now, true)),
  );
  const capped = capTimerange(
    { start: Date.parse(window.from), end: Date.parse(window.to) },
    maxWindowMs,
  );
  return { ...window, from: new Date(capped.start).toISOString() };
}
