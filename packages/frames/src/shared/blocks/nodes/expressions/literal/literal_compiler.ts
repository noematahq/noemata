import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { constantSource } from '../../../runtime/expressions/expression_source.ts';
import { SwitchedOutput } from '../../../runtime/expressions/switched_output.ts';

/** `@expr/literal`: emits its input unchanged, including input that looks like an expression. */
class LiteralExpression extends ExpressionInstance<unknown, unknown> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  private input: unknown = undefined;
  private hasInput = false;

  next(input: unknown): void {
    if (this.hasInput && input === this.input) {
      return;
    }
    this.input = input;
    this.hasInput = true;
    this.output$.next(constantSource(input));
  }

  dispose(): void {
    this.output$.complete();
  }
}

export default LiteralExpression;
