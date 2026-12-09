import {
  WINDOW_FUNCTION,
  WINDOW_ORDER_EXPRESSION,
  WINDOW_PARTITION_EXPRESSION,
} from '../plan/plan_refusals.ts';
import { ok, remote, remoteFor, type Result } from '../plan/plan_result.ts';
import type { PlanExpr, UntypedWindowColumn } from '../plan/untyped_plan.ts';
import { NO_CURSOR, type Cursor } from './cursor.ts';
import type { PlanArrayJoin } from './plan_array_join.ts';
import { createExpressionPlanner } from './plan_expression.ts';
import type { SelectScope } from './select_scope.ts';
import type { StatementPlanContext } from './statement_plan_context.ts';

/**
 * Plans the window call at `expression` as an {@link UntypedWindowColumn}.
 * The reader names the executor's operation of the call and its operand
 * (`StatementReader.windowOperation`); a call without one refuses, and so
 * does a call whose operand does not plan. `PARTITION BY` and `ORDER BY` items
 * may be scalar expressions that plan through the dialect, but not window
 * functions themselves. Named windows, existing-window references and custom
 * frames refuse. `hidden` is the aliased select item that holds the window
 * (see `createExpressionPlanner`). An array join call reads an element of
 * the SELECT's `arrayJoin`.
 */
export function planWindowColumn(
  expression: Cursor,
  ctx: StatementPlanContext,
  scope: SelectScope,
  hidden: Cursor,
  arrayJoin: PlanArrayJoin,
): Result<UntypedWindowColumn> {
  const { reader } = ctx;
  if (reader.expressionForm(expression) !== 'window') {
    return remote('non_window_expression', 'window planner called with a non-window expression');
  }
  const form = reader.windowForm(expression);
  if (form === 'named') {
    return remote('named_window', 'a named window is not supported in memory');
  }
  if (form === 'existing') {
    return remote('existing_window', 'an EXISTING WINDOW reference is not supported in memory');
  }
  if (form === 'framed') {
    return remote('window_frame', 'a custom window frame is not supported in memory');
  }
  const plan = createExpressionPlanner(ctx, scope, hidden, arrayJoin.resolver(hidden));
  const op = reader.windowOperation(expression);
  if (op === undefined) {
    return remoteFor(WINDOW_FUNCTION);
  }
  const operand = reader.windowOperand(expression);
  // Without a planned operand the window has no rule for what to read.
  const argument = operand === NO_CURSOR ? null : plan(operand);
  if (argument === undefined) {
    return remoteFor(WINDOW_FUNCTION);
  }
  const partitions = reader.windowPartition(expression);
  const partition: PlanExpr[] = [];
  for (let index = 0, length = reader.length(partitions); index < length; index++) {
    const result = plan(reader.element(partitions, index));
    if (result === undefined) {
      return remoteFor(WINDOW_PARTITION_EXPRESSION);
    }
    partition.push(result);
  }
  const sorts = reader.windowOrder(expression);
  const order: { expression: PlanExpr; desc: boolean }[] = [];
  for (let index = 0, length = reader.length(sorts); index < length; index++) {
    const sort = reader.element(sorts, index);
    if (reader.sortNulls(sort)) {
      // A custom NULLS FIRST / NULLS LAST refuses so an author's explicit
      // choice does not go silently ignored.
      return remote('window_nulls', 'a NULLS FIRST/LAST modifier is not supported in memory');
    }
    const result = plan(reader.sortExpression(sort));
    if (result === undefined) {
      return remoteFor(WINDOW_ORDER_EXPRESSION);
    }
    order.push({ expression: result, desc: reader.sortDescending(sort) });
  }
  if ('row_number' in op && order.length === 0) {
    return remote('row_number_order', 'row_number() requires an ORDER BY in the window');
  }
  return ok({ op, argument, partition_by: partition, order_by: order });
}
