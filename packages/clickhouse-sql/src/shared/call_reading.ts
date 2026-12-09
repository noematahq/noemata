import { peelCombinator } from './aggregate_functions.ts';
import type { ClickHouseSelect } from './ast.ts';

/**
 * How a ClickHouse call and a select read in the query model, and how the
 * query model spells a call, as far as names, argument counts and flags
 * decide it. The reduction of parsed trees to query nodes
 * (`to_query_node.ts`) and the in-memory planner's reading of fragments
 * (`engine/clickhouse_syntax.ts`, `engine/clickhouse_lowering.ts`) read
 * through these functions, and the composition of query nodes into
 * fragments (`ast_compose_expressions.ts`) spells through them; each walks
 * its own representation. The module imports no query node and no function
 * catalogue beside the aggregate names.
 *
 * @module
 */

/** The binary operator of the query model that each ClickHouse function names. */
const BINARY_FUNCTION_OPERATORS = {
  plus: 'add',
  minus: 'subtract',
  multiply: 'multiply',
  divide: 'divide',
  // The parser represents a two-argument `concat` call as this operator.
  concat: 'concatenate',
  equals: 'equal',
  notEquals: 'not_equal',
  less: 'less_than',
  lessOrEquals: 'less_than_or_equal',
  greater: 'greater_than',
  greaterOrEquals: 'greater_than_or_equal',
  isDistinctFrom: 'is_distinct_from',
  isNotDistinctFrom: 'is_not_distinct_from',
  and: 'and',
  or: 'or',
} as const;

export type BinaryFunctionName = keyof typeof BINARY_FUNCTION_OPERATORS;

/** The name of a binary operator of the query model: the key of the one field of a `QueryBinaryOperator`. */
export type BinaryOperatorName = (typeof BINARY_FUNCTION_OPERATORS)[BinaryFunctionName];

function isBinaryFunctionName(name: string): name is BinaryFunctionName {
  return Object.hasOwn(BINARY_FUNCTION_OPERATORS, name);
}

/** The function of each binary operator: {@link BINARY_FUNCTION_OPERATORS} by operator. */
const BINARY_OPERATOR_FUNCTIONS = new Map<string, BinaryFunctionName>();
for (const name in BINARY_FUNCTION_OPERATORS) {
  if (isBinaryFunctionName(name)) {
    BINARY_OPERATOR_FUNCTIONS.set(BINARY_FUNCTION_OPERATORS[name], name);
  }
}

/**
 * Whether `name` is `and` or `or`, the binary functions that ClickHouse
 * keeps as one call over more than two operands.
 */
export function isVariadicBinaryFunction(name: string): boolean {
  return name === 'and' || name === 'or';
}

/**
 * `name`, when a call of it with `count` arguments reads as a binary
 * operator: two operands, or more for a variadic function. `undefined` for
 * any other call.
 */
export function binaryOperatorFunction(
  name: string,
  count: number,
): BinaryFunctionName | undefined {
  return isBinaryFunctionName(name) &&
    (count === 2 || (isVariadicBinaryFunction(name) && count > 2))
    ? name
    : undefined;
}

/** The binary operator that the function `name` spells. */
export function operatorOfBinaryFunction(name: BinaryFunctionName): BinaryOperatorName {
  return BINARY_FUNCTION_OPERATORS[name];
}

/** The function ClickHouse names the binary operator `operator` by, or `undefined` for no binary operator. */
export function functionOfBinaryOperator(operator: string): BinaryFunctionName | undefined {
  return BINARY_OPERATOR_FUNCTIONS.get(operator);
}

/**
 * An operator of the query model that is no binary operator:
 *
 * - `not`, `negate`: a unary operator.
 * - `in`: `IN` or `NOT IN`; its second operand decides what it reads.
 * - `like`: `LIKE` or `NOT LIKE`.
 * - `is_null`: `IS NULL` or `IS NOT NULL`.
 * - `subscript`: `a[i]`, which ClickHouse parses to `arrayElement(a, i)`.
 * - `exists`: `EXISTS`, when its operand is a query.
 */
export type OperatorCall = 'not' | 'negate' | 'in' | 'like' | 'is_null' | 'subscript' | 'exists';

