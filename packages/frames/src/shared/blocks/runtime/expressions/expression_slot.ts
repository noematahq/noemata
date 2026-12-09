import type { Observable } from 'rxjs';
import {
  isExpression,
  parseExpression,
  type AbstractExpression,
  type BindableInput,
} from '@noemata/frames-schema/blocks/expression.ts';
import { ExpressionError } from '../engine_errors.ts';
import type { ExpressionEnvironment } from './expression_environment.ts';
import { ExpressionInstance } from './expression_instance.ts';
import {
  constantSource,
  isPromiseLike,
  type ExpressionSource,
  type MaybePromise,
} from './expression_source.ts';
import { SwitchedOutput } from './switched_output.ts';

/**
 * A value an {@link ExpressionSlot} evaluates: a literal, an authored
 * expression, or an instance the slot follows without owning it.
 */
export type ExpressionSlotValue<T> =
  AbstractExpression | BindableInput<T> | ExpressionInstance<unknown, T>;

/** Marks a slot that has not received a value. */
const UNSET: unique symbol = Symbol('unset');

/**
 * The evaluated output of one authored value.
 *
 * - {@link set} with the previous value is a no-op. A literal emits the
 *   literal. An authored expression of the current instance's type is passed
 *   to that instance with `next(input)`; another type disposes the instance
 *   and creates one with `env.create(type)`. An {@link ExpressionInstance} is
 *   followed and is not disposed by the slot.
 * - {@link replace} creates a fresh instance for any value that differs from
 *   the previous one, so instance state does not carry over to it.
 * - `output$` keeps its identity for the life of the slot. Errors of the
 *   instance reach subscribers as `ExpressionError.attribute(expression, error)`.
 * - {@link set} with an authored expression runs the instance's `next` in a
 *   {@link SwitchedOutput.update} of `output$`, inside a run of the
 *   environment's `UpdateBatch`. The instance's environment has `output$` as
 *   its owner, and `output$` is owned by the owner of the environment the
 *   slot was created with.
 */
export class ExpressionSlot<T = unknown> {
  readonly output$: SlotOutput<T>;
  private readonly env: ExpressionEnvironment;
  private value: ExpressionSlotValue<T> | typeof UNSET = UNSET;
  /** The instance the slot created and owns, or `null` when it follows a literal or a passed instance. */
  private instance: ExpressionInstance<unknown, T> | null = null;
  private type: string | null = null;

  constructor(env: ExpressionEnvironment) {
    this.env = env;
    this.output$ = new SlotOutput<T>(env.owner);
  }

  /**
   * The observable `output$` follows: the owned or passed instance's
   * `output$`, or the literal's observable. `null` before the first value.
   * Callers that write through an `@expr/state` `Subject` read it here.
   */
  get current$(): Observable<T> | null {
    return this.output$.current$;
  }

  /**
   * Evaluates `value`, reusing the owned instance when `value` is an authored
   * expression of its type.
   *
   * @throws ExpressionError when the instance throws while receiving its input.
   */
  set(value: ExpressionSlotValue<T>): void {
    if (value === this.value) {
      return;
    }
    this.value = value;
    if (value instanceof ExpressionInstance || !isExpression(value)) {
      this.release();
      this.output$.expression = null;
      this.output$.next(value instanceof ExpressionInstance ? value : constantSource(value as T));
      return;
    }
    const { type, input } = parseExpression(value);
    this.output$.expression = value;
    try {
      // The batch flushes before `update` delivers, so the delivered value is
      // computed from the new inputs only.
      this.output$.update(() =>
        this.env.batch.run(() => {
          let instance = this.instance;
          if (instance === null || this.type !== type) {
            this.release();
            instance = this.env.withOwner(this.output$).create(type) as ExpressionInstance<
              unknown,
              T
            >;
            this.instance = instance;
            this.type = type;
          }
          instance.next(input);
          this.output$.next(instance);
        }),
      );
    } catch (error) {
      // Unset, so setting the same value again retries it.
      this.value = UNSET;
      throw ExpressionError.attribute(value, error);
    }
  }

  /** The current value, read once. */
  evaluate(): MaybePromise<T> {
    return this.output$.evaluate();
  }

  /** Evaluates `value` with a fresh instance unless `value` is the previous value. */
  replace(value: ExpressionSlotValue<T>): void {
    if (value === this.value) {
      return;
    }
    this.release();
    this.set(value);
  }

  /** Disposes the owned instance and completes `output$`. */
  dispose(): void {
    this.release();
    this.value = UNSET;
    this.output$.complete();
  }

  private release(): void {
    this.instance?.dispose();
    this.instance = null;
    this.type = null;
  }
}

/** The output of an {@link ExpressionSlot}; attributes source errors to the slot's expression. */
class SlotOutput<T> extends SwitchedOutput<T> {
  /** The authored expression the current source evaluates, or `null` for a literal or a passed instance. */
  expression: AbstractExpression | null = null;

  protected override deliveredError(error: unknown): unknown {
    return this.expression === null ? error : ExpressionError.attribute(this.expression, error);
  }

  /** The pending evaluation of the current source, and the same promise with attributed errors. */
  private attributed: { from: PromiseLike<T>; to: Promise<T> } | null = null;

  protected override evaluateFollowed(source: ExpressionSource<T>): MaybePromise<T> {
    const expression = this.expression;
    if (expression === null) {
      return source.evaluate();
    }
    let result: MaybePromise<T>;
    try {
      result = source.evaluate();
    } catch (error) {
      throw ExpressionError.attribute(expression, error);
    }
    if (!isPromiseLike(result)) {
      return result;
    }
    let attributed = this.attributed;
    if (attributed?.from !== result) {
      const pending = result as PromiseLike<T>;
      attributed = {
        from: pending,
        to: Promise.resolve(pending).then(undefined, (error: unknown) => {
          throw ExpressionError.attribute(expression, error);
        }),
      };
      this.attributed = attributed;
    }
    return attributed.to;
  }
}

export type { SlotOutput };
