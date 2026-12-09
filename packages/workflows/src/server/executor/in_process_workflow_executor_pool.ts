import type { WorkflowRuntimeHost } from '@noemata/frames/shared/workflows/runtime/workflow_runtime_host.ts';
import { abortError } from '@noemata/std/abort.ts';
import type { WorkflowWorkspace } from '@noemata/frames/shared/workflows/runtime/workflow_workspace.ts';
import type { EffectServices } from '@noemata/frames/shared/effects/trigger_context.ts';
import { warmWorkflowModules } from '@noemata/frames/shared/workflows/runtime/preload_workflow_modules.ts';
import type { WorkflowPipelineOutcome } from '@noemata/frames/shared/workflows/runtime/run_pipeline.ts';
import { runWorkflow } from '@noemata/frames/shared/workflows/runtime/run_workflow.ts';
import { createWorkflowRegistries } from '@noemata/frames/shared/workflows/runtime/workflow_registries.ts';
import { workflowHashOf } from '@noemata/frames/shared/workflows/workflow_instance_hash.ts';
import { withQueryKind } from './query_kind_engine.ts';
import type { WorkflowExecutionRequest, WorkflowExecutorPool } from './workflow_executor_pool.ts';
import { DEFAULT_MAX_CONCURRENT_RUNS } from './workflow_executor_pool.ts';

export interface InProcessWorkflowExecutorPoolOptions {
  /**
   * The runtime host whose instances the pool runs. The pipeline's queries
   * execute against the host's engine.
   */
  host: WorkflowRuntimeHost;
  /** Effect services shared by runs in this executor pool. */
  services: EffectServices;
  /** The workspace whose catalogs and files runs read. */
  workspace: WorkflowWorkspace;
  /** Host override for every run's wall-clock budget, used by validation and tests. */
  timeoutMs?: number;
  /**
   * Runs evaluating at once on this instance; further requests wait in
   * arrival order. This bounds resident runs while database and worker budgets
   * govern their resource use. Defaults to
   * {@link DEFAULT_MAX_CONCURRENT_RUNS}.
   */
  concurrency?: number;
}

/**
 * In-process backend for workflow runs. Pipelines execute on the caller's
 * thread. Runs of the workflows that one frame hosts plan against the same
 * view instance, so their compiles replay the engine's compile binds until a
 * table they read is discovered again. A workflow without a host frame runs
 * on an instance of the empty view, with raw SQL. This backend has no crash
 * isolation or
 * memory caps, so a step that exhausts the heap can end the process.
 *
 * Creating the pool starts loading the compiler modules its runs evaluate
 * with, so the first run does not pay for the load. Create a pool only in a
 * process that executes workflows.
 */
export class InProcessWorkflowExecutorPool implements WorkflowExecutorPool {
  private readonly registries = createWorkflowRegistries();
  /** The module load the constructor started; see `warmWorkflowModules`. */
  private readonly warmup: Promise<void>;
  private readonly options: InProcessWorkflowExecutorPoolOptions;
  private readonly concurrency: number;
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(options: InProcessWorkflowExecutorPoolOptions) {
    this.options = options;
    this.concurrency = options.concurrency ?? DEFAULT_MAX_CONCURRENT_RUNS;
    if (!Number.isInteger(this.concurrency) || this.concurrency < 1) {
      throw new Error(`Executor concurrency must be a positive integer, got ${this.concurrency}`);
    }
    // Each run preloads the same registries before it evaluates, which joins
    // the loads still in flight and starts none for a loaded module.
    this.warmup = warmWorkflowModules(this.registries);
  }

  async execute(request: WorkflowExecutionRequest): Promise<WorkflowPipelineOutcome> {
    // Releases the run's in-memory query input blocks when execution ends.
    using lifetime = new DisposableStack();
    const engine = withQueryKind(this.options.host.engine, 'workflow', lifetime);
    const { instance, signal } = request;
    let acquired = false;
    try {
      await this.acquire(signal);
      acquired = true;
      signal.throwIfAborted();
      return await runWorkflow(instance, {
        runId: request.runId,
        window: request.window,
        state: request.state,
        completed: request.completed,
        progress: request.progress,
        onStepCompleted: (step) => request.onStepCompleted(step),
        onProgress: (progress) => request.onProgress(progress),
        signal,
        timeoutMs: this.options.timeoutMs ?? null,
        lookbackLimitMs: null,
        engine,
        services: this.options.services,
        workspace: this.options.workspace,
        registries: this.registries,
      });
    } catch (error) {
      if (signal.aborted) {
        return {
          workflowHash: workflowHashOf(instance),
          aborted: { outputs: [...request.completed] },
        };
      }
      throw error;
    } finally {
      if (acquired) {
        this.release();
      }
    }
  }

  private acquire(signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
      return Promise.reject(abortError());
    }
    if (this.active < this.concurrency) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const admit = () => {
        signal.removeEventListener('abort', abort);
        this.active += 1;
        resolve();
      };
      const abort = () => {
        const index = this.waiting.indexOf(admit);
        if (index !== -1) {
          this.waiting.splice(index, 1);
        }
        signal.removeEventListener('abort', abort);
        reject(abortError());
      };
      signal.addEventListener('abort', abort, { once: true });
      this.waiting.push(admit);
    });
  }

  private release(): void {
    this.active -= 1;
    this.waiting.shift()?.();
  }

  /**
   * Resolves once every module load the constructor started has ended. A
   * module import cannot be cancelled, so disposal waits for the loads and
   * none is pending afterwards. Nothing else is pooled in-process.
   */
  async dispose(): Promise<void> {
    await this.warmup;
  }
}
