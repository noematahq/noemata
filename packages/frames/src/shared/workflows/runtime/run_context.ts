import { createContextKey } from '../../blocks/runtime/context/context_key.ts';
import type { EffectServices } from '../../effects/trigger_context.ts';
import type { WorkflowInstanceNode } from '../workflow_instance_node.ts';
import type { EncodedStepValue } from './step_value_codec.ts';

/**
 * Encoded outputs retained by the execution host. A step emits only after
 * its persist callback settles; the scheduler keeps these outputs in memory.
 */
export interface WorkflowRunValueStore {
  get(stepIndex: number): EncodedStepValue | undefined;
  persist(stepIndex: number, output: EncodedStepValue): Promise<void>;
}

/** Intermediate step progress; the host publishes it only on a deliberate yield. */
export interface WorkflowRunProgressStore {
  get(): EncodedStepValue | null;
  persist(progress: EncodedStepValue): Promise<void>;
}

/**
 * What one run seeds at the engine root — the workflow tier, above the
 * per-step trigger tier: identity, the durable value store, and the granted
 * services. Expressions that need cross-run machinery (`@expr/step`
 * today; prior-occurrence state later) require this context; each step node
 * reads it to checkpoint and derives the per-step `TriggerContext` for its
 * own subtree from it.
 */
export interface WorkflowRunContextValue {
  /**
   * The workflow on its host, which the run evaluates: its ref, title,
   * secrets and pinned connectors (`instance.workflow`), its host view
   * (`instance.view`), and the hashes the instance keeps (`workflowHashOf`,
   * `workflowViewHash`).
   */
  instance: WorkflowInstanceNode;
  runId: string;
  /** The scheduled occurrence interval; null when the run has no evaluation window. */
  intervalMs: number | null;
  /**
   * Maximum detector history during workflow validation, including identity
   * seeds, burn-rate readings, and change-point series. Null reads the full
   * configured history. Bucketed detectors use whole buckets within the limit.
   */
  lookbackLimitMs: number | null;
  store: WorkflowRunValueStore;
  progress: WorkflowRunProgressStore;
  /** Capabilities the trigger host granted; each step seeds them into its `TriggerContext`. */
  services: EffectServices;
  /**
   * The workflow's stored state as of run start — the frozen snapshot every
   * `@expr/workflow_state` read sees, pinned per run like the definition.
   * `null` when the workflow has no stored state (a first run, or a host
   * without cross-run state). Writes never mutate this; they accumulate as
   * `@expr/step_state` checkpoints and merge into the exported map at run end.
   */
  state: Record<string, EncodedStepValue> | null;
  signal: AbortSignal;
}

export const WorkflowRunContext = createContextKey<WorkflowRunContextValue>('WorkflowRun');
