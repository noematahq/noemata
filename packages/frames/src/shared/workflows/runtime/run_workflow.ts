import { withAbort } from '@noemata/std/abort.ts';
import type { DBEngine } from '../../db/db_engine.ts';
import { frameRuntime } from '../../db/frame_runtime.ts';
import type { EffectServices } from '../../effects/trigger_context.ts';
import { workflowHashOf } from '../workflow_instance_hash.ts';
import type { WorkflowInstanceNode } from '../workflow_instance_node.ts';
import {
  runWorkflowPipeline,
  type WorkflowPipelineOutcome,
  type WorkflowStepResult,
} from './run_pipeline.ts';
import type { WorkflowRunWindow } from './run_window.ts';
import type { EncodedStepValue } from './step_value_codec.ts';
import type { WorkflowRegistries } from './workflow_registries.ts';
import { workflowTimeoutMs } from './workflow_timeout.ts';
import type { WorkflowWorkspace } from './workflow_workspace.ts';

/**
 * What one run of a {@link WorkflowInstanceNode} reads besides the instance:
 * the occurrence, its checkpoints, its lifetime, and the host services.
 */
export interface RunContext {
  /** Execution identity; also scopes idempotency keys. */
  readonly runId: string;
  /**
   * The evaluation window, seeded as the run's timerange scope, or `null`
   * for a run without one: only queries with absolute bounds work.
   */
  readonly window: WorkflowRunWindow | null;
  /** The workflow's stored state as of this run's start, or `null` for a first run. */
  readonly state: { entries: Record<string, EncodedStepValue> } | null;
  /** Checkpointed outputs of already-completed steps, from step 0; empty for a fresh run. */
  readonly completed: readonly EncodedStepValue[];
  /** Latest in-memory progress for the current step. */
  readonly progress: EncodedStepValue | null;
  /** Awaited before each step's value emits; see `RunWorkflowPipelineOptions.onStepCompleted`. */
  onStepCompleted(step: WorkflowStepResult): Promise<void>;
  /** Durable intra-step progress barrier. */
  onProgress(progress: EncodedStepValue): Promise<void>;
  /** The run's lifetime: shutdown, lease loss, or a per-run timeout. */
  readonly signal: AbortSignal;
  /**
   * The run's wall-clock budget, or `null` for the budget of the definition
   * and window (`workflowTimeoutMs`).
   */
  readonly timeoutMs: number | null;
  /** Monotonic start time from `performance.now()`, including host preparation; defaults to entry. */
  readonly startedAt?: number;
  /** See `WorkflowRunContextValue.lookbackLimitMs`; `null` reads the configured history. */
  readonly lookbackLimitMs: number | null;
  /**
   * The engine the run's queries execute on, wrapped for this run, such as
   * with the lifetime of its in-memory query inputs.
   */
  readonly engine: DBEngine;
  /** What the host grants the run's effects. */
  readonly services: EffectServices;
  /** The workspace whose catalogs and files the steps read. */
  readonly workspace: WorkflowWorkspace;
  /** The host's registries, shared across runs to amortize lazy loads. */
  readonly registries: WorkflowRegistries;
}

/**
 * Runs the workflow of `instance` once with `context`: creates the frame
 * runtime of the instance on the context's engine and evaluates the
 * workflow's steps or detection. Returns an aborted outcome when the
 * context's signal aborts before the runtime exists.
 */
export async function runWorkflow(
  instance: WorkflowInstanceNode,
  context: RunContext,
): Promise<WorkflowPipelineOutcome> {
  const { workflow } = instance;
  try {
    const runtime = await withAbort(frameRuntime(context.engine, instance), context.signal);
    return await runWorkflowPipeline({
      runtime,
      runId: context.runId,
      window: context.window,
      lookbackLimitMs: context.lookbackLimitMs,
      state: context.state,
      services: context.services,
      workspace: context.workspace,
      signal: context.signal,
      completed: context.completed,
      progress: context.progress,
      onStepCompleted: (step) => context.onStepCompleted(step),
      onProgress: (progress) => context.onProgress(progress),
      registries: context.registries,
      timeoutMs: context.timeoutMs ?? workflowTimeoutMs(workflow.definition, context.window),
      ...(context.startedAt !== undefined && { startedAt: context.startedAt }),
    });
  } catch (error) {
    if (context.signal.aborted) {
      return {
        workflowHash: workflowHashOf(instance),
        aborted: { outputs: [...context.completed] },
      };
    }
    throw error;
  }
}
