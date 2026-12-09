import { NO_CURSOR, NULL_OPERAND, type Cursor } from '@noemata/sql/engine/cursor.ts';
import type { PlanOperand } from '@noemata/sql/engine/statement_reader.ts';
import {
  aggregateKernel,
  BINARY_OPERATIONS,
  COALESCE,
  isNullOperation,
  NOT,
  SEARCHED_CASE,
  SIMPLE_CASE,
} from '@noemata/sql/plan/in_memory_operations.ts';
import type { InMemoryOp, InMemoryRefusal } from '@noemata/sql/plan/in_memory_type_rules.ts';
import type { PlanAggregate, PlanLowered } from '@noemata/sql/plan/untyped_plan.ts';
import { AST_TAG, CALL, CASE, CASE_BRANCH, CAST, TUPLE } from '../../../artifacts/ast_tags.ts';
import {
  binaryOperatorFunction,
  isNegatedOperatorFunction,
  operatorOfBinaryFunction,
  simpleCaseCall,
  type BinaryOperatorName,
} from '../call_reading.ts';
import type { ClickHouseEngineSettings } from './clickhouse_engine_settings.ts';
import {
  isoTimestampSource,
  routeSegmentSource,
  sha256HexSource,
} from './clickhouse_macro_shapes.ts';
import { CLICKHOUSE_OP, functionOperation } from './clickhouse_operations.ts';
import { CALL_SHAPE, type ClickHouseSyntax } from './clickhouse_syntax.ts';

/**
 * Why the in-memory planner refuses a recognized ClickHouse expression for
 * its settings alone: the setting's value is unsupported.
 */
type ClickHouseSettingRefusal = 'transform_null_in' | 'count_distinct_implementation';

function refuse(keyword: ClickHouseSettingRefusal): InMemoryRefusal {
  return { refused: keyword };
}

/** The operation of each binary operator: the shared comparison and boolean operations, and the ClickHouse arithmetic and concatenation. */
const BINARY_OPERATOR_OPERATIONS: Readonly<Record<BinaryOperatorName, InMemoryOp>> = {
  ...BINARY_OPERATIONS,
  add: CLICKHOUSE_OP.add,
  subtract: CLICKHOUSE_OP.subtract,
  multiply: CLICKHOUSE_OP.multiply,
  divide: CLICKHOUSE_OP.divide,
  concatenate: CLICKHOUSE_OP.concat,
};

/**
 * Plans `operands` with `plan` and returns the `op` operation over them, or
 * `undefined` when an operand does not plan. Every operand is planned, so
 * the planner records the refusal of each one.
 */
function apply(
  op: InMemoryOp,
  operands: readonly Cursor[],
  plan: PlanOperand,
): PlanLowered | undefined {
  const planned: PlanLowered[] = [];
  let complete = true;
  for (const operand of operands) {
    const lowered = plan(operand);
    if (lowered === undefined) {
      complete = false;
    } else if (complete) {
      planned.push(lowered);
    }
  }
  return complete ? { apply: { op, arguments: planned } } : undefined;
}

/** The elements of the list at `list`, each a cursor. */
function elements(syntax: ClickHouseSyntax, list: Cursor): Cursor[] {
  const { cursors } = syntax;
  const length = cursors.length(list);
  const result = new Array<Cursor>(length);
  for (let index = 0; index < length; index++) {
    result[index] = cursors.element(list, index);
  }
  return result;
}

/**
 * The operations that the `operation` record at `expression` reads as, with
 * every operand planned by `plan`: the ClickHouse reading of operators,
 * `CASE`, casts and the functions the executor reproduces.
 */
