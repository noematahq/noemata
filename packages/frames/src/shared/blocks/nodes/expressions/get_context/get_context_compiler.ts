import type { ExprGetContextInput } from '@noemata/frames-schema/blocks/nodes/expressions/get_context/get_context_schema.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { SwitchedOutput } from '../../../runtime/expressions/switched_output.ts';

/**
 * `@expr/get_context`: the value stream the context keeps for a key
 * (`ReadableContext.value$`). It emits when the entry's value changes
 * and when its source is replaced.
 */
class GetContextExpression extends ExpressionInstance<ExprGetContextInput, unknown> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  private key: ExprGetContextInput | null = null;

  next(key: ExprGetContextInput): void {
    if (key === this.key) {
      return;
    }
    this.output$.next(this.env.context.value$(key));
    this.key = key;
  }

  dispose(): void {
    this.output$.complete();
  }
}

export default GetContextExpression;
