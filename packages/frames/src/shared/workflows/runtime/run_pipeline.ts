import { EMPTY, of } from 'rxjs';
import type { NodeTelemetryContext } from '@noemata/telemetry';
import type { InvocationStep } from '@noemata/frames-schema/effects/template_expression.ts';
import { lowerThen, normalizeThen } from '@noemata/frames-schema/workflows/workflow_then.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { abortError, onAbort, SETTLED_ABORT_REASON, withAbort } from '@noemata/std/abort.ts';
import { resolveRelativeTimerange } from '@noemata/std/timerange/timerange_utils.ts';
import {
  SET_WORKFLOW_STATE_TYPE,
  isSetWorkflowStateStep,
} from '@noemata/frames-schema/blocks/nodes/expressions/set_workflow_state/set_workflow_state_schema.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { isExpression, parseExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import {
  isSetContextOperator,
  SET_CONTEXT_TYPE,
} from '@noemata/frames-schema/blocks/nodes/expressions/set_context/set_context_schema.ts';
import { workflowStateKey } from '@noemata/frames-schema/blocks/nodes/expressions/workflow_state/workflow_state_schema.ts';
import type { WorkflowStepsInput } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { WorkflowBranches } from '@noemata/frames-schema/workflows/workflow_then.ts';
import type { WorkflowInstanceNode } from '../workflow_instance_node.ts';
import { workflowHashOf } from '../workflow_instance_hash.ts';
import { templateRefFile } from '../../templates/walk_use_refs.ts';
import {
  createTemplateRegistry,
  TEMPLATE_REGISTRY_KEY,
  type TemplateRegistry,
} from '../../templates/template_registry.ts';
import { PreviewStop } from '../../effects/preview_stop.ts';
import { workflowBranches } from '../workflow_branches.ts';
import { applyOperator } from '../../blocks/nodes/expressions/apply_operator.ts';
import { detectNode } from '../detection/detect_node.ts';
import { Context } from '../../blocks/runtime/context/context.ts';
import {
  FRAME_RUNTIME_KEY,
  FrameResolverContext,
  ROOT_FRAME_KEY,
  type RootFrame,
} from '../../blocks/runtime/db_runtime_context.ts';
import { ExpressionRegistryContext } from '../../blocks/runtime/expression_registry_context.ts';
import { evaluateExpression } from '../../blocks/runtime/expressions/evaluate_expression.ts';
import { constantSource } from '../../blocks/runtime/expressions/expression_source.ts';
import {
  RenderSessionContext,
  type RenderSessionSource,
} from '../../blocks/runtime/render_session.ts';
import { createMemoryStateEnvironment } from '../../blocks/runtime/state/memory_state_environment.ts';
import { seedStateEnvironment } from '../../blocks/runtime/state/seed_state_environment.ts';
import {
  createTimerangeEvaluation,
  TIMERANGE_CONTEXT_KEY,
  TIMERANGE_EVALUATION_CONTEXT_KEY,
} from '../../blocks/runtime/timerange_context.ts';
import type { FrameResolver } from '../../db/frame_resolver.ts';
import type { FrameRuntime } from '../../db/frame_runtime.ts';
import type { EffectServices } from '../../effects/trigger_context.ts';
import { rewriteSetContextEntries } from '../../blocks/nodes/expressions/set_context/set_context_fold.ts';
import type { WorkflowWorkspace } from './workflow_workspace.ts';
import type { WorkflowRunWindow } from './run_window.ts';
import {
  WorkflowRunContext,
  type WorkflowRunContextValue,
  type WorkflowRunProgressStore,
  type WorkflowRunValueStore,
} from './run_context.ts';
import type { EncodedStepValue } from './step_value_codec.ts';
import { preloadWorkflowModules } from './preload_workflow_modules.ts';
import { workflowStepNode } from './step_compiler.ts';
import { workflowStepScopeNode } from './step_scope_compiler.ts';
import { workflowStepStateNode } from './step_state_compiler.ts';
import type { WorkflowRegistries } from './workflow_registries.ts';
import { workflowRunError } from './workflow_run_error.ts';
import {
  findWorkflowStepFailure,
  WorkflowFrameResolutionError,
  WorkflowRunTimeoutError,
} from './workflow_runtime_errors.ts';
import { isWorkflowYield } from './workflow_yield.ts';

