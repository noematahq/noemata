import { catchError, from, map, Observable, of, shareReplay, Subscription, switchMap } from 'rxjs';
import type { MonoTypeOperatorFunction, Subscriber, TeardownLogic } from 'rxjs';
import { abortableShareReplay } from '../../util/abortable_share_replay.ts';
import { Combination } from './combination.ts';
import type { ExpressionEnvironment } from './expression_environment.ts';
import type { ExecutionTracker } from './execution_tracker.ts';
import {
  evaluateSource,
  isExpressionSource,
  isPromiseLike,
  sourceStream,
  SourceStream,
  type ExpressionSource,
  type MaybePromise,
  type SourceInput,
  type SourceValue,
} from './expression_source.ts';
import type { UpdateOwner } from './switched_output.ts';
import { settleSource, type Settlement, type UpdateBatch } from './update_batch.ts';

/** What {@link Stages} reads from the environment of the instance that creates them. */
export type StageEnvironment = Pick<ExpressionEnvironment, 'executions' | 'batch' | 'owner'>;

/**
 * How a stage's stream is shared between its subscribers:
 * - `replay`: `abortableShareReplay()`; the source stops with the last subscriber.
 * - `retain`: `shareReplay({ bufferSize: 1, refCount: false })`; the source
 *   keeps running without subscribers.
 * - `none`: every subscriber subscribes the sources.
 */
export type StageShare = 'replay' | 'retain' | 'none';

export interface StageOptions<R> {
  /** Defaults to `none`. */
  share?: StageShare;
  /**
   * A stream operator applied to the combined source values before the
   * project function, such as `first()` or `oneEmission(label)`. It must pass
   * the first value through unchanged. `evaluate()` reads only that value and
   * does not apply it.
   */
  guard?: MonoTypeOperatorFunction<unknown>;
  /**
   * The value of the stage when a source or the project function fails. The
   * handler may throw to fail the stage with another error.
   */
  catchError?: (error: unknown) => R;
  /**
   * Runs when the stream, before sharing, gets a subscriber, and returns the
   * function that runs when that subscriber leaves. Only the stream calls it.
   */
  onSubscribe?: () => () => void;
}

type SourceValues<S extends readonly SourceInput<unknown>[]> = {
  -readonly [K in keyof S]: SourceValue<S[K]>;
};

/**
 * Creates stages: values computed from sources, each with a stream and a
 * one-shot form, from one declaration.
 *
 * - The stream combines the sources like `combineLatest`, applies the project
 *   function with `map` or `switchMap`, and shares the result as
 *   `options.share` says. After its first value, the combination holds the
 *   source values delivered while the environment's `UpdateBatch` is
 *   holding, and the batch's flush computes the stage once from them (see
 *   {@link UpdateBatch}). Without sources, the stream emits `project()` and
 *   completes.
 * - `evaluate()` reads each source once with `evaluate()`, or with the first
 *   value of a plain observable, calls the project function, and keeps the
 *   result while every source that is an `ExpressionSource` evaluates to the
 *   same value or promise. It returns synchronously when every source does.
 * - While an evaluation is pending, it counts as a non-blocking execution of
 *   the environment, so a host waiting for idle executions also waits for the
 *   stages that would start more.
 * - {@link dispose} ends the subscriptions the one-shot form holds, such as
 *   a query execution an observable result started, and the pending
 *   evaluations. It does not affect the streams.
 */
export class Stages {
  private readonly executions: ExecutionTracker;
  readonly batch: UpdateBatch;
  /** The output whose ownership tree the stages belong to; the batch settles its root first. */
  readonly owner: UpdateOwner | null;
  /** The subscriptions and pending executions of the one-shot form; created with the first. */
  private held: Subscription | null = null;

  constructor(env: StageEnvironment) {
    this.executions = env.executions;
    this.batch = env.batch;
    this.owner = env.owner;
  }

