import { combineLatest, ReplaySubject, type Observable, type OperatorFunction } from 'rxjs';
import type { ExpressionEnvironment } from '../../runtime/expressions/expression_environment.ts';
import {
  ExpressionInstance,
  type ExpressionInstanceClass,
} from '../../runtime/expressions/expression_instance.ts';
import {
  ExpressionSlot,
  type ExpressionSlotValue,
} from '../../runtime/expressions/expression_slot.ts';
import { Stages } from '../../runtime/expressions/stages.ts';
import { abortableShareReplay } from '../../util/abortable_share_replay.ts';
import { shallowEqual } from '../../util/shallow_equal.ts';

/** The parts of a {@link pipedExpression} input. */
export interface PipedInput<TProps> {
  /** The value the expression transforms, evaluated in one slot. */
  from: ExpressionSlotValue<unknown>;
  /** The parameters of the transformation. */
  props: TProps;
}

/** How a {@link pipedExpression} reads its input. */
interface PipedExpressionInputOptions<TInput, TProps> {
  /**
   * Splits an input into its source and parameters. It may throw to reject
   * the input.
   */
  read(input: TInput): PipedInput<TProps>;
  /**
   * Whether `next` holds the same parameters as `previous`. Defaults to
   * {@link shallowEqual}.
   */
  sameProps?(previous: TProps, next: TProps): boolean;
}

/**
 * How a {@link pipedExpression} transforms its source: a `project` function of
 * the latest parameters and value, which the instance evaluates once or as a
 * stream, or a stream `operator`.
 */
export type PipedExpressionOptions<TInput, TProps, TOutput> = PipedExpressionInputOptions<
  TInput,
  TProps
> &
  (
    | {
        /** The output for the latest parameters and value of `from`. */
        project(props: TProps, value: unknown): TOutput;
      }
    | {
        /**
         * The operator from the latest `[props, value]` pair to the output,
         * built once per instance. A pair is emitted when the parameters
         * change and for each value of `from`. `evaluate()` takes the first
         * value of the output.
         */
        operator(env: ExpressionEnvironment): OperatorFunction<[TProps, unknown], TOutput>;
      }
  );

/**
 * Returns an instance class that evaluates the `from` part of its input in an
 * {@link ExpressionSlot} and transforms its values with the parameters of the
 * input. A changed `from` reuses the slot's instance by type. Changed
 * parameters re-run the transformation on the latest value without
 * subscribing `from` again.
 */
export function pipedExpression<TInput, TProps, TOutput>(
  options: PipedExpressionOptions<TInput, TProps, TOutput>,
): ExpressionInstanceClass<TInput, TOutput> {
  const sameProps = options.sameProps ?? shallowEqual;
  return class PipedExpression extends ExpressionInstance<TInput, TOutput> {
    readonly output$: Observable<TOutput>;
    private readonly from: ExpressionSlot<unknown>;
    private readonly props$ = new ReplaySubject<TProps>(1);
    private readonly stages: Stages;
    private input: TInput | null = null;
    private props: TProps | null = null;

    constructor(env: ExpressionEnvironment) {
      super(env);
      this.from = new ExpressionSlot<unknown>(env);
      this.stages = new Stages(env);
      this.output$ =
        'project' in options
          ? this.stages.map(
              [this.props$, this.from],
              (props, value) => options.project(props, value),
              { share: 'replay' },
            )
          : combineLatest([this.props$, this.from.output$]).pipe(
              options.operator(env),
              abortableShareReplay(),
            );
    }

    next(input: TInput): void {
      if (input === this.input) {
        return;
      }
      const { from, props } = options.read(input);
      this.from.set(from);
      if (this.input === null || !sameProps(this.props as TProps, props)) {
        this.props = props;
        this.props$.next(props);
      }
      this.input = input;
    }

    dispose(): void {
      this.from.dispose();
      this.props$.complete();
      this.stages.dispose();
    }
  };
}
