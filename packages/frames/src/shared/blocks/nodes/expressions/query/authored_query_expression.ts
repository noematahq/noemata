import type { Observable } from 'rxjs';
import type { Table } from '@noemata/table/table.ts';
import type { AnyQueryInputValue } from '@noemata/frames-schema/blocks/nodes/expressions/query/any_query_expression.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { AuthoredQueryRun } from './authored_query_run.ts';
import type { QueryExpressionType } from './lower_query_expression.ts';

/** Marks an instance that has not received an input. */
const UNSET: unique symbol = Symbol('unset');

/**
 * Executes the query expression `{ [type]: input }` through the query definition
 * node that the document holding `input` built, and adds time and column
 * presentation metadata to its result. `TInput` is the tag's input, which
 * a subclass normalizes to its standalone form.
 */
export abstract class AuthoredQueryExpression<TInput> extends ExpressionInstance<TInput, Table> {
  readonly output$: Observable<Table>;
  private readonly run: AuthoredQueryRun<QueryExpressionType>;
  private input: TInput | typeof UNSET = UNSET;

  constructor(env: ExpressionEnvironment, type: QueryExpressionType) {
    super(env);
    this.run = new AuthoredQueryRun(env, type);
    this.output$ = this.run.output$;
  }

  next(input: TInput): void {
    if (input === this.input) {
      return;
    }
    this.run.set(this.normalize(input));
    this.input = input;
  }

  dispose(): void {
    this.run.dispose();
  }

  /** The standalone input of the tag, with an operator invocation's relation folded in. */
  protected abstract normalize(input: TInput): AnyQueryInputValue;
}
