import { ok, remote, type Result } from '../plan/plan_result.ts';
import type { PlanExpr } from '../plan/untyped_plan.ts';
import { NO_CURSOR, type Cursor } from './cursor.ts';
import { answerName, nestedPathRefusal, type SelectScope } from './select_scope.ts';
import type { StatementPlanContext } from './statement_plan_context.ts';

/**
 * The `ORDER BY` items at `sorts` as names, which the typer reads as output
 * names first, as ClickHouse and standard SQL do, and then in the select's
 * scope. An item must be a plain name with no `NULLS FIRST/LAST`.
 */
export function planOrderBy(
  sorts: Cursor,
  ctx: StatementPlanContext,
  scope: SelectScope,
): Result<readonly { name: PlanExpr; desc: boolean }[]> {
  const { reader, code } = ctx;
  const items: { name: PlanExpr; desc: boolean }[] = [];
  for (let index = 0, length = reader.length(sorts); index < length; index++) {
    const sort = reader.element(sorts, index);
    if (reader.sortNulls(sort)) {
      return remote('order_by_nulls', 'ORDER BY ... NULLS FIRST/LAST is not supported in memory');
    }
    const expression = reader.sortExpression(sort);
    if (reader.expressionForm(expression) !== 'identifier') {
      return remote('order_by_expression', 'ORDER BY items must be plain column references');
    }
    const identifier = reader.identifier(expression);
    const nested = nestedPathRefusal(identifier);
    if (nested !== undefined) {
      return nested;
    }
    const answer = answerName(reader, identifier, scope, NO_CURSOR);
    items.push({
      name: code.name(
        identifier,
        'binding' in answer
          ? { binding: { body: null, column_first: answer.binding.column_first } }
          : answer.reads,
      ),
      desc: reader.sortDescending(sort),
    });
  }
  return ok(items);
}
