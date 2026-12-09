import { NEVER, type Observable } from 'rxjs';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';

/**
 * `@expr/raw`: the input `Observable`, by identity.
 *
 * `output$` is the latest input by identity. A `BehaviorSubject` therefore
 * stays writable through the bindings that read it. The caller owns the input,
 * so disposal leaves it open.
 */
class RawExpression extends ExpressionInstance<Observable<unknown>, unknown> {
  private input: Observable<unknown> = NEVER;

  get output$(): Observable<unknown> {
    return this.input;
  }

  next(input: Observable<unknown>): void {
    this.input = input;
  }

  dispose(): void {}
}

export default RawExpression;