export function lowerClickHouseExpression(
  syntax: ClickHouseSyntax,
  settings: ClickHouseEngineSettings,
  expression: Cursor,
  plan: PlanOperand,
): PlanLowered | InMemoryRefusal | undefined {
  const { cursors } = syntax;
  const tag = cursors.tag(expression);
  if (tag === AST_TAG.case) {
    return lowerCase(syntax, expression, plan);
  }
  if (tag === AST_TAG.cast) {
    const type = syntax.castType(expression);
    const op =
      type === 'float64'
        ? CLICKHOUSE_OP.cast_float64
        : type === 'int64'
          ? CLICKHOUSE_OP.cast_int64
          : type === 'string'
            ? CLICKHOUSE_OP.cast_string
            : undefined;
    return op === undefined
      ? undefined
      : apply(op, [cursors.child(expression, CAST.expression)], plan);
  }
  if (tag !== AST_TAG.call) {
    return undefined;
  }
  const shape = syntax.callShape(expression);
  const name = cursors.text(expression, CALL.name)!;
  const args = cursors.child(expression, CALL.args);
  switch (shape) {
    case CALL_SHAPE.coalesce:
    case CALL_SHAPE.if_null:
      return apply(COALESCE, elements(syntax, args), plan);
    case CALL_SHAPE.binary:
      return lowerBinary(syntax, expression, name, elements(syntax, args), plan);
    case CALL_SHAPE.not:
      return apply(NOT, elements(syntax, args), plan);
    case CALL_SHAPE.in_list:
    case CALL_SHAPE.in_query:
      return lowerIn(syntax, settings, shape === CALL_SHAPE.in_list, name, args, plan);
    case CALL_SHAPE.is_null:
      return apply(isNullOperation(isNegatedOperatorFunction(name)), elements(syntax, args), plan);
    // ClickHouse reads `a[i]` as `arrayElement(a, i)`; the type rules decide by the operand's type.
    case CALL_SHAPE.subscript:
      return apply(CLICKHOUSE_OP.subscript, elements(syntax, args), plan);
    // The arguments of these calls are in the `case` operation's operand layout.
    case CALL_SHAPE.if:
    case CALL_SHAPE.multi_if:
      return apply(SEARCHED_CASE, elements(syntax, args), plan);
    case CALL_SHAPE.function:
      return lowerFunction(syntax, expression, name, args, plan);
    default:
      return undefined;
  }
}

/** The `case` operation of the `CASE` record at `expression`; an omitted `ELSE` reads as `NULL`. */
function lowerCase(
  syntax: ClickHouseSyntax,
  expression: Cursor,
  plan: PlanOperand,
): PlanLowered | undefined {
  const { cursors } = syntax;
  const branches = cursors.child(expression, CASE.branches);
  const count = cursors.length(branches);
  if (count === 0) {
    return undefined;
  }
  const operand = cursors.optional(expression, CASE.operand);
  const operands: Cursor[] = operand === NO_CURSOR ? [] : [operand];
  for (let index = 0; index < count; index++) {
    const branch = cursors.element(branches, index);
    operands.push(cursors.child(branch, CASE_BRANCH.when), cursors.child(branch, CASE_BRANCH.then));
  }
  const otherwise = cursors.optional(expression, CASE.else);
  operands.push(otherwise === NO_CURSOR ? NULL_OPERAND : otherwise);
  return apply(operand === NO_CURSOR ? SEARCHED_CASE : SIMPLE_CASE, operands, plan);
}

/**
 * The plan of a call of a binary operator's function `name` over `operands`.
 * A sum or a difference with an interval operand is an interval shift of the
 * other operand; one that is no interval shift plans as arithmetic. `and`
 * and `or` with more than two operands nest from the left.
 */
function lowerBinary(
  syntax: ClickHouseSyntax,
  expression: Cursor,
  name: string,
  operands: readonly Cursor[],
  plan: PlanOperand,
): PlanLowered | undefined {
  if (name === 'plus' || name === 'minus') {
    const shift = intervalShift(syntax, name === 'minus', operands[0]!, operands[1]!);
    const shifted = shift === undefined ? undefined : apply(shift.op, [shift.operand], plan);
    if (shifted !== undefined) {
      return shifted;
    }
  } else if (name === 'concat') {
    // `iso_timestamp` has a dedicated plan because its expansion uses a ClickHouse format string.
    const source = isoTimestampSource(syntax, expression);
    if (source !== NO_CURSOR) {
      return apply(CLICKHOUSE_OP.iso_timestamp, [source], plan);
    }
  }
  const spelled = binaryOperatorFunction(name, operands.length);
  if (spelled === undefined) {
    return undefined;
  }
  const op = BINARY_OPERATOR_OPERATIONS[operatorOfBinaryFunction(spelled)];
  if (operands.length === 2) {
    return apply(op, operands, plan);
  }
  const planned: PlanLowered[] = [];
  for (const operand of operands) {
    const lowered = plan(operand);
    if (lowered !== undefined) {
      planned.push(lowered);
    }
  }
  if (planned.length !== operands.length) {
    return undefined;
  }
  let result: PlanLowered = { apply: { op, arguments: [planned[0]!, planned[1]!] } };
  for (let index = 2; index < planned.length; index++) {
    result = { apply: { op, arguments: [result, planned[index]!] } };
  }
  return result;
}

/**
 * The interval shift of `left + right` or, with `subtract`, of `left -
 * right`, where one operand is an interval: the `interval_shift` operation
 * and the temporal operand it shifts. Calendar units are not interpreted as
 * elapsed durations. `undefined` when no operand is an interval with a count
 * the statement spells, or the unit has no shift.
 */
