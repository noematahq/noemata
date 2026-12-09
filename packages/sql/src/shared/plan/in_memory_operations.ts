import type { InMemoryAggregateOp, InMemoryOp } from './in_memory_type_rules.ts';

const NO_OPTIONS = {} as const;

/** The `not` operation. */
export const NOT: InMemoryOp = { not: NO_OPTIONS };
/** The `coalesce` operation. */
export const COALESCE: InMemoryOp = { coalesce: NO_OPTIONS };
/** The `case` operation whose operands start with the simple CASE operand. */
export const SIMPLE_CASE: InMemoryOp = { case: { simple: true } };
/** The `case` operation of a searched CASE. */
export const SEARCHED_CASE: InMemoryOp = { case: { simple: false } };
const IS_NULL: InMemoryOp = { is_null: { negated: false } };
const IS_NOT_NULL: InMemoryOp = { is_null: { negated: true } };

/** The `is_null` operation, negated for `IS NOT NULL`. */
export function isNullOperation(negated: boolean | undefined): InMemoryOp {
  return negated ? IS_NOT_NULL : IS_NULL;
}

/** The comparison and boolean operations, by the name of the binary operator that spells each. */
export const BINARY_OPERATIONS = {
  and: { and: NO_OPTIONS },
  or: { or: NO_OPTIONS },
  equal: { compare: { operator: 'equal' } },
  not_equal: { compare: { operator: 'not_equal' } },
  less_than: { compare: { operator: 'less_than' } },
  less_than_or_equal: { compare: { operator: 'less_than_or_equal' } },
  greater_than: { compare: { operator: 'greater_than' } },
  greater_than_or_equal: { compare: { operator: 'greater_than_or_equal' } },
  is_distinct_from: { compare: { operator: 'distinct' } },
  is_not_distinct_from: { compare: { operator: 'not_distinct' } },
} as const satisfies Record<string, InMemoryOp>;

const ANY: InMemoryAggregateOp = { any: NO_OPTIONS };
const SUM: InMemoryAggregateOp = { sum: NO_OPTIONS };
const MAX: InMemoryAggregateOp = { max: NO_OPTIONS };
const MIN: InMemoryAggregateOp = { min: NO_OPTIONS };
const COUNT: InMemoryAggregateOp = { count: { distinct: false } };
const COUNT_DISTINCT: InMemoryAggregateOp = { count: { distinct: true } };
const COUNT_ROWS: InMemoryAggregateOp = { count_rows: NO_OPTIONS };
const SINGLE_ARGUMENT: Readonly<Record<string, InMemoryAggregateOp>> = {
  any: ANY,
  sum: SUM,
  max: MAX,
  min: MIN,
};

/**
 * The kernel of an aggregate call to `name`, compared without case, by its
 * argument form: over `*` (`star`), with a `DISTINCT` or `ALL` quantifier,
 * and with `count` argument expressions. `undefined` for an unsupported
 * call. A kernel other than `count_rows` reads one argument.
 */
export function aggregateKernel(
  name: string,
  star: boolean,
  quantifier: 'distinct' | 'all' | null,
  count: number,
): InMemoryAggregateOp | undefined {
  const lower = name.toLowerCase();
  if (lower === 'count') {
    if (star) {
      return COUNT_ROWS;
    }
    if (quantifier === 'all' || count !== 1) {
      return undefined;
    }
    return quantifier === 'distinct' ? COUNT_DISTINCT : COUNT;
  }
  return star || quantifier !== null || count !== 1 || !Object.hasOwn(SINGLE_ARGUMENT, lower)
    ? undefined
    : SINGLE_ARGUMENT[lower];
}