  /** A stage whose value is `project` applied to the values of `sources`. */
  map<const S extends readonly [SourceInput<unknown>, ...SourceInput<unknown>[]], R>(
    sources: S,
    project: (...values: SourceValues<S>) => R,
    options?: StageOptions<R>,
  ): SourceStream<R>;
  map<T, R>(
    sources: readonly SourceInput<T>[],
    project: (...values: T[]) => R,
    options?: StageOptions<R>,
  ): SourceStream<R>;
  map(
    sources: readonly SourceInput<unknown>[],
    project: (...values: unknown[]) => unknown,
    options?: StageOptions<unknown>,
  ): SourceStream<unknown> {
    return new Stage(this, sources, project, false, options);
  }

  /**
   * A stage whose value is that of the source or promise `project` returns
   * for the values of `sources`. The stream switches to each returned source,
   * as `switchMap` does; `evaluate()` reads the returned source once.
   */
  switchMap<const S extends readonly [SourceInput<unknown>, ...SourceInput<unknown>[]], R>(
    sources: S,
    project: (...values: SourceValues<S>) => SourceInput<R> | PromiseLike<R>,
    options?: StageOptions<R>,
  ): SourceStream<R>;
  switchMap<T, R>(
    sources: readonly SourceInput<T>[],
    project: (...values: T[]) => SourceInput<R> | PromiseLike<R>,
    options?: StageOptions<R>,
  ): SourceStream<R>;
  switchMap(
    sources: readonly SourceInput<unknown>[],
    project: (...values: unknown[]) => SourceInput<unknown> | PromiseLike<unknown>,
    options?: StageOptions<unknown>,
  ): SourceStream<unknown> {
    return new Stage(this, sources, project, true, options);
  }

  /** Ends the subscriptions and pending evaluations of every stage created here. */
  dispose(): void {
    const held = this.held;
    this.held = null;
    held?.unsubscribe();
  }

  /** The subscription that holds the one-shot work of the stages. */
  hold(): Subscription {
    return (this.held ??= new Subscription());
  }

  /** Reads `input` once, holding the subscription a plain observable needs. */
  evaluate<T>(input: SourceInput<T>): MaybePromise<T> {
    return evaluateSource(input, this.hold());
  }

  /** Marks one pending evaluation and returns the function that ends it. */
  begin(): () => void {
    const end = this.executions.begin({ blocking: false });
    const held = this.hold();
    held.add(end);
    return () => {
      held.remove(end);
      end();
    };
  }
}

/** The inputs of a stage that has not been evaluated. */
const NO_INPUTS: MaybePromise<unknown>[] = [];

/** Marks a stage that has not been evaluated. */
const UNSET: unique symbol = Symbol('unset');

/** The outcome of a synchronous evaluation. */
type Settled = { value: unknown } | { error: unknown };

class Stage<R> extends SourceStream<R> {
  private readonly stages: Stages;
  private readonly sources: readonly SourceInput<unknown>[];
  private readonly project: (...values: unknown[]) => unknown;
  private readonly switching: boolean;
  private readonly options: StageOptions<R> | undefined;
  /** `project` applied to the value a combination of the sources emits. */
  private readonly apply: (value: unknown) => unknown;
  private stream: Observable<R> | null = null;
  /** The subscriptions of the stream before sharing; `null` before the first. */
  private runs: Set<StageRun> | null = null;
  /** The flush of an `UpdateBatch` that settled the runs last. */
  private settled: Settlement | null = null;
  /** The promise of an asynchronous evaluation, or the outcome of a synchronous one. */
  private evaluation: Promise<R> | Settled | typeof UNSET = UNSET;
  /** What each source evaluated to for {@link evaluation}; created by the first `evaluate()`. */
  private inputs: MaybePromise<unknown>[] = NO_INPUTS;
  /** The source the project function returned for {@link evaluation}, and what it evaluated to. */
  private inner: { source: ExpressionSource<unknown>; evaluation: MaybePromise<unknown> } | null =
    null;

