import { Observable } from 'rxjs';
import {
  activeNodeTelemetryContext,
  type NodeTelemetryContext,
  withNodeTelemetryContext,
} from '@noemata/telemetry';
import type { ReadableContext } from '../../../runtime/context/readable_context.ts';
import {
  type EntryRevalidation,
  EntryRevalidationContext,
} from '../../../runtime/context/entry_revalidation.ts';
import type { ExecutionTracker } from '../../../runtime/expressions/execution_tracker.ts';
import { constantSource } from '../../../runtime/expressions/expression_source.ts';
import type { Stages } from '../../../runtime/expressions/stages.ts';
import { WorkflowRunContext } from '../../../../workflows/runtime/run_context.ts';
import { QueryTaskModeContext, type QueryTaskMode } from './query_task_mode.ts';

/** The scope values that decide how an execution compiled under a context is tracked. */
export interface ExecutionTracking {
  mode: QueryTaskMode;
  /** The revalidation of the `extend` entry the execution compiles under; `null` outside an entry. */
  entry: EntryRevalidation | null;
  /** The workflow run's signal; `null` outside a workflow run. */
  signal: AbortSignal | null;
}

const BLOCKING$ = constantSource<QueryTaskMode>('blocking');
const NONE$ = constantSource(null);

/** The task mode, `extend` entry, and workflow run signal of `context`, as a stage of `stages`. */
export function executionTracking$(
  context: ReadableContext,
  stages: Stages,
): Observable<ExecutionTracking> {
  const mode$ = context.has(QueryTaskModeContext)
    ? context.value$(QueryTaskModeContext)
    : BLOCKING$;
  // Bound by `useExtendedValues` in the scope an `extend` entry compiles under.
  const entry$: Observable<EntryRevalidation | null> = context.has(EntryRevalidationContext)
    ? context.value$(EntryRevalidationContext)
    : NONE$;
  const signal$: Observable<AbortSignal | null> = context.has(WorkflowRunContext)
    ? stages.map([context.value$(WorkflowRunContext)], (run) => run.signal)
    : NONE$;
  return stages.map([mode$, entry$, signal$], (mode, entry, signal) => ({ mode, entry, signal }));
}

/**
 * Subscribes to `source$` under `node`'s telemetry context and tracks the
 * execution until the source settles or the workflow signal aborts. Aborting
 * completes the returned observable and unsubscribes from `source$`. A
 * subscription after the signal has aborted completes without subscribing to
 * `source$`. Executions block the host unless the task mode is `deferred`.
 * Under an `extend` entry, replacement executions mark the entry after it has
 * produced a result. Each source value is delivered as `project(value)`.
 */
export function trackExecution<T, R>(
  executions: ExecutionTracker,
  source$: Observable<T>,
  options: {
    tracking: ExecutionTracking;
    node: NodeTelemetryContext;
    project: (value: T) => R;
  },
): Observable<R> {
  const { tracking, node, project } = options;
  const suspend = tracking.mode !== 'deferred';
  const entry = suspend ? tracking.entry : null;
  const { signal } = tracking;
  return new Observable<R>((subscriber) => {
    // An abort event has already fired, so the listener below would never run.
    if (signal?.aborted) {
      subscriber.complete();
      return undefined;
    }
    let endExecution: (() => void) | undefined = executions.begin({
      blocking: suspend && entry === null,
    });
    let end = entry?.hasResult ? entry.begin() : undefined;
    const settle = (): void => {
      endExecution?.();
      endExecution = undefined;
      end?.();
      end = undefined;
    };
    const complete = (): void => subscriber.complete();
    signal?.addEventListener('abort', complete);
    const subscription = withNodeTelemetryContext(node, () =>
      source$.subscribe({
        next: (value) => {
          entry?.markResult();
          settle();
          subscriber.next(project(value));
        },
        error: (error) => {
          settle();
          subscriber.error(error);
        },
        complete: () => {
          settle();
          subscriber.complete();
        },
      }),
    );
    return () => {
      signal?.removeEventListener('abort', complete);
      settle();
      subscription.unsubscribe();
    };
  });
}

/**
 * The telemetry context of the node that subscribes to an execution. Outside a
 * node context it falls back to `host`, the node that hosts the expression.
 */
export function consumerNodeContext(host: NodeTelemetryContext): NodeTelemetryContext {
  return activeNodeTelemetryContext() ?? host;
}