function intervalShift(
  syntax: ClickHouseSyntax,
  subtract: boolean,
  left: Cursor,
  right: Cursor,
): { op: InMemoryOp; operand: Cursor } | undefined {
  const { cursors } = syntax;
  const interval =
    cursors.tag(right) === AST_TAG.interval
      ? right
      : !subtract && cursors.tag(left) === AST_TAG.interval
        ? left
        : NO_CURSOR;
  if (interval === NO_CURSOR) {
    return undefined;
  }
  const unit = syntax.intervalUnit(interval);
  const count = syntax.intervalCount;
  if (
    unit === undefined ||
    unit === 'millisecond' ||
    unit === 'week' ||
    !Number.isSafeInteger(count)
  ) {
    return undefined;
  }
  return {
    op: { interval_shift: { unit, amount: count * (subtract ? -1 : 1) } },
    operand: interval === right ? left : right,
  };
}

/**
 * The `in` operation of an `IN` predicate with a value list, whose NULL
 * semantics `transform_null_in` names: the tested operand, then the list
 * values. A subquery or an empty list stays unplanned.
 */
function lowerIn(
  syntax: ClickHouseSyntax,
  settings: ClickHouseEngineSettings,
  list: boolean,
  name: string,
  args: Cursor,
  plan: PlanOperand,
): PlanLowered | InMemoryRefusal | undefined {
  const nulls = settings.nulls_in_list;
  if (nulls === null) {
    return refuse('transform_null_in');
  }
  if (!list) {
    return undefined;
  }
  const { cursors } = syntax;
  const values = cursors.child(cursors.element(args, 1), TUPLE.items);
  const count = cursors.length(values);
  if (count === 0) {
    return undefined;
  }
  const tested = plan(cursors.element(args, 0));
  if (tested === undefined) {
    return undefined;
  }
  const operands: PlanLowered[] = [tested];
  for (let index = 0; index < count; index++) {
    const value = plan(cursors.element(values, index));
    if (value === undefined) {
      return undefined;
    }
    operands.push(value);
  }
  return {
    apply: {
      op: { in: { negated: isNegatedOperatorFunction(name), nulls } },
      arguments: operands,
    },
  };
}

/** The plan of a call of the function `name` that is no operator, aggregate or conditional. */
function lowerFunction(
  syntax: ClickHouseSyntax,
  expression: Cursor,
  name: string,
  args: Cursor,
  plan: PlanOperand,
): PlanLowered | undefined {
  // The executor reproduces `sha256_hex` and `encode_route_segment` as one
  // operation each rather than from the calls of their expansions.
  if (name === 'lower') {
    const source = sha256HexSource(syntax, expression);
    if (source !== NO_CURSOR) {
      return apply(CLICKHOUSE_OP.sha256_hex, [source], plan);
    }
  } else if (name === 'replaceAll') {
    const source = routeSegmentSource(syntax, expression);
    if (source !== NO_CURSOR) {
      return apply(CLICKHOUSE_OP.encode_route_segment, [source], plan);
    }
  }
  const operands = elements(syntax, args);
  const op = functionOperation(name, operands.length);
  if (op !== undefined) {
    return apply(op, operands, plan);
  }
  // The arguments of this call are in the `case` operation's operand layout.
  return simpleCaseCall(name, operands.length) ? apply(SIMPLE_CASE, operands, plan) : undefined;
}

/**
 * The kernel of the aggregate call at `expression`: its `FILTER` condition
 * planned first, then its argument. ClickHouse runs `count(DISTINCT x)` as
 * the `count_distinct_implementation` function; only `uniqExact` counts
 * exactly, as the executor does.
 */
export function lowerClickHouseAggregate(
  syntax: ClickHouseSyntax,
  settings: ClickHouseEngineSettings,
  expression: Cursor,
  plan: PlanOperand,
): PlanAggregate | InMemoryRefusal | undefined {
  syntax.readAggregate(expression);
  // Planning an operand reads other aggregate calls into the same fields.
  const {
    aggregateName: name,
    aggregateStar: star,
    aggregateDistinct: distinct,
    aggregateFilter: condition,
    aggregateArguments: args,
    aggregateCount: count,
    aggregateParametric: parametric,
  } = syntax;
  let filter: PlanLowered | null = null;
  if (condition !== NO_CURSOR) {
    const predicate = plan(condition);
    if (predicate === undefined) {
      return undefined;
    }
    filter = predicate;
  }
  if (parametric) {
    return undefined;
  }
  const op = aggregateKernel(name, star, distinct ? 'distinct' : null, star ? 0 : count);
  if (op === undefined) {
    return undefined;
  }
  let aggregate: PlanAggregate;
  if ('count_rows' in op) {
    aggregate = { op, arguments: [], filter };
  } else {
    const operand = plan(syntax.cursors.element(args, 0));
    if (operand === undefined) {
      return undefined;
    }
    aggregate = { op, arguments: [operand], filter };
  }
  return 'count' in op && op.count.distinct && !settings.count_distinct_exact
    ? refuse('count_distinct_implementation')
    : aggregate;
}
