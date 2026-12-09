import type { WorkflowRegistries } from './workflow_registries.ts';

/**
 * Warms every compiler a run can reach, before the run evaluates its steps.
 * A run renders no blocks, so no reducer loads.
 *
 * A compiler loaded on demand throws `BlockSuspendSignal` from the expression
 * whose compile needs it. That expression's chain is shared with
 * `shareReplay`, whose buffer is discarded on error, so the retry re-executes
 * the chain from the top: its queries run again, and so do the effects the
 * discarded execution had already performed.
 *
 * Frame rendering can retry after a compiler suspends, so
 * `preload_frame_modules.ts` warms document-authored expressions and leaves
 * file-backed compilers lazy. A workflow run performs effects during
 * evaluation, so it warms every registered compiler, including file-backed
 * compilers. Template bodies can reference expressions through `@expr/use`.
 */
// TODO: warm only what the run can actually reach — the types authored in the
// folded steps plus those in the templates of `runtime.frame.document` and its context
// documents' templates, the aggregate `FrameStore.resolveView` computes for
// frames — instead of every registered compiler.
export async function preloadWorkflowModules(registries: WorkflowRegistries): Promise<void> {
  await registries.compiler.preloadAll();
}

/**
 * Starts the loads `preloadWorkflowModules` awaits. A host that executes
 * workflows calls this when it creates its registries, so the first run finds
 * the modules loaded: the run's own preload joins the loads still in flight
 * and starts none for a loaded module.
 *
 * Resolves once every load has ended and never rejects. The registry drops a
 * failed load, so the next run loads that module again and fails with the load
 * error if it repeats. A module import cannot be cancelled: the host awaits
 * the returned promise when it is disposed.
 */
export async function warmWorkflowModules(registries: WorkflowRegistries): Promise<void> {
  const { compiler } = registries;
  await Promise.allSettled(compiler.types().map((type) => compiler.getAsync(type)));
}
