import { remote, type Result } from '../plan/plan_result.ts';
import type { PlanExpr } from '../plan/untyped_plan.ts';
import { NO_CURSOR, type Cursor } from './cursor.ts';
import { createExpressionPlanner } from './plan_expression.ts';
import type { SelectScope } from './select_scope.ts';
import type { StatementPlanContext } from './statement_plan_context.ts';
import type { PlanExpressionRead } from './statement_reader.ts';

/**
 * Plans the shared array operand for calls that expand each input row once
 * per array element. Every supported call in a SELECT must use the same
 * array, which is planned over the source rows. A call with another array
 * stays unplanned, and {@link checked} refuses the SELECT with
 * `array_join_arrays` because the executor does not expand rows by multiple
 * arrays.
 */
export class PlanArrayJoin {
  readonly #ctx: StatementPlanContext;
  readonly #scope: SelectScope;
  #array: PlanExpr | null = null;
  /** Whether a call in the SELECT uses an array other than {@link array}. */
  #conflict = false;

  constructor(ctx: StatementPlanContext, scope: SelectScope) {
    this.#ctx = ctx;
    this.#scope = scope;
  }

  /** The array operand of the select's calls, or `null` when the select has none. */
  get array(): PlanExpr | null {
    return this.#array;
  }

  /**
   * Returns a resolver for `createExpressionPlanner`. The resolver plans an
   * array join call as a read of its element and records the first supported
   * array operand for the SELECT. It plans the operand in the context of the
   * SELECT item `hidden` that contains the call. It returns `undefined` for
   * other expressions, unsupported operands, and calls that use a different
   * array.
   */
  resolver(hidden: Cursor): PlanExpressionRead {
    const ctx = this.#ctx;
    const { reader, code } = ctx;
    let plan: PlanExpressionRead | undefined;
    return (expression) => {
      const operand = reader.arrayJoinArray(expression);
      if (operand === NO_CURSOR) {
        return undefined;
      }
      plan ??= createExpressionPlanner(ctx, this.#scope, hidden);
      const array = plan(operand);
      if (array === undefined) {
        return undefined;
      }
      if (this.#array === null) {
        this.#array = array;
      } else if (!code.same(this.#array, array)) {
        this.#conflict = true;
        return undefined;
      }
      return code.arrayJoin();
    };
  }

  /**
   * Returns `result`, or the `array_join_arrays` refusal when calls in the
   * SELECT use different arrays and planning already refused the SELECT.
   */
  checked<T>(result: Result<T>): Result<T> {
    return this.#conflict && 'remote' in result
      ? remote(
          'array_join_arrays',
          'arrayJoin calls over different arrays in one SELECT are not supported in memory',
        )
      : result;
  }
}
