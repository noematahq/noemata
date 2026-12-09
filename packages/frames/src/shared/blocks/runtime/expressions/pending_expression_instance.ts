import { concat, from, ignoreElements, NEVER, switchMap, throwError, type Observable } from 'rxjs';
import {
  executionTracking$,
  trackExecution,
} from '../../nodes/expressions/query/track_execution.ts';
import { BlockSuspendSignal } from '../engine_errors.ts';
import { SuspensionStalledError, SuspensionWithoutRetryError } from '../suspension_errors.ts';
import { SuspensionRetry, suspensionSettled$ } from '../suspension_retry.ts';
import type { ExpressionEnvironment } from './expression_environment.ts';
import { ExpressionInstance, type ExpressionInstanceClass } from './expression_instance.ts';
import { Stages } from './stages.ts';
import { SwitchedOutput } from './switched_output.ts';

/**
 * Represents an expression type while its registry entry loads. It keeps the
 * latest input and passes it to the loaded type's instance when `load`
 * fulfills. Its output follows that instance and fails if `load` rejects.
 *
 * The loaded instance receives the kept input outside a render cycle. If
 * `next` throws a `BlockSuspendSignal`, the input is retried when the signal's
 * promise settles or its `retry$` emits. A newer input cancels the retry.
 *
 * While the output has subscribers, load and retry waits are tracked with
 * `trackExecution`. The waits block the hosting block unless the context task
 * mode is `deferred`. The output stays pending until the retry delivers the
 * instance or a failure.
 */
export class PendingExpressionInstance extends ExpressionInstance {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  private readonly type: string;
  private readonly stages: Stages;
  private input: unknown = undefined;
  private hasInput = false;
  private instance: ExpressionInstance | null = null;
  /** Retries an input when its suspension settles. */
  private readonly retry = new SuspensionRetry();
  private disposed = false;

  constructor(env: ExpressionEnvironment, type: string, load: Promise<ExpressionInstanceClass>) {
    super(env);
    this.type = type;
    this.stages = new Stages(env);
    load.then(
      (entry) => this.loaded(entry),
      () => {},
    );
    this.output$.next(trackedWait$(env, from(load), this.stages));
  }

  next(input: unknown): void {
    if (this.instance !== null) {
      this.retry.cancel();
      this.instance.next(input);
      // `@expr/raw` changes output identity when its input changes.
      this.output$.next(this.instance);
      return;
    }
    this.input = input;
    this.hasInput = true;
  }

  dispose(): void {
    this.disposed = true;
    this.retry.cancel();
    this.instance?.dispose();
    this.instance = null;
    this.stages.dispose();
    this.output$.complete();
  }

  private loaded(entry: ExpressionInstanceClass): void {
    if (this.disposed) {
      return;
    }
    const instance = new entry(this.env);
    this.instance = instance;
    const { hasInput, input } = this;
    this.input = undefined;
    this.hasInput = false;
    if (hasInput) {
      this.deliver(instance, input);
    } else {
      this.output$.next(instance);
    }
  }

  /** Passes `input` to `instance`, retrying it after a suspension settles. */
  private deliver(instance: ExpressionInstance, input: unknown): void {
    try {
      instance.next(input);
    } catch (error) {
      if (!BlockSuspendSignal.is(error)) {
        this.output$.next(throwError(() => error));
        return;
      }
      const settled$ = suspensionSettled$(error);
      if (settled$ !== null) {
        this.output$.next(trackedWait$(this.env, settled$, this.stages));
      }
      const outcome = this.retry.schedule(error, () => this.deliver(instance, input));
      if (outcome !== 'scheduled') {
        const failure =
          outcome === 'stalled'
            ? new SuspensionStalledError()
            : new SuspensionWithoutRetryError(this.type);
        this.output$.next(throwError(() => failure));
      }
      return;
    }
    this.retry.progressed();
    this.output$.next(instance);
  }
}

/**
 * Tracks each subscription to `wait$` as an execution until it settles and
 * forwards its errors. The observable emits nothing and stays open after
 * `wait$` completes. An output evaluation therefore waits until
 * `PendingExpressionInstance` replaces the wait with the instance or a failure.
 */
function trackedWait$(
  env: ExpressionEnvironment,
  wait$: Observable<unknown>,
  stages: Stages,
): Observable<never> {
  return executionTracking$(env.context, stages).pipe(
    switchMap((tracking) =>
      concat(
        trackExecution(env.executions, wait$.pipe(ignoreElements()), {
          tracking,
          node: env.telemetry,
          project: (value: never) => value,
        }),
        NEVER,
      ),
    ),
  );
}
