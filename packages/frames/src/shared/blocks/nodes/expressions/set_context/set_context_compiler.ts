import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { SwitchedOutput } from '../../../runtime/expressions/switched_output.ts';
import { SetContextOutsideFoldError } from './set_context_errors.ts';

/**
 * `@expr/set_context` is never evaluated as itself: the enclosing fold
 * (`@expr/pipeline`'s rewrite, or the workflow step fold) rewrites it into a
 * scope extension over the rest of the pipeline before the registry is
 * consulted. Evaluating it means the operator sits in a slot that invokes
 * operators generically (a per-column operator, a delegated predicate), where
 * there is no rest of the pipeline to scope, so `next` throws
 * {@link SetContextOutsideFoldError}.
 */
class SetContextExpression extends ExpressionInstance<unknown, never> {
  readonly output$ = new SwitchedOutput<never>(this.env.owner);

  next(): void {
    throw new SetContextOutsideFoldError();
  }

  dispose(): void {
    this.output$.complete();
  }
}

export default SetContextExpression;
