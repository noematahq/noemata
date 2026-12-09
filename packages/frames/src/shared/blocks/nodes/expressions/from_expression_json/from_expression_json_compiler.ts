import isEqual from 'lodash-es/isEqual.js';
import { distinctUntilChanged, map, of, switchMap, type Observable } from 'rxjs';
import { isExpression, type AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { ExprFromExpressionJSONInput } from '@noemata/frames-schema/blocks/nodes/expressions/from_expression_json/from_expression_json_schema.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../../runtime/expressions/expression_slot.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { valueFromJSON } from '../../value_from_json.ts';
import { InvalidExpressionJSONError } from './from_expression_json_errors.ts';

/**
 * The expression that `value` holds, given directly or as JSON text. `null`
 * and `undefined` hold none. Throws {@link InvalidExpressionJSONError} for any
 * other value.
 */
export function expressionFromJSON(value: unknown): AbstractExpression | null {
  return valueFromJSON(
    value,
    isExpression,
    (options) => new InvalidExpressionJSONError(value, options),
  );
}

/**
 * `@expr/from_expression_json` parses the source value as an expression and
 * evaluates it in the instance's context. Equal source values keep the
 * current expression; a new expression of the same type updates its input,
 * while a different type replaces the expression. A `null` source emits
 * `null`.
 */
class FromExpressionJSONExpression extends ExpressionInstance<
  ExprFromExpressionJSONInput,
  unknown
> {
  readonly output$: Observable<unknown>;
  private readonly source: ExpressionSlot<unknown>;
  private readonly expression: ExpressionSlot<unknown>;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.source = new ExpressionSlot<unknown>(env);
    this.expression = new ExpressionSlot<unknown>(env);
    this.output$ = this.source.output$.pipe(
      // Skip repeated source values before parsing, then skip equal parsed
      // expressions even when the source emits a new object.
      distinctUntilChanged(),
      map(expressionFromJSON),
      distinctUntilChanged(isEqual),
      switchMap((expression) => {
        if (expression === null) {
          return of(null);
        }
        this.expression.set(expression);
        return this.expression.output$;
      }),
      abortableShareReplay(),
    );
  }

  next(input: ExprFromExpressionJSONInput): void {
    this.source.set(input);
  }

  dispose(): void {
    this.source.dispose();
    this.expression.dispose();
  }
}

export default FromExpressionJSONExpression;