/** One completed step, as handed to the checkpoint callback. */
export interface WorkflowStepResult {
  index: number;
  output: EncodedStepValue;
}

/**
 * How a run ended. External variant: `completed` carries every step's encoded
 * output; `failed` carries the failing step and the checkpoints before it;
 * `aborted` carries outputs produced before cancellation. `yielded` carries
 * outputs from the completed prefix and retains detector-owned progress. Beside the variant, `workflowHash` is
 * the executable definition fingerprint the run's records were scoped under,
 * so the caller stamps the same `noemata.workflow.hash` on the run's own record.
 */
export type WorkflowPipelineOutcome = { workflowHash: string } & (
  | { completed: { outputs: EncodedStepValue[] } }
  | { previewed: { stepIndex: number; outputs: EncodedStepValue[] } }
  | { failed: { stepIndex: number; error: Error; outputs: EncodedStepValue[] } }
  | { aborted: { outputs: EncodedStepValue[] } }
  | { yielded: { outputs: EncodedStepValue[] } }
);

export interface RunWorkflowPipelineOptions {
  /**
   * The engine and the workflow instance the run executes, pinned at its
   * start (`frameRuntime`). The steps evaluate under the instance's view:
   * the view instance of the workflow's host frame, or of the empty view for
   * a workflow without one (raw SQL, no semantic layer). `execute.steps`
   * folds step by step; `execute.detect` folds into one internal
   * checkpointed `@expr/detect` step. The instance keeps the workflow hash
   * and the detect step.
   */
  runtime: FrameRuntime<WorkflowInstanceNode>;
  /** Execution identity; also scopes idempotency keys. */
  runId: string;
  /**
   * The evaluation window, seeded as the run's timerange scope so relative
   * query bounds resolve against it — the occurrence-anchored window. `null`
   * runs with no
   * timerange scope: only queries with absolute bounds (or none) work.
   */
  window: WorkflowRunWindow | null;
  /** See `WorkflowRunContextValue.lookbackLimitMs` in `run_context.ts`. */
  lookbackLimitMs: number | null;
  /**
   * What the trigger host grants this run's effects — see
   * {@link EffectServices}. Each step seeds them into its `TriggerContext`.
   */
  services: EffectServices;
  /** The workspace whose catalogs and files the steps read. */
  workspace: WorkflowWorkspace;
  /** The run's lifetime: shutdown, lease loss, or a per-run timeout. */
  signal: AbortSignal;
  /**
   * Checkpointed outputs of already-completed steps, index-aligned from step 0
   * — the resume input. Empty for a fresh run.
   */
  completed: readonly EncodedStepValue[];
  /** Latest in-memory progress for the current step. */
  progress: EncodedStepValue | null;
  /**
   * The workflow's stored state as of this run's start — the frozen snapshot
   * every `@expr/workflow_state` read sees. Reads never observe this run's
   * writes (they accumulate as checkpoints and merge at run end via
   * {@link exportedRunState}), so a run is a pure function from the stored
   * map to the stored map. `null` for a first run, or a host without
   * cross-run state.
   */
  state: { entries: Record<string, EncodedStepValue> } | null;
  /**
   * Checkpoint barrier: awaited by each step node before its value emits, so
   * the next step cannot start until the caller has persisted this one. A
   * write that rejects fails the step. The run returns only after its writes
   * in flight settle, or at the deadline.
   */
  onStepCompleted: (step: WorkflowStepResult) => Promise<void>;
  /**
   * Durable intra-step progress barrier. The run returns only after its
   * writes in flight settle, or at the deadline.
   */
  onProgress: (progress: EncodedStepValue) => Promise<void>;
  /** The host's registries, shared across runs to amortize lazy loads. */
  registries: WorkflowRegistries;
  /** The run's wall-clock budget from {@link startedAt} (`workflowTimeoutMs`). */
  timeoutMs: number;
  /** Monotonic start time from `performance.now()`, including host preparation; defaults to entry. */
  startedAt?: number;
}