  constructor(
    stages: Stages,
    sources: readonly SourceInput<unknown>[],
    project: (...values: unknown[]) => unknown,
    switching: boolean,
    options: StageOptions<R> | undefined,
  ) {
    super(subscribeToStage);
    this.stages = stages;
    this.sources = sources;
    this.project = project;
    this.switching = switching;
    this.options = options;
    this.apply =
      sources.length === 1
        ? (value) => project(value)
        : (values) => project(...(values as unknown[]));
  }

  evaluate(): MaybePromise<R> {
    const evaluation = this.evaluation;
    if (evaluation !== UNSET && this.current()) {
      if (evaluation instanceof Promise) {
        return evaluation;
      }
      if ('error' in evaluation) {
        throw evaluation.error;
      }
      return evaluation.value as R;
    }
    this.inner = null;
    let result: MaybePromise<R>;
    try {
      if (this.inputs === NO_INPUTS) {
        this.inputs = new Array(this.sources.length);
      }
      const values = evaluateAll(this.sources, this.stages, this.inputs);
      if (isPromiseLike(values)) {
        return this.pending(Promise.resolve(values).then((resolved) => this.compute(resolved)));
      }
      result = this.compute(values);
    } catch (error) {
      return this.recover(error);
    }
    if (isPromiseLike(result)) {
      return this.pending(Promise.resolve(result));
    }
    this.evaluation = { value: result };
    return result;
  }

  /** The stream of the stage, built on its first subscriber. */
  connect(subscriber: Subscriber<R>): TeardownLogic {
    return (this.stream ??= this.build()).subscribe(subscriber);
  }

  override settleHeld(settlement: Settlement): void {
    if (this.runs === null || this.settled === settlement) {
      return;
    }
    this.settled = settlement;
    for (const run of this.runs) {
      run.settleHeld(settlement);
    }
  }

  /** Subscribes one run of the stream before sharing. */
  private subscribeRun(subscriber: Subscriber<unknown>): TeardownLogic {
    const run = new StageRun();
    const runs = (this.runs ??= new Set());
    const sources = this.sources;
    const { batch, owner } = this.stages;
    let combined: Observable<unknown> = new Observable<unknown>((sink) => {
      const values = new Combination(batch, owner, sources, sources.length === 1, sink);
      run.combination = values;
      return values.start();
    });
    const guard = this.options?.guard;
    if (guard !== undefined) {
      combined = combined.pipe(guard);
    }
    const apply = this.apply;
    const stream = this.switching
      ? combined.pipe(
          switchMap((value) => run.follow(apply(value) as SourceInput<R> | PromiseLike<R>)),
        )
      : combined.pipe(map(apply));
    runs.add(run);
    const subscription = stream.subscribe(subscriber);
    return () => {
      runs.delete(run);
      subscription.unsubscribe();
    };
  }

  private compute(values: readonly unknown[]): MaybePromise<R> {
    const result = this.project(...values);
    if (!this.switching) {
      return result as R;
    }
    const switched = result as SourceInput<R> | PromiseLike<R>;
    if (isPromiseLike(switched)) {
      return switched;
    }
    const evaluation = this.stages.evaluate(switched);
    if (isExpressionSource(switched)) {
      this.inner = { source: switched, evaluation };
    }
    return evaluation;
  }

  /**
   * Whether every source that is an {@link ExpressionSource}, and the source
   * the project function returned, still evaluates to what the kept
   * evaluation read. Plain observables are read once.
   */
  private current(): boolean {
    const sources = this.sources;
    for (let i = 0; i < sources.length; i++) {
      const source = sources[i];
      if (!isExpressionSource(source)) {
        continue;
      }
      const evaluation = evaluationOf(source);
      if (evaluation !== this.inputs[i]) {
        return false;
      }
      if (evaluation === THREW) {
        // The evaluation stopped at this source, which still throws.
        return true;
      }
    }
    const inner = this.inner;
    return inner === null || evaluationOf(inner.source) === inner.evaluation;
  }