const IN = { plain: 'in', negated: 'notIn' } as const;
const LIKE = { plain: 'like', negated: 'notLike' } as const;
const IS_NULL = { plain: 'isNull', negated: 'isNotNull' } as const;

/** The function of each operator that has a negated form, and the function of its negation. */
const NEGATABLE_FUNCTIONS = { in: IN, like: LIKE, is_null: IS_NULL };

const IS_NULL_LOWER = IS_NULL.plain.toLowerCase();

/** The function that ClickHouse parses `a[i]` to. */
export const SUBSCRIPT_FUNCTION = 'arrayElement';

/**
 * The operator that a call of `name` with `count` arguments reads as, or
 * `undefined` for a call that is no such operator. ClickHouse matches
 * `isNull` in any letter case and every other name as written.
 */
export function operatorCall(name: string, count: number): OperatorCall | undefined {
  if (count === 1) {
    if (name === 'not' || name === 'negate' || name === 'exists') {
      return name;
    }
    return name.toLowerCase() === IS_NULL_LOWER || name === IS_NULL.negated ? 'is_null' : undefined;
  }
  if (count !== 2) {
    return undefined;
  }
  if (name === IN.plain || name === IN.negated) {
    return 'in';
  }
  if (name === LIKE.plain || name === LIKE.negated) {
    return 'like';
  }
  return name === SUBSCRIPT_FUNCTION ? 'subscript' : undefined;
}

/** Whether `name` is the negated function of an {@link operatorCall}: `notIn`, `notLike` or `isNotNull`. */
export function isNegatedOperatorFunction(name: string): boolean {
  return name === IN.negated || name === LIKE.negated || name === IS_NULL.negated;
}

/**
 * The function ClickHouse names `operator` by, and the function of its
 * negation when `negated`. {@link operatorCall} and
 * {@link isNegatedOperatorFunction} read the name back.
 */
export function negatableOperatorFunction(
  operator: keyof typeof NEGATABLE_FUNCTIONS,
  negated: boolean | undefined,
): string {
  const functions = NEGATABLE_FUNCTIONS[operator];
  return negated ? functions.negated : functions.plain;
}

/**
 * How a call of `name` reads as `coalesce`: `'coalesce'` for the shape of
 * the query model, `'unreadable'` for a `coalesce` with `DISTINCT`, a
 * `FILTER` clause, parameters or a nulls action (`modified`), and
 * `undefined` for another function and for a `coalesce` with a window,
 * which reads as any other call.
 */
export function coalesceCall(
  name: string,
  modified: boolean,
  windowed: boolean,
): 'coalesce' | 'unreadable' | undefined {
  if (name.toLowerCase() !== 'coalesce') {
    return undefined;
  }
  if (modified) {
    return 'unreadable';
  }
  return windowed ? undefined : 'coalesce';
}

/**
 * The conditional shape that a call of `name` with `count` arguments spells:
 * `if(c, a, b)` and `multiIf(c1, a1, …, else)` are `CASE`, and
 * `ifNull(a, b)` is `coalesce(a, b)`. Each evaluates the same as that shape
 * for every input, NULL included. `undefined` for any other call.
 */
export function conditionalCall(
  name: string,
  count: number,
): 'if' | 'multi_if' | 'if_null' | undefined {
  const lower = name.toLowerCase();
  if (lower === 'if' && count === 3) {
    return 'if';
  }
  if (name === 'multiIf' && count >= 3 && count % 2 === 1) {
    return 'multi_if';
  }
  return lower === 'ifnull' && count === 2 ? 'if_null' : undefined;
}

/**
 * Whether a call of `name` with `count` arguments is
 * `caseWithExpression(operand, when1, then1, …, else)`, the function that
 * ClickHouse evaluates a simple `CASE` as. {@link conditionalCall} does not
 * read it, because the reduction keeps the call a function call.
 */
export function simpleCaseCall(name: string, count: number): boolean {
  return name === 'caseWithExpression' && count >= 4 && count % 2 === 0;
}

const FILTER_COMBINATOR = 'If';
const DISTINCT_COMBINATOR = 'Distinct';