/**
 * Evaluates a workflow's steps as one expression with `evaluateExpression`.
 * Each entry is wrapped in an internal `@expr/step` node, which memoizes the
 * step output in memory (see `step_compiler.ts`). The first entry evaluates
 * directly; each later entry applies its operator to the previous step.
 * `@expr/step` emits after its checkpoint persists, so the root's first value
 * or error determines the run outcome. Checkpointed steps return cached
 * outputs, and execution resumes at the first step without a checkpoint.
 *
 * Runs in plain Node with no crash isolation — a step that exhausts memory
 * takes the process with it. The worker-thread pool backend is where isolation
 * arrives; this function is what that backend will run inside the worker.
 */
export async function runWorkflowPipeline(
  options: RunWorkflowPipelineOptions,
): Promise<WorkflowPipelineOutcome> {
  const startedAt = options.startedAt ?? performance.now();
  const { registries, timeoutMs } = options;
  const instance = options.runtime.frame;
  const { workflow } = instance;
  const { definition } = workflow;
  const deadline = startedAt + timeoutMs;
  const { execute } = workflow.source;
  const workflowFile = workflow.path;
  const templateOwner =
    definition.template === undefined ? workflowFile : templateRefFile(definition.template.ref)!;
  const registry = createTemplateRegistry(instance.document, instance.contextDocuments);
  const bodyRegistry = registry.forFile(templateOwner);
  const branches = workflowBranches({
    ...definition,
    then: Object.fromEntries(
      Object.entries(normalizeThen(definition.then)).map(([name, connection]) => [
        name,
        {
          '@expr/context': {
            extend: {
              [TEMPLATE_REGISTRY_KEY]: { '@expr/literal': registry.forFile(workflowFile) },
            },
            expression: lowerThen(connection),
          },
        } as InvocationStep,
      ]),
    ),
  });
  const detector = 'detect' in execute ? fromExternalVariant(execute.detect) : null;
  const steps: WorkflowStepsInput =
    'detect' in execute
      ? [
          detectNode({
            instance,
            detection: execute.detect,
            then: branches,
          }),
        ]
      : execute.steps;
  const workflowHash = workflowHashOf(instance);
  const outputs: EncodedStepValue[] = [...options.completed];
  if (options.signal.aborted) {
    return { workflowHash, aborted: { outputs } };
  }
  // Aborted by the caller's signal, by the deadline, and when the run returns.
  const runController = new AbortController();
  const runSignal = runController.signal;
  const stopForwarding = onAbort(options.signal, () => runController.abort(options.signal.reason));

  // Single-flight per index: even if a step's chain executes twice in a
  // suspension-retry race, the checkpoint writes once and both executions
  // settle on the same encoded value.
  const pendingWrites = new Map<number, Promise<void>>();
  // Set once the run has its outcome; a write that settles later past the
  // deadline does not change the returned outputs.
  let returned = false;
  const store: WorkflowRunValueStore = {
    get: (index) => outputs[index],
    persist: (index, output) => {
      if (outputs[index] !== undefined) {
        return Promise.resolve();
      }
      const inflight = pendingWrites.get(index);
      if (inflight) {
        return inflight;
      }
      const write = (async () => {
        if (runSignal.aborted) {
          throw abortError();
        }
        await options.onStepCompleted({ index, output });
        if (returned) {
          return;
        }
        outputs[index] = output;
        progress = null;
      })().finally(() => {
        pendingWrites.delete(index);
      });
      pendingWrites.set(index, write);
      return write;
    },
  };
  let progress = options.progress;
  let pendingProgress: Promise<void> | null = null;
  const progressStore: WorkflowRunProgressStore = {
    get: () => progress,
    persist: (next) => {
      const prior = pendingProgress ?? Promise.resolve();
      const write = prior.then(async () => {
        if (runSignal.aborted) {
          throw abortError();
        }
        await options.onProgress(next);
        if (returned) {
          return;
        }
        progress = next;
      });
      const settled = write.finally(() => {
        if (pendingProgress === settled) {
          pendingProgress = null;
        }
      });
      pendingProgress = settled;
      return settled;
    },
  };

  let timeout: ReturnType<typeof setTimeout> | null = null;
  let timeoutPendingNodes: readonly string[] | null = null;
  let executionStarted = false;
  let context: Context | null = null;
  const expire = () => {
    const step = steps[outputs.length];
    const description = detector
      ? `detect ${detector.type}`
      : isExpression(step)
        ? parseExpression(step).type
        : 'value';
    timeoutPendingNodes = [
      ...(!executionStarted
        ? ['Preparing workflow execution']
        : step === undefined
          ? []
          : [`Checkpoint ${outputs.length} (${description}) has not completed`]),
      ...[...pendingWrites.keys()].map((index) => `Saving checkpoint ${index}`),
      ...(pendingProgress === null ? [] : ['Saving workflow progress']),
    ];
    runController.abort();
  };
  const interrupted = (): WorkflowPipelineOutcome =>
    options.signal.aborted
      ? { workflowHash, aborted: { outputs } }
      : {
          workflowHash,
          failed: {
            stepIndex: outputs.length,
            error: new WorkflowRunTimeoutError(timeoutMs, timeoutPendingNodes ?? []),
            outputs,
          },
        };
  try {
    if (performance.now() >= deadline) {
      expire();
      return interrupted();
    }
    timeout = setTimeout(expire, deadline - performance.now());

    // Before the evaluation starts: a compiler loaded on demand suspends its
    // expression, and the retry re-executes that expression's chain from the
    // top — re-issuing its queries and re-running the effects the discarded
    // execution had already performed.
    await withAbort(preloadWorkflowModules(registries), runSignal);
    if (performance.now() >= deadline) {
      expire();
    }
    if (runSignal.aborted) {
      return interrupted();
    }
    executionStarted = true;
    context = createRunContext({
      registries,
      frameResolver: workflowFrameResolver(workflow.ref, options.workspace),
      runtime: options.runtime,
      templates: bodyRegistry,
      window: options.window,
      params: definition.template?.params,
      run: {
        instance,
        runId: options.runId,
        intervalMs: options.window?.interval_ms ?? null,
        lookbackLimitMs: options.lookbackLimitMs,
        store,
        progress: progressStore,
        services: options.services,
        state: options.state?.entries ?? null,
        signal: runSignal,
      },
    });
    const evaluation = await evaluateExpression({
      context,
      registry: registries.compiler,
      telemetry: WORKFLOW_RUN_NODE,
      expression: foldSteps(steps, 'detect' in execute ? {} : branches),
      signal: runSignal,
      waitForIdle: true,
    });
    clearTimeout(timeout);
    timeout = null;

    if (options.signal.aborted) {
      return { workflowHash, aborted: { outputs } };
    }
    if (performance.now() >= deadline && timeoutPendingNodes === null) {
      expire();
    }
    if (timeoutPendingNodes !== null) {
      return interrupted();
    }
    if (!('error' in evaluation)) {
      return { workflowHash, completed: { outputs } };
    }
    const error = workflowRunError(evaluation.error, {
      runtime: options.runtime,
      templates: bodyRegistry,
      telemetry: WORKFLOW_RUN_NODE,
    });
    if (PreviewStop.is(error)) {
      return { workflowHash, previewed: { stepIndex: outputs.length, outputs } };
    }
    if (isWorkflowYield(error)) {
      return { workflowHash, yielded: { outputs } };
    }
    return {
      workflowHash,
      failed: {
        stepIndex: findWorkflowStepFailure(error)?.stepIndex ?? outputs.length,
        error,
        outputs,
      },
    };
  } catch (error) {
    if (runSignal.aborted) {
      return interrupted();
    }
    throw error;
  } finally {
    if (timeout !== null) {
      clearTimeout(timeout);
    }
    // Aborted evaluation can finish before its writes. Wait for those writes
    // before returning so callers see the final outputs they persisted.
    await settleWrites(
      [...pendingWrites.values(), ...(pendingProgress === null ? [] : [pendingProgress])],
      deadline,
    );
    returned = true;
    context?.dispose();
    stopForwarding();
    runController.abort(SETTLED_ABORT_REASON);
  }
}