  /** The value {@link StageOptions.catchError} recovers from `error` with, or `error` thrown. */
  private recover(error: unknown): R {
    const recover = this.options?.catchError;
    if (recover === undefined) {
      this.evaluation = { error };
      throw error;
    }
    try {
      const value = recover(error);
      this.evaluation = { value };
      return value;
    } catch (failure) {
      this.evaluation = { error: failure };
      throw failure;
    }
  }

  /**
   * Keeps `result` as the evaluation, counted as an execution until it
   * settles. The promise stays the evaluation after it settles: a stage that
   * read it compares it by identity to decide whether to run again.
   */
  private pending(result: Promise<R>): Promise<R> {
    const end = this.stages.begin();
    const recover = this.options?.catchError;
    const pending = (recover === undefined ? result : result.then(undefined, recover)).then(
      (value) => {
        end();
        return value;
      },
      (error: unknown) => {
        end();
        throw error;
      },
    );
    this.evaluation = pending;
    return pending;
  }

  private build(): Observable<R> {
    let stream = new Observable<R>((subscriber) =>
      this.subscribeRun(subscriber as Subscriber<unknown>),
    );
    const recover = this.options?.catchError;
    if (recover !== undefined) {
      stream = stream.pipe(catchError((error: unknown) => of(recover(error))));
    }
    const onSubscribe = this.options?.onSubscribe;
    if (onSubscribe !== undefined) {
      const inner = stream;
      stream = new Observable<R>((subscriber) => {
        const leave = onSubscribe();
        const subscription = inner.subscribe(subscriber);
        return () => {
          leave();
          subscription.unsubscribe();
        };
      });
    }
    switch (this.options?.share ?? 'none') {
      case 'replay':
        return stream.pipe(abortableShareReplay());
      case 'retain':
        return stream.pipe(shareReplay({ bufferSize: 1, refCount: false }));
      case 'none':
        return stream;
    }
  }
}

/** One subscription of a stage's stream before sharing. */
class StageRun {
  /** The combination of the stage's sources; set when the run subscribes them. */
  combination: Combination | null = null;
  /** The source the switching project function returned last, or `null`. */
  private followed: SourceInput<unknown> | null = null;

  /** The stream of a source or promise a switching project function returns, recorded for {@link settle}. */
  follow<R>(result: SourceInput<R> | PromiseLike<R>): Observable<R> {
    if (isPromiseLike(result)) {
      this.followed = null;
      return from(result);
    }
    this.followed = result;
    return sourceStream(result);
  }

  /**
   * Settles the combination, which selects the source of a switching stage,
   * then the selected source.
   */
  settleHeld(settlement: Settlement): void {
    this.combination?.settleHeld(settlement);
    const followed = this.followed;
    if (followed !== null) {
      settleSource(followed, settlement);
    }
  }
}

function subscribeToStage<R>(this: Observable<R>, subscriber: Subscriber<R>): TeardownLogic {
  return (this as Stage<R>).connect(subscriber);
}

/**
 * Evaluates every source in order. Returns the values synchronously when
 * every source does, and a promise of them otherwise.
 */
function evaluateAll(
  sources: readonly SourceInput<unknown>[],
  stages: Stages,
  values: MaybePromise<unknown>[],
): MaybePromise<readonly unknown[]> {
  let pending = false;
  for (let i = 0; i < sources.length; i++) {
    try {
      values[i] = stages.evaluate(sources[i]);
    } catch (error) {
      values[i] = THREW;
      // The earlier evaluations are abandoned; their rejections are handled here.
      for (let j = 0; j < i; j++) {
        const value = values[j];
        if (isPromiseLike(value)) {
          value.then(undefined, ignore);
        }
      }
      throw error;
    }
    pending ||= isPromiseLike(values[i]);
  }
  return pending ? Promise.all(values) : values;
}

function ignore(): void {}

/** The evaluation of `source`, or {@link THREW} when it throws. */
function evaluationOf(source: ExpressionSource<unknown>): MaybePromise<unknown> {
  try {
    return source.evaluate();
  } catch {
    return THREW;
  }
}

/** Marks a source evaluation that threw. */
const THREW: unique symbol = Symbol('threw');
