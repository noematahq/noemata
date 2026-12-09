import { EMPTY } from 'rxjs';
import { ExpressionInstance } from '../../runtime/expressions/expression_instance.ts';
import { SwitchedOutput } from '../../runtime/expressions/switched_output.ts';

/** An expression type that follows a source that completes without a value. */
export class EmptyExpression extends ExpressionInstance {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);

  next(): void {
    this.output$.next(EMPTY);
  }

  dispose(): void {
    this.output$.complete();
  }
}