/** Resolves when every write in `writes` has settled, or at `deadline`. */
async function settleWrites(writes: readonly Promise<void>[], deadline: number): Promise<void> {
  if (writes.length === 0) {
    return;
  }
  const reached = Promise.withResolvers<void>();
  const timer = setTimeout(reached.resolve, Math.max(0, deadline - performance.now()));
  try {
    await Promise.race([Promise.allSettled(writes), reached.promise]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The telemetry node of a run's expressions. Executions that subscribe while
 * no other node context is active are attributed to it.
 */
const WORKFLOW_RUN_NODE: NodeTelemetryContext = {
  nodeId: '$',
  nodeType: null,
  nodePath: () => '$',
};

/**
 * Creates the context read by a run's expressions, including the expression
 * registry, frame resolver, render session, state environment, frame runtime,
 * root frame, template registry, and run context. Adds the window and
 * template parameters when present.
 *
 * The root frame is the workflow instance of `runtime`: its route is the host
 * frame's, it shows no page, and its local flag follows the workflow's path,
 * which decides whether the run may read local files.
 */
export function createRunContext(options: {
  registries: WorkflowRegistries;
  frameResolver: FrameResolver;
  runtime: FrameRuntime<WorkflowInstanceNode>;
  templates: TemplateRegistry;
  window: WorkflowRunWindow | null;
  params: Readonly<Record<string, unknown>> | undefined;
  run: WorkflowRunContextValue;
}): Context {
  const root = new Context();
  root.set(ExpressionRegistryContext, constantSource(options.registries.compiler));
  root.set(FrameResolverContext, constantSource(options.frameResolver));
  // Every execution of a run belongs to its first render.
  const session = { sessionId: crypto.randomUUID(), index: 0 };
  root.set(RenderSessionContext, constantSource<RenderSessionSource>({ begin: () => session }));
  const evaluation = createTimerangeEvaluation();
  root.set(TIMERANGE_EVALUATION_CONTEXT_KEY, constantSource(evaluation));
  if (options.window !== null) {
    root.set(
      TIMERANGE_CONTEXT_KEY,
      constantSource(
        resolveRelativeTimerange(options.window.from, options.window.to, evaluation.now),
      ),
    );
  }
  seedStateEnvironment(root, createMemoryStateEnvironment());
  root.set(FRAME_RUNTIME_KEY, constantSource(options.runtime));
  root.set(ROOT_FRAME_KEY, constantSource<RootFrame>(options.runtime.frame));
  root.set(TEMPLATE_REGISTRY_KEY, constantSource(options.templates));
  root.set(WorkflowRunContext, constantSource(options.run));
  const params = Object.entries(options.params ?? {});
  if (params.length === 0) {
    return root;
  }
  // A child context, so a parameter shadows a seeded key of the same name.
  const scope = root.createChild();
  for (const [name, value] of params) {
    scope.set(name, constantSource(value));
  }
  return scope;
}

/**
 * Fold the steps into one expression: each entry wrapped in an `@expr/step`
 * node, position 0 as-is, every later entry invoked as `{ op: [prev, props] }`
 * over the previous step node — the reactive form of checkpoint threading.
 *
 * Two step shapes fold specially:
 * - A `@expr/set_context` step is pure scoping, exactly as in a frames
 *   pipeline: an internal `@expr/step_scope` node renders the folded *rest*
 *   inside a real `@expr/context` child (gated on the predecessor's
 *   checkpoint — see `step_scope_compiler.ts`) while the flow passes through.
 *   It consumes no output index; only value-producing steps have indices.
 * - A `@expr/set_workflow_state` step becomes an internal `@expr/step_state`
 *   node: its checkpoint carries the staged state write, and the value passes
 *   through (see `step_state_compiler.ts`).
 */
function foldSteps(steps: WorkflowStepsInput, branches: WorkflowBranches): Expression {
  return foldFrom(steps, 0, 0, null, branches);
}

function foldFrom(
  steps: WorkflowStepsInput,
  position: number,
  index: number,
  prev: Expression | null,
  branches: WorkflowBranches,
): Expression {
  if (position >= steps.length) {
    // A pipeline containing only scope steps has no preceding value.
    const source = prev ?? ({ '@expr/literal': null } as Expression);
    return Object.keys(branches).length === 0
      ? source
      : workflowStepScopeNode(source, (value) => workflowStepNode(index, value, branches));
  }
  const step = steps[position];
  if (isSetContextOperator(step)) {
    const { from, entries } = step[SET_CONTEXT_TYPE];
    const scope = (source: Expression): Expression => ({
      '@expr/context': {
        extend: rewriteSetContextEntries(entries, source),
        expression: foldFrom(steps, position + 1, index, source, branches),
      },
    });
    return workflowStepScopeNode(prev, (value) =>
      from === undefined ? scope(value) : workflowStepScopeNode(from, scope),
    );
  }
  if (prev !== null && isSetWorkflowStateStep(step)) {
    const props = step[SET_WORKFLOW_STATE_TYPE];
    const key = workflowStateKey(props);
    return foldFrom(
      steps,
      position + 1,
      index + 1,
      workflowStepScopeNode(prev, (value) =>
        workflowStepStateNode(
          index,
          key,
          typeof props === 'string' ? value : (props.from ?? value),
        ),
      ),
      branches,
    );
  }
  const node =
    prev === null
      ? workflowStepNode(index, step as Expression)
      : workflowStepScopeNode(prev, (value) =>
          workflowStepNode(index, applyOperator(step as AbstractExpression, value)),
        );
  return foldFrom(steps, position + 1, index + 1, node, branches);
}

/**
 * Returns the run's exported state by applying each checkpoint's entries and
 * removals to the seed in checkpoint order. The last write per key wins, and
 * keys that no checkpoint writes retain their seeded values.
 */
export function exportedRunState(
  seed: { entries: Record<string, EncodedStepValue> } | null,
  outputs: readonly EncodedStepValue[],
): { entries: Record<string, EncodedStepValue> } | null {
  const merged: Record<string, EncodedStepValue> = { ...(seed?.entries ?? {}) };
  for (const output of outputs) {
    if (output && 'entries' in output) {
      Object.assign(merged, output.entries);
      for (const key of output.removed ?? []) {
        delete merged[key];
      }
    }
  }
  return Object.keys(merged).length > 0 ? { entries: merged } : null;
}

/**
 * Resolves workflow catalogs and reads files from the run's workspace. The
 * resolver does not emit file changes, so files are read once per run.
 */
export function workflowFrameResolver(
  workflowRef: string,
  workspace: WorkflowWorkspace,
): FrameResolver {
  return {
    catalogs: workspace,
    readFile: (path) => workspace.read(path),
    commands: null,
    resolve: (routeId) => {
      throw new WorkflowFrameResolutionError(workflowRef, routeId);
    },
    resolvePage: (routeId) => {
      throw new WorkflowFrameResolutionError(workflowRef, routeId);
    },
    revision$: () => of(0),
    fileChanges$: EMPTY,
  };
}