/** The parts of an aggregate call that its name and its argument count decide. */
export interface AggregateSpelling {
  /** The aggregate's name without the combinators that the reading takes as clauses. */
  name: string;
  /** Whether the last argument is the condition of an `If` combinator. */
  filtered: boolean;
  /** Whether the name held the `Distinct` combinator. */
  distinct: boolean;
  /** The number of arguments of the aggregate itself, without the condition. */
  count: number;
}

/**
 * Reads the aggregate call of `name` with `total` arguments into `into` and
 * returns it. `nameIf(args…, cond)` and `nameDistinct(args…)` are
 * ClickHouse's spellings of `FILTER (WHERE cond)` and `DISTINCT`: its own
 * parser rewrites the standard clauses into these names, so each aggregate
 * has one reading. Only a trailing `If` is a filter: `avgIfOrDefault` sees
 * every row and is a different function from `avgOrDefaultIf`.
 */
export function aggregateSpelling(
  name: string,
  total: number,
  into: AggregateSpelling,
): AggregateSpelling {
  const filtered = total >= 1 ? peelCombinator(name, FILTER_COMBINATOR) : undefined;
  const count = filtered !== undefined ? total - 1 : total;
  const distinct = count >= 1 ? peelCombinator(filtered ?? name, DISTINCT_COMBINATOR) : undefined;
  into.name = distinct ?? filtered ?? name;
  into.filtered = filtered !== undefined;
  into.distinct = distinct !== undefined;
  into.count = count;
  return into;
}

/**
 * The name that spells the aggregate `name` with `DISTINCT` (`distinct`) and
 * with a `FILTER` condition (`filtered`): the `Distinct` combinator, then
 * `If` outermost, whose condition is the last argument.
 * {@link aggregateSpelling} reads the name back.
 */
export function combinedAggregateName(name: string, distinct: boolean, filtered: boolean): string {
  return `${name}${distinct ? DISTINCT_COMBINATOR : ''}${filtered ? FILTER_COMBINATOR : ''}`;
}

/**
 * Whether the aggregate `name` over `*` is spelled without an argument:
 * `count()` is ClickHouse's own spelling of `count(*)`, and every other
 * aggregate over a star keeps the star.
 */
export function omitsStarArgument(name: string): boolean {
  return name.toLowerCase() === 'count';
}

/**
 * Whether the aggregate `name` with `count` arguments reads over `*`:
 * its one argument is a star (`star`), or it is `count()`, which is the
 * same reading as `count(*)`.
 */
export function aggregatesStar(name: string, count: number, star: boolean): boolean {
  return star || (count === 0 && omitsStarArgument(name));
}

/** A clause of a select that the query model has no shape for. */
export interface UnshapedSelectClause {
  /** The clause as a reduction gap names it. */
  readonly kind: string;
  /** The field of the select that holds the clause. */
  readonly field: keyof ClickHouseSelect;
  /**
   * `'on'` when the clause is the `on` part of the field's value and the
   * field alone has a shape (`DISTINCT ON` in `distinct`); `null` when the
   * field is the clause.
   */
  readonly part: 'on' | null;
}

/**
 * The clauses of a select that the query model has no shape for, in the
 * order a reduction reports them. A field that is absent or `false` holds no
 * clause. A `LIMIT` with ties or with a range and `GROUP BY ALL` are read
 * from the values of fields that have a shape, so each reader checks them.
 */
export const UNSHAPED_SELECT_CLAUSES: readonly UnshapedSelectClause[] = [
  { kind: 'PREWHERE', field: 'prewhere', part: null },
  { kind: 'QUALIFY', field: 'qualify', part: null },
  { kind: 'LIMIT BY', field: 'limit_by', part: null },
  { kind: 'SETTINGS', field: 'settings', part: null },
  { kind: 'FORMAT', field: 'format', part: null },
  { kind: 'INTO OUTFILE', field: 'into_outfile', part: null },
  { kind: 'INTERPOLATE', field: 'interpolate', part: null },
  { kind: 'DISTINCT ON', field: 'distinct', part: 'on' },
  { kind: 'WITH TOTALS', field: 'with_totals', part: null },
  { kind: 'WITH CUBE', field: 'with_cube', part: null },
  { kind: 'ORDER BY ALL', field: 'order_by_all', part: null },
];
