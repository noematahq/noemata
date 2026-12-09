import type { RemoteReason } from './plan_result.ts';
import type { InMemoryLiteral, InMemoryRowCount } from './query_plan.ts';
import { untypedSelect, type UntypedQuery, type UntypedSource } from './untyped_plan.ts';

/** The reason for refusing a `LIMIT` or `OFFSET` parameter, named `name` when the statement names it. */
export function rowCountParameterReason(label: string, name: string | undefined): string {
  return `${label} parameter${name === undefined ? '' : ` "${name}"`} did not resolve to a non-negative integer`;
}

const INTEGER_TEXT = /^(\d+)(?:\.0*)?$/;

/**
 * The digits of number text that writes an integer, with or without a
 * fraction of zeros (`2`, `2.`, `2.0`). `undefined` for other text: a row
 * count with another fraction or an exponent is left to the database.
 */
export function rowCountDigits(text: string): string | undefined {
  return INTEGER_TEXT.exec(text)?.[1];
}

/**
 * A parameter value as a row count: number text that writes an integer
 * ({@link rowCountDigits}), a non-negative safe integer, or a bigint in
 * that range. `undefined` for any other value.
 */
export function rowCountValue(value: unknown): number | undefined {
  const digits = typeof value === 'string' ? rowCountDigits(value) : undefined;
  if (digits !== undefined) {
    const parsed = Number.parseInt(digits, 10);
    if (Number.isSafeInteger(parsed)) {
      return parsed;
    }
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return value;
  }
  if (typeof value === 'bigint' && value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER)) {
    return Number(value);
  }
  return undefined;
}

/**
 * The reason an execution of `plan` with `parameters` runs in the database:
 * a `LIMIT` or `OFFSET` execution parameter whose value is not a row count
 * (see {@link rowCountValue}). `null` when every such value is one.
 */
export function rowCountParameterRefusal(
  query: UntypedQuery,
  parameters: readonly InMemoryLiteral[],
): RemoteReason | null {
  const { source, slice } = untypedSelect(query);
  return (
    sourceRowCountRefusal(source, parameters) ??
    (slice === null
      ? null
      : (countRefusal('LIMIT', slice.limit, parameters) ??
        countRefusal('OFFSET', slice.offset, parameters)))
  );
}

function countRefusal(
  label: 'LIMIT' | 'OFFSET',
  count: InMemoryRowCount | null,
  parameters: readonly InMemoryLiteral[],
): RemoteReason | null {
  return count === null ||
    typeof count === 'number' ||
    rowCountValue(parameters[count.parameter]) !== undefined
    ? null
    : { keyword: 'row_count_parameter', reason: rowCountParameterReason(label, undefined) };
}

function sourceRowCountRefusal(
  source: UntypedSource,
  parameters: readonly InMemoryLiteral[],
): RemoteReason | null {
  if ('subquery' in source) {
    return rowCountParameterRefusal(source.subquery.query, parameters);
  }
  if ('join' in source) {
    return (
      sourceRowCountRefusal(source.join.left, parameters) ??
      sourceRowCountRefusal(source.join.right, parameters)
    );
  }
  if ('union_all' in source) {
    for (const arm of source.union_all.arms) {
      const refusal = rowCountParameterRefusal(arm, parameters);
      if (refusal !== null) {
        return refusal;
      }
    }
  }
  return null;
}
