import type { Observable } from 'rxjs';
import type { ExpressionEnvironment } from './expression_environment.ts';
import {
  FirstValue,
  isExpressionSource,
  type ExpressionSource,
  type MaybePromise,
} from './expression_source.ts';

/**
 * One evaluated `@expr/*` value, independent of the block runtime.
 *
 * - `next(input)` sets the input. An input identical (`===`) to the previous
 *   one is a no-op. A changed input is diffed against the previous one, and
 *   child instances are reused where their part of the input is unchanged.
 * - `output$` keeps its identity for the life of the instance. Work starts
 *   with its first subscriber and stops when the last one leaves.
 * - `evaluate()` returns the value `output$` would emit first (see
 *   {@link ExpressionSource}). It evaluates `output$` when `output$` is an
 *   {@link ExpressionSource}, such as a `SwitchedOutput` or a stage.
 *   Otherwise it subscribes `output$` until `output$` completes, and keeps the
 *   first value while `output$` keeps its identity.
 * - `dispose()` disposes child instances and completes `output$`.
 *
 * An instance whose `output$` is an rxjs `Subject` is writable: every bridge
 * hands that `Subject` to callers unwrapped.
 *
 * See `packages/dev-docs/content/frames/expression-instances.md`.
 */
export abstract class ExpressionInstance<
  TInput = unknown,
  TOutput = unknown,
> implements ExpressionSource<TOutput> {
  protected readonly env: ExpressionEnvironment;

  constructor(env: ExpressionEnvironment) {
    this.env = env;
  }

  abstract next(input: TInput): void;

  abstract readonly output$: Observable<TOutput>;

  /** The first value of an `output$` that is not an {@link ExpressionSource}. */
  private outputFirst: { output$: Observable<unknown>; first: FirstValue<unknown> } | null = null;

  evaluate(): MaybePromise<TOutput> {
    const output$ = this.output$;
    if (isExpressionSource(output$)) {
      return output$.evaluate();
    }
    if (this.outputFirst === null || this.outputFirst.output$ !== output$) {
      this.outputFirst = { output$, first: FirstValue.subscribe<unknown>(output$, null) };
    }
    return this.outputFirst.first.result() as MaybePromise<TOutput>;
  }

  abstract dispose(): void;
}

/** A class the expression registry constructs with an {@link ExpressionEnvironment}. */
export type ExpressionInstanceClass<TInput = unknown, TOutput = unknown> = new (
  env: ExpressionEnvironment,
) => ExpressionInstance<TInput, TOutput>;
