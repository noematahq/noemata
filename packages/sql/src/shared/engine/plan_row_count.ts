import { nodeAccounting } from '../node_accounting.ts';
import {
  rowCountDigits,
  rowCountParameterReason,
  rowCountValue,
} from '../plan/in_memory_row_count.ts';
import { ok, remote, type Result } from '../plan/plan_result.ts';
import type { InMemoryRowCount } from '../plan/query_plan.ts';
import { NO_CURSOR, type Cursor } from './cursor.ts';
import { RowCountRead } from './parameter_reads.ts';
import { isBoundParameter } from './plan_expression.ts';
import type { StatementPlanContext } from './statement_plan_context.ts';

/**
 * Plans the `LIMIT` or `OFFSET` count at `count` as a non-negative safe
 * integer, or as `null` when the count is absent. A literal with a fraction
 * of zeros is its integer ({@link rowCountDigits}). A parameter plans as the
 * execution parameter that supplies it, which `rowCountParameterRefusal`
 * checks for each execution.
 */
export function planRowCount(
  count: Cursor,
  label: 'LIMIT' | 'OFFSET',
  ctx: StatementPlanContext,
): Result<InMemoryRowCount | null> {
  if (count === NO_CURSOR) {
    return ok(null);
  }
  const { reader, parameters } = ctx;
  const form = reader.expressionForm(count);
  if (form === 'literal' && reader.literalKind(count) === 'number') {
    const digits = rowCountDigits(reader.literalText(count));
    if (digits === undefined) {
      return remote(
        'row_count_literal',
        `${label} must be a non-negative integer literal in memory`,
      );
    }
    const value = Number.parseInt(digits, 10);
    return Number.isSafeInteger(value)
      ? ok(value)
      : remote('row_count_range', `${label} literal exceeds the safe-integer range`);
  }
  if (form === 'parameter' && isBoundParameter(ctx, count)) {
    // A value that is not a row count refuses here, before the plan runs.
    const position = reader.parameterPosition(count);
    const value = rowCountValue(parameters.values[position]);
    nodeAccounting?.engine?.recordValueType(
      position,
      value === undefined ? 'no row count' : 'row count',
    );
    if (value === undefined) {
      parameters.read(new RowCountRead(position, -1));
      return remote(
        'row_count_parameter',
        rowCountParameterReason(label, reader.parameterName(count)),
      );
    }
    const index = parameters.index(position, value, 'count');
    parameters.read(new RowCountRead(position, index));
    return ok({ parameter: index });
  }
  return remote(
    'row_count_form',
    `${label} must be a numeric literal or a bound parameter in memory`,
  );
}
