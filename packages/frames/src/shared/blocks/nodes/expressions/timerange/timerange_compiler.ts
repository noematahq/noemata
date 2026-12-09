import { defer, of } from 'rxjs';
import type { RelativeTimerange } from '@noemata/std/timerange/timerange_types.ts';
import { resolveRelativeTimerange } from '@noemata/std/timerange/timerange_utils.ts';
import type { ExprTimerangeInput } from '@noemata/frames-schema/blocks/nodes/expressions/timerange/timerange_schema.ts';
import { peekContext } from '../../../runtime/context/peek_context.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { SwitchedOutput } from '../../../runtime/expressions/switched_output.ts';
import { TimerangeEvaluationContext } from '../../../runtime/timerange_context.ts';

/**
 * `@expr/timerange`.
 *
 * Produces a `RelativeTimerange` resolved against the scope's
 * `TimerangeEvaluation` instant when the output is subscribed. The output emits
 * one value synchronously, so the expression can serve as a `@expr/state`
 * default. An input with the same `from`, `to`, `label`, and `comparison`
 * keeps the output's source.
 */
class TimerangeExpression extends ExpressionInstance<ExprTimerangeInput, RelativeTimerange> {
  readonly output$ = new SwitchedOutput<RelativeTimerange>(this.env.owner);
  private input: ExprTimerangeInput | null = null;

  next(input: ExprTimerangeInput): void {
    const previous = this.input;
    if (
      previous !== null &&
      previous.from === input.from &&
      previous.to === input.to &&
      previous.label === input.label &&
      previous.comparison === input.comparison
    ) {
      this.input = input;
      return;
    }
    this.input = input;
    const context = this.env.context;
    this.output$.next(
      defer(() => {
        // Always present: the engine root seeds one.
        const evaluation = peekContext(context, TimerangeEvaluationContext)!;
        const timerange: RelativeTimerange = {
          ...resolveRelativeTimerange(input.from, input.to ?? 'now', evaluation.now),
          ...(input.label !== undefined ? { label: input.label } : {}),
          ...(input.comparison !== undefined ? { comparison: input.comparison } : {}),
        };
        return of(timerange);
      }),
    );
  }

  dispose(): void {
    this.output$.complete();
  }
}

export default TimerangeExpression;
