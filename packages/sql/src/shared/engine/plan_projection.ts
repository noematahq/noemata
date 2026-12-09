import { NAME } from '../plan/plan_code.ts';
import { SELECT_EXPRESSION, unsupportedItem } from '../plan/plan_refusals.ts';
import { ok, remote, remoteFor, type Result } from '../plan/plan_result.ts';
import {
  lastPart,
  type PlanExpr,
  type UntypedProjectionItem,
  type UntypedWindowColumn,
} from '../plan/untyped_plan.ts';
import { NO_CURSOR, type Cursor } from './cursor.ts';
import type { PlanArrayJoin } from './plan_array_join.ts';
import { createExpressionPlanner, isBoundParameter } from './plan_expression.ts';
import { planWindowColumn } from './plan_window.ts';
import { answerName, nestedPathRefusal, type SelectScope } from './select_scope.ts';
import type { StatementPlanContext } from './statement_plan_context.ts';

/** The projection item `*`, which the typer expands to every source column. */
const STAR: UntypedProjectionItem = { star: null };

/**
 * Plans the select list at `items` as columns and aliased scalar
 * expressions, or returns `null` for a bare star. When `join` is true, the
 * SELECT reads a join and a star does not expand to the join's columns. An
 * array join call reads an element of the SELECT's `arrayJoin`.
 */
export function planProjectionList(
  items: Cursor,
  join: boolean,
  ctx: StatementPlanContext,
  scope: SelectScope,
  arrayJoin: PlanArrayJoin,
): Result<readonly UntypedProjectionItem[] | null> {
  const { reader } = ctx;
  const count = reader.length(items);
  if (count === 0) {
    return remote('empty_projection', 'SELECT has no projection');
  }
  // `*` mixed with other items expands to every source column in the
  // source's order, the shape `SELECT *, row_number() OVER (...) AS n` uses.
  // A qualified star or a joined source has no uniform expansion, so both
  // stay remote.
  const planned: UntypedProjectionItem[] = [];
  for (let index = 0; index < count; index++) {
    const item = reader.element(items, index);
    const form = reader.itemForm(item);
    if (form === 'star' || form === 'qualified_star') {
      if (join) {
        return remote('join_star_projection', 'JOIN projections require explicit columns');
      }
      if (form === 'qualified_star') {
        return remote('qualified_star', 'a `<table>.*` qualified star is not supported in memory');
      }
      if (count === 1) {
        return ok(null);
      }
      planned.push(STAR);
      continue;
    }
    if (form === 'other') {
      return remote(
        'projection_item',
        'a select item the dialect cannot read is not supported in memory',
      );
    }
    const alias = reader.itemAlias(item);
    // Only this item's own alias is hidden while its expression is planned.
    const result = planItem(
      reader.itemExpression(item),
      alias ?? null,
      ctx,
      scope,
      alias === undefined ? NO_CURSOR : item,
      arrayJoin,
    );
    if ('remote' in result) {
      return result;
    }
    planned.push(result.ok);
  }
  return ok(planned);
}

function planItem(
  expression: Cursor,
  alias: string | null,
  ctx: StatementPlanContext,
  scope: SelectScope,
  hidden: Cursor,
  arrayJoin: PlanArrayJoin,
): Result<UntypedProjectionItem> {
  const { reader, code } = ctx;
  const form = reader.expressionForm(expression);
  if (form === 'window') {
    if (alias === null) {
      return remote('window_alias', 'a window projection item requires an explicit output alias');
    }
    const window = planWindowColumn(expression, ctx, scope, hidden, arrayJoin);
    return 'remote' in window ? window : ok({ window: { output: alias, column: window.ok } });
  }
  const aliased = alias !== null;
  if (form === 'identifier') {
    const identifier = reader.identifier(expression);
    const nested = nestedPathRefusal(identifier);
    if (nested !== undefined) {
      return nested;
    }
    const answer = answerName(reader, identifier, scope, hidden);
    if (!('binding' in answer)) {
      const output = alias ?? lastPart(identifier);
      return ok({ name: { expression: code.name(identifier, answer.reads), output, aliased } });
    }
    alias ??= answer.binding.name;
  }
  // A window function nested inside the expression is lifted into a hidden
  // window column, and the expression reads that column. The window
  // planner's refusal is kept as the item's reason.
  const windows: UntypedWindowColumn[] = [];
  let refusal: Result<never> | undefined;
  const element = arrayJoin.resolver(hidden);
  const lift = (operand: Cursor): PlanExpr | undefined => {
    if (reader.expressionForm(operand) !== 'window') {
      return element(operand);
    }
    const window = planWindowColumn(operand, ctx, scope, hidden, arrayJoin);
    if ('remote' in window) {
      refusal ??= window;
      return undefined;
    }
    return code.window(windows.push(window.ok) - 1);
  };
  const knownRefusals = ctx.refusals.size;
  const planned = createExpressionPlanner(ctx, scope, hidden, lift)(expression);
  // A parameter without a value is named as the placeholder it stays.
  const kind =
    form === 'parameter' &&
    !isBoundParameter(ctx, expression) &&
    reader.parameterType(expression) !== undefined
      ? 'placeholder'
      : reader.expressionLabel(expression);
  const call = reader.callName(expression);
  if (planned !== undefined && alias !== null) {
    if (form === 'identifier' && code.kind(planned) === NAME) {
      // A binding read is projected as a name, which the typer reads as the
      // binding's value or the source column that replaces it.
      return ok({ name: { expression: planned, output: alias, aliased } });
    }
    return ok({ computed: { output: alias, expression: planned, windows, kind, call } });
  }
  if (refusal !== undefined) {
    return refusal;
  }
  // Use a generic SELECT reason when the dialect supplied a refusal keyword.
  return remoteFor(
    ctx.refusals.size > knownRefusals ? SELECT_EXPRESSION : unsupportedItem(kind, call),
  );
}
