import type { InMemoryExpressionAnalysis } from '@noemata/sql/plan/analyze_in_memory_expression.ts';
import { inMemoryExecutionValue } from '@noemata/sql/plan/in_memory_execution_value.ts';
import {
  scalarType,
  scalarValueType,
  stringMapValueType,
  temporalValueType,
  type InMemoryValueType,
} from '@noemata/sql/plan/in_memory_type.ts';
import type {
  InMemoryAggregateOp,
  InMemoryOp,
  InMemoryOperands,
  InMemoryRefusal,
  InMemoryRuleSettings,
  InMemoryTypeRules,
  InMemoryWindowOp,
} from '@noemata/sql/plan/in_memory_type_rules.ts';
import type {
  InMemoryAggregateValue,
  InMemoryExpression,
  InMemoryLiteralValue,
  InMemoryScalar,
  InMemoryTypedExpression,
  InMemoryWindowValue,
  NumberTextStyle,
} from '@noemata/sql/plan/query_plan.ts';
import {
  commonListElementType,
  commonValueType,
} from '@noemata/sql/plan/type_rules/common_value_type.ts';
import {
  typedAny,
  typedCount,
  typedMax,
  typedSum,
  sumValueType,
} from '@noemata/sql/plan/type_rules/typed_aggregates.ts';
import { plannedCase, typedCase } from '@noemata/sql/plan/type_rules/typed_case.ts';
import { typedCoalesce } from '@noemata/sql/plan/type_rules/typed_coalesce.ts';
import {
  typedComparison,
  typedIsNull,
  typedLogical,
} from '@noemata/sql/plan/type_rules/typed_comparison.ts';
import { typedIn } from '@noemata/sql/plan/type_rules/typed_in.ts';
import { equalUnionType } from '@noemata/sql/plan/type_rules/typed_union.ts';
import { typedWindow } from '@noemata/sql/plan/type_rules/typed_window.ts';
import { STANDARD_IN_MEMORY_RULES } from '@noemata/sql/plan/type_rules/standard_rules.ts';
import { planClickHouseArith } from './in_memory_arith.ts';
import { typedClickHouseJSON } from './in_memory_json.ts';

/**
 * ClickHouse's typing of in-memory instructions: result types, implicit
 * casts, truth conversion and the refusals that depend on operand types.
 * @module
 */

/** How ClickHouse spells a Float64 as text where `String(number)` differs. */
const CLICKHOUSE_NUMBER_TEXT: NumberTextStyle = {
  exponent_plus: false,
  nan: 'nan',
  infinity: 'inf',
  negative_zero: '-0',
};

/**
 * Why the type rules refuse a recognized ClickHouse expression. A setting
 * name means the setting's value is unsupported or, for `session_timezone`,
 * missing.
 */
type ClickHouseTypeRefusal =
  | 'cast_keep_nullable'
  | 'session_timezone'
  | 'nullable_int64_cast'
  | 'nullable_string_cast'
  | 'greatest_least_types'
  | 'greatest_least_bool'
  | 'has_int64_float'
  | 'float_distinct_from'
  | 'datetime64_precision'
  | 'unknown_timezone';

function refuse(keyword: ClickHouseTypeRefusal): InMemoryRefusal {
  return { refused: keyword };
}

/** The ClickHouse type rules. */
export const CLICKHOUSE_IN_MEMORY_RULES: InMemoryTypeRules = {
  strings: 'utf8',
  apply,
  aggregate,
  window,
  arrayJoin,
  condition,
  result,
  joinKey,
  joinNullExtension,
  joinOpaqueExtension,
  // ClickHouse unifies the arms by their least supertype; the executor holds
  // the case where the arms agree apart from nullability.
  unionColumn: equalUnionType,
  scalarBinding,
  readsAsColumn,
};

function apply(
  op: InMemoryOp,
  typed: InMemoryOperands,
  settings: InMemoryRuleSettings,
): InMemoryTypedExpression | InMemoryRefusal | undefined {
  const operands = new ClickHouseOperands(typed);
  if ('compare' in op || 'and' in op || 'or' in op) {
    const a = operands.at(0);
    const b = operands.at(1);
    if (a === undefined || b === undefined) {
      return undefined;
    }
    if (!('compare' in op)) {
      return typedLogical('and' in op ? 'and' : 'or', a, b);
    }
    const { operator } = op.compare;
    // ClickHouse can fold identical floating operands before NaN comparison.
    if (
      (operator === 'distinct' || operator === 'not_distinct') &&
      ('float' in a.type.value || 'float' in b.type.value)
    ) {
      return refuse('float_distinct_from');
    }
    return typedComparison(operator, a, b, 'utf8');
  }
  if ('not' in op || 'is_null' in op) {
    const operand = operands.at(0);
    if (operand === undefined) {
      return undefined;
    }
    if ('is_null' in op) {
      return typedIsNull(operand, op.is_null.negated);
    }
    // ClickHouse coerces nonzero to true, zero to false, and NULL to NULL.
    const truth = condition(operand, 'predicate');
    return truth === undefined
      ? undefined
      : { expression: { not: { expression: truth.expression } }, type: truth.type };
  }
  if ('arithmetic' in op) {
    const a = operands.at(0);
    const b = operands.at(1);
    return a === undefined || b === undefined
      ? undefined
      : planClickHouseArith(op.arithmetic.operator, a, b);
  }
  if ('coalesce' in op) {
    return typedCoalesce(CLICKHOUSE_IN_MEMORY_RULES, operands, true);
  }
  if ('case' in op) {
    // ClickHouse 26.6 and later match NULL in a simple CASE expression.
    return typedCase(CLICKHOUSE_IN_MEMORY_RULES, operands, op.case.simple, true);
  }
  if ('in' in op) {
    return typedIn(operands, op.in.nulls, op.in.negated);
  }
  if ('greatest' in op || 'least' in op) {
    return typedGreatestOrLeast('greatest' in op ? 'greatest' : 'least', operands);
  }
  if ('concat' in op || 'replace_all' in op || 'starts_with' in op) {
    return typedStringFunction(op, operands);
  }
  if ('list' in op) {
    return typedArray(operands);
  }
  if ('list_concat' in op) {
    return typedArrayConcat(operands);
  }
  if ('list_slice' in op) {
    return typedArraySlice(operands);
  }
  if ('list_has' in op) {
    return typedHas(operands);
  }
  if ('map' in op) {
    return typedMap(operands);
  }
  if ('map_from_arrays' in op) {
    return typedMapFromArrays(operands);
  }
  if ('subscript' in op) {
    return typedMapElement(operands);
  }
  if ('to_datetime64' in op) {
    return typedToDateTime64(operands);
  }
  if ('from_epoch_millis' in op) {
    return typedFromEpochMillis(operands, settings);
  }
  if ('json' in op) {
    return typedClickHouseJSON(op.json.function, operands, CLICKHOUSE_NUMBER_TEXT);
  }
  const operand = operands.at(0);
  if ('cast' in op) {
    return typedCast(op.cast.target, operand, settings);
  }
  if (operand === undefined) {
    return undefined;
  }
  if ('to_int64' in op) {
    return typedToInt64(operand);
  }
  if ('to_float64' in op) {
    return typedToFloat64(operand);
  }
  if ('to_string' in op) {
    return typedToString(operand);
  }
  if ('abs' in op) {
    return typedAbs(operand);
  }
  if ('interval_shift' in op) {
    return typedIntervalShift(op.interval_shift, operand);
  }
  if ('epoch_millis' in op) {
    // `toUnixTimestamp64Milli(<temporal>)` reads a temporal cell as its
    // epoch-millisecond Int64; the executor coerces the cell to `bigint`.
    return 'temporal' in operand.type.value
      ? {
          expression: { epoch_millis: { expression: operand.expression } },
          type: {
            value: { integer: { bits: 64, signed: true } },
            nullable: operand.type.nullable,
          },
        }
      : undefined;
  }
  if ('iso_timestamp' in op) {
    return 'temporal' in operand.type.value
      ? stringResult({ iso_timestamp: { expression: operand.expression } }, operand)
      : undefined;
  }
  // `sha256_hex` hashes the operand's UTF-8 bytes and returns lowercase hex,
  // matching `lower(hex(SHA256(...)))` byte for byte; `encode_route_segment`
  // percent-encodes as the router encodes a route segment.
  if (!('string' in operand.type.value)) {
    return undefined;
  }
  return 'sha256_hex' in op
    ? stringResult({ sha256_hex: { expression: operand.expression } }, operand)
    : stringResult({ encode_route_segment: { expression: operand.expression } }, operand);
}

/**
 * Wraps operation operands with ClickHouse's nullable-list column behavior.
 */
class ClickHouseOperands implements InMemoryOperands {
  readonly #operands: InMemoryOperands;

  constructor(operands: InMemoryOperands) {
    this.#operands = operands;
  }

  get count(): number {
    return this.#operands.count;
  }

  at(index: number): InMemoryTypedExpression | undefined {
    const operand = this.#operands.at(index);
    return operand === undefined ? undefined : clickHouseList(operand);
  }

  constant(operand: InMemoryTypedExpression | undefined): InMemoryLiteralValue | undefined {
    return this.#operands.constant(operand);
  }

  isConstant(operand: InMemoryTypedExpression | undefined): boolean {
    return this.#operands.isConstant(operand);
  }
}

/**
 * `value` as ClickHouse reads it. ClickHouse has no `Nullable(Array)` and
 * reads an uploaded NULL list cell as an empty array, so a nullable list
 * column reads as a non-null list with `[]` for NULL. Other values are
 * returned as they are. A nullable list of another expression, such as a
 * CASE with a NULL branch, is a `Variant` in ClickHouse, which `coalesce`
 * and `isNull` read as NULL.
 */
function clickHouseList(value: InMemoryTypedExpression): InMemoryTypedExpression {
  if (!value.type.nullable || !('list' in value.type.value) || !('column' in value.expression)) {
    return value;
  }
  const type: InMemoryValueType = { ...value.type, nullable: false };
  return {
    expression: {
      coalesce: { expressions: [value.expression, { list: { elements: [], type } }] },
    },
    type,
  };
}

/** A window function over `argument` as {@link clickHouseList} reads it. */
function window(
  op: InMemoryWindowOp,
  argument: InMemoryTypedExpression | null,
): { value: InMemoryWindowValue; type: InMemoryValueType } | undefined {
  if (argument === null) {
    return typedWindow(op, null);
  }
  return typedWindow(op, clickHouseList(argument));
}

/**
 * Types `arrayJoin(array)` over a list as {@link clickHouseList} reads it.
 * The element type is the list's element type. Returns `undefined` for a
 * nullable list that is not a column, a `Variant` that ClickHouse rejects;
 * a NULL-only element type; and a computed boolean array, which ClickHouse
 * types as `UInt8`.
 */
function arrayJoin(
  value: InMemoryTypedExpression,
): { array: InMemoryTypedExpression; element: InMemoryValueType } | undefined {
  const array = clickHouseList(value);
  if (array.type.nullable || !('list' in array.type.value)) {
    return undefined;
  }
  const element = array.type.value.list.element;
  if ('null' in element.value || ('boolean' in element.value && !('column' in value.expression))) {
    return undefined;
  }
  return { array, element };
}

/** A string instruction over `operand`, NULL when the operand is. */
function stringResult(
  expression: InMemoryExpression,
  operand: InMemoryTypedExpression,
): InMemoryTypedExpression {
  return { expression, type: scalarValueType('string', operand.type.nullable) };
}

/**
 * `CAST(operand AS <target>)`. `CAST` fails on a NULL operand where
 * `toInt64` and `toString` return NULL, so a nullable operand of those casts
 * stays unplanned; a nullable Float64 cast follows `cast_keep_nullable`.
 */
function typedCast(
  target: 'float64' | 'int64' | 'string',
  operand: InMemoryTypedExpression | undefined,
  settings: InMemoryRuleSettings,
): InMemoryTypedExpression | InMemoryRefusal | undefined {
  if (target === 'int64') {
    if (operand?.type.nullable) {
      return refuse('nullable_int64_cast');
    }
    return operand === undefined ? undefined : typedToInt64(operand);
  }
  if (target === 'string') {
    if (operand?.type.nullable) {
      return refuse('nullable_string_cast');
    }
    return operand === undefined ? undefined : typedToString(operand);
  }
  if (operand === undefined) {
    return undefined;
  }
  const source = scalarType(operand.type);
  if (source !== 'number' && source !== 'bigint') {
    return undefined;
  }
  const keeps = settings.cast_keeps_nullable;
  if (operand.type.nullable && keeps === null) {
    return refuse('cast_keep_nullable');
  }
  const nullable = operand.type.nullable && keeps === true;
  const type: InMemoryValueType = { value: { float: { bits: 64 } }, nullable };
  return {
    type,
    expression: {
      cast: {
        expression: operand.expression,
        source_type: operand.type,
        type,
        nulls: nullable ? 'propagate' : 'reject',
      },
    },
  };
}

/**
 * `toInt64(operand)` over a numeric operand, with NULL for a NULL operand.
 * Integers reinterpret bits, so `UInt64` values above 2^63 wrap negative.
 * Floats truncate toward zero, saturate at the Int64 bounds, and reject NaN
 * or infinity.
 */
function typedToInt64(operand: InMemoryTypedExpression): InMemoryTypedExpression | undefined {
  const source = scalarType(operand.type);
  if (source !== 'number' && source !== 'bigint') {
    return undefined;
  }
  const type: InMemoryValueType = {
    value: { integer: { bits: 64, signed: true } },
    nullable: operand.type.nullable,
  };
  return {
    type,
    expression: {
      cast: { nulls: 'propagate', expression: operand.expression, source_type: operand.type, type },
    },
  };
}

/** `toFloat64(operand)` over an integer or float operand, with NULL for a NULL operand. */
function typedToFloat64(operand: InMemoryTypedExpression): InMemoryTypedExpression | undefined {
  if (!('integer' in operand.type.value) && !('float' in operand.type.value)) {
    return undefined;
  }
  const type: InMemoryValueType = {
    value: { float: { bits: 64 } },
    nullable: operand.type.nullable,
  };
  return {
    type,
    expression: {
      cast: { nulls: 'propagate', expression: operand.expression, source_type: operand.type, type },
    },
  };
}

/**
 * String conversion for strings, integers, booleans, and Float64 values. A
 * boolean expression that ClickHouse types as `UInt8`, such as a comparison,
 * prints as `1` or `0`. A `Bool` value prints as `true` or `false`.
 */
function typedToString(operand: InMemoryTypedExpression): InMemoryTypedExpression | undefined {
  const value = operand.type.value;
  if ('string' in value) {
    return operand;
  }
  if ('float' in value ? value.float.bits !== 64 : !('integer' in value || 'boolean' in value)) {
    return undefined;
  }
  const printed = result(operand, 'projection');
  if (printed === undefined) {
    return undefined;
  }
  return stringResult(
    { to_string: { expression: printed.expression, style: CLICKHOUSE_NUMBER_TEXT } },
    operand,
  );
}

/** `abs` keeps float width and uses an unsigned result for signed integers. */
function typedAbs(operand: InMemoryTypedExpression): InMemoryTypedExpression | undefined {
  const value = operand.type.value;
  if (!('integer' in value) && !('float' in value)) {
    return undefined;
  }
  const type: InMemoryValueType = {
    value: 'integer' in value ? { integer: { bits: value.integer.bits, signed: false } } : value,
    nullable: operand.type.nullable,
  };
  return { expression: { abs: { expression: operand.expression, type } }, type };
}

/**
 * Plans `greatest(args)` and `least(args)` as one searched CASE, as
 * ClickHouse 26.7 evaluates them over columns. If an argument is nullable,
 * the call skips NULL and NaN arguments: the plan returns NULL when every
 * argument is NULL and NaN when every argument is NULL or NaN and at least
 * one is NaN. Without nullable arguments, two arguments use `a > b ? a : b`
 * (`<` for `least`), so a NaN second argument is returned, and calls with
 * three or more arguments skip NaN arguments. ClickHouse folds constant calls
 * as calls without nullable arguments. Each CASE branch compares its argument
 * with every other argument, so the plan grows with the square of the
 * argument count. Statements with `least_greatest_legacy_null_behavior`
 * enabled run in ClickHouse.
 */
function typedGreatestOrLeast(
  kind: 'greatest' | 'least',
  operands: InMemoryOperands,
): InMemoryTypedExpression | InMemoryRefusal | undefined {
  // Every argument is typed before any is checked, as the CASE reads all of them.
  const values: InMemoryTypedExpression[] = [];
  for (let index = 0; index < operands.count; index++) {
    const value = operands.at(index);
    if (value === undefined) {
      return undefined;
    }
    values.push(value);
  }
  // ClickHouse returns UInt8 for Bool arguments; the plan would type the result as Bool.
  if (values.some(({ type }) => 'boolean' in type.value)) {
    return refuse('greatest_least_bool');
  }
  // ClickHouse rejects a 64-bit integer argument beside a float one, which have no supertype.
  if (int64BesideFloat(values.map(({ type }) => type))) {
    return refuse('greatest_least_types');
  }
  const results: InMemoryTypedExpression[] = [];
  for (const value of values) {
    const typed = result(value, 'branch');
    if (typed === undefined) {
      return undefined;
    }
    results.push(typed);
  }
  const nullable = values.some((value) => value.type.nullable);
  if (!nullable && values.length === 2) {
    const strict = kind === 'greatest' ? 'greater_than' : 'less_than';
    const comparison = typedComparison(strict, values[0]!, values[1]!, 'utf8');
    const when = comparison === undefined ? undefined : condition(comparison, 'branch');
    return when === undefined
      ? undefined
      : plannedCase(null, [{ when, then: results[0]! }], results[1]!, false);
  }
  const operator = kind === 'greatest' ? 'greater_than_or_equal' : 'less_than_or_equal';
  const branches: { when: InMemoryTypedExpression; then: InMemoryTypedExpression }[] = [];
  for (let index = 0; index < values.length - 1; index++) {
    const value = values[index]!;
    // Select a nullable NULL argument only when every argument is NULL.
    let holds: InMemoryTypedExpression | undefined = value.type.nullable
      ? typedIsNull(value, true)
      : undefined;
    for (let other = 0; other < values.length; other++) {
      if (other === index) {
        continue;
      }
      let beats = typedComparison(operator, value, values[other]!, 'utf8');
      const skipped = skippedArgument(values[other]!);
      if (beats !== undefined && skipped !== undefined) {
        beats = typedLogical('or', skipped, beats);
      }
      holds =
        beats === undefined || holds === undefined ? beats : typedLogical('and', holds, beats);
      if (holds === undefined) {
        return undefined;
      }
    }
    const when = condition(holds!, 'branch');
    if (when === undefined) {
      return undefined;
    }
    branches.push({ when, then: results[index]! });
  }
  return plannedCase(null, branches, results.at(-1)!, false);
}

/** Returns whether `types` include a 64-bit integer and a float, which ClickHouse compares as Float64. */
function int64BesideFloat(types: readonly InMemoryValueType[]): boolean {
  return (
    types.some((type) => 'integer' in type.value && type.value.integer.bits === 64) &&
    types.some((type) => 'float' in type.value)
  );
}

/**
 * Returns the condition for a NULL or NaN value that `greatest` and `least` skip, or `undefined` when neither applies.
 */
function skippedArgument(value: InMemoryTypedExpression): InMemoryTypedExpression | undefined {
  const isNull = value.type.nullable ? typedIsNull(value, false) : undefined;
  const isNaN =
    'float' in value.type.value ? typedComparison('not_equal', value, value, 'utf8') : undefined;
  if (isNull === undefined || isNaN === undefined) {
    return isNull ?? isNaN;
  }
  return typedLogical('or', isNull, isNaN);
}

/**
 * `concat`, `replaceAll` and `startsWith` over string operands, NULL when an
 * operand is NULL. An operand of another type stops typing the rest.
 */
function typedStringFunction(
  op: { concat: unknown } | { replace_all: unknown } | { starts_with: unknown },
  operands: InMemoryOperands,
): InMemoryTypedExpression | undefined {
  const expressions: InMemoryExpression[] = [];
  let nullable = false;
  for (let index = 0; index < operands.count; index++) {
    const planned = operands.at(index);
    if (planned === undefined || !('string' in planned.type.value)) {
      return undefined;
    }
    expressions.push(planned.expression);
    nullable ||= planned.type.nullable;
  }
  if ('concat' in op) {
    return {
      expression: { concat: { arguments: expressions } },
      type: scalarValueType('string', nullable),
    };
  }
  const [source, second, replacement] = expressions;
  return 'replace_all' in op
    ? {
        expression: {
          replace_all: { source: source!, needle: second!, replacement: replacement! },
        },
        type: scalarValueType('string', nullable),
      }
    : {
        expression: { starts_with: { source: source!, prefix: second! } },
        type: scalarValueType('boolean', nullable),
      };
}

/**
 * `array(a, b, …)`: a list of the elements' common type, `Array(Nothing)`
 * (a `null` element type) for no elements.
 */
function typedArray(operands: InMemoryOperands): InMemoryTypedExpression | undefined {
  const elements: InMemoryTypedExpression[] = [];
  for (let index = 0; index < operands.count; index++) {
    const element = operands.at(index);
    if (element === undefined) {
      return undefined;
    }
    elements.push(element);
  }
  const element =
    elements.length === 0
      ? scalarValueType('null')
      : commonValueType(elements.map(({ type }) => type));
  if (element === undefined) {
    return undefined;
  }
  const type: InMemoryValueType = { value: { list: { element } }, nullable: false };
  return { expression: { list: { elements: elements.map((e) => e.expression), type } }, type };
}

/** `arrayConcat(a, b, …)`: the elements' common type across the arrays; NULL when an array is. */
function typedArrayConcat(operands: InMemoryOperands): InMemoryTypedExpression | undefined {
  const arrays: InMemoryTypedExpression[] = [];
  for (let index = 0; index < operands.count; index++) {
    const array = operands.at(index);
    if (array === undefined || !('list' in array.type.value)) {
      return undefined;
    }
    arrays.push(array);
  }
  const element = commonListElementType(
    arrays.flatMap(({ type }) => ('list' in type.value ? [type.value.list.element] : [])),
  );
  if (element === undefined) {
    return undefined;
  }
  const type: InMemoryValueType = {
    value: { list: { element } },
    nullable: arrays.some(({ type }) => type.nullable),
  };
  return { expression: { list_concat: { arrays: arrays.map((a) => a.expression), type } }, type };
}

/**
 * `arraySlice(source, offset)` with an offset that is a constant or an
 * execution parameter of a non-nullable integer type, which the executor
 * reads. A nullable offset and the length form stay remote.
 */
function typedArraySlice(operands: InMemoryOperands): InMemoryTypedExpression | undefined {
  const source = operands.at(0);
  const operand = operands.at(1);
  const offset = inMemoryExecutionValue(operand);
  if (
    source === undefined ||
    !('list' in source.type.value) ||
    operand === undefined ||
    offset === undefined ||
    !operands.isConstant(operand) ||
    !('integer' in operand.type.value) ||
    operand.type.nullable
  ) {
    return undefined;
  }
  return {
    expression: { list_slice: { source: source.expression, offset } },
    type: source.type,
  };
}

/**
 * `has(array, value)` as a non-null `UInt8`: whether an element equals
 * `value`, with a NULL `value` matching a NULL element. ClickHouse reads a
 * NULL list cell as an empty array, which has no element. Elements and
 * `value` are both strings, both booleans or both numbers, or either side
 * is NULL-only. Integers compare exactly. ClickHouse compares a 64-bit
 * integer with a float as two Float64 values, which is refused.
 */
function typedHas(
  operands: InMemoryOperands,
): InMemoryTypedExpression | InMemoryRefusal | undefined {
  const source = operands.at(0);
  // A nullable list that is not a column is a `Variant`, which ClickHouse's `has` rejects.
  if (source === undefined || source.type.nullable || !('list' in source.type.value)) {
    return undefined;
  }
  const needle = operands.at(1);
  if (needle === undefined) {
    return undefined;
  }
  const element = source.type.value.list.element;
  const elementKind = scalarType(element);
  const needleKind = scalarType(needle.type);
  if (elementKind !== 'null' && needleKind !== 'null') {
    const numeric = (kind: string) => kind === 'number' || kind === 'bigint';
    if (numeric(elementKind) && numeric(needleKind)) {
      if (int64BesideFloat([element, needle.type])) {
        return refuse('has_int64_float');
      }
    } else if (
      elementKind !== needleKind ||
      (elementKind !== 'string' && elementKind !== 'boolean')
    ) {
      return undefined;
    }
  }
  return {
    expression: { list_has: { source: source.expression, needle: needle.expression } },
    type: scalarValueType('boolean'),
  };
}

/**
 * The executor's maps are `Map(String, String)` and `Map(String,
 * Nullable(String))`: the attribute maps that OTel tables and records carry.
 * Other key and value types stay remote.
 */
function stringMapType(values: readonly InMemoryValueType[]): InMemoryValueType | undefined {
  const value = values.length === 0 ? undefined : commonValueType(values);
  return value !== undefined && 'string' in value.value
    ? stringMapValueType(value.nullable)
    : undefined;
}

/**
 * `map(k1, v1, …)` with non-null string keys and string values, whose common
 * type is the map's value type. ClickHouse keeps a repeated key as another
 * entry, and a nullable key is an error.
 */
function typedMap(operands: InMemoryOperands): InMemoryTypedExpression | undefined {
  const expressions: InMemoryExpression[] = [];
  const values: InMemoryValueType[] = [];
  for (let index = 0; index < operands.count; index++) {
    const operand = operands.at(index);
    if (operand === undefined) {
      return undefined;
    }
    const isKey = index % 2 === 0;
    if (isKey && (!('string' in operand.type.value) || operand.type.nullable)) {
      return undefined;
    }
    if (!isKey) {
      values.push(operand.type);
    }
    expressions.push(operand.expression);
  }
  const type = stringMapType(values);
  return type === undefined ? undefined : { expression: { map: { arguments: expressions } }, type };
}

/**
 * `mapFromArrays(keys, values)` over an array of non-null strings and an
 * array of strings. ClickHouse raises when the lengths differ. It also
 * accepts nullable key elements, which stays remote.
 */
function typedMapFromArrays(operands: InMemoryOperands): InMemoryTypedExpression | undefined {
  const keys = operands.at(0);
  if (keys === undefined || keys.type.nullable || !('list' in keys.type.value)) {
    return undefined;
  }
  const key = keys.type.value.list.element;
  if (!('string' in key.value) || key.nullable) {
    return undefined;
  }
  const items = operands.at(1);
  if (items === undefined || items.type.nullable || !('list' in items.type.value)) {
    return undefined;
  }
  const type = stringMapType([items.type.value.list.element]);
  return type === undefined
    ? undefined
    : {
        expression: { map_from_arrays: { keys: keys.expression, items: items.expression } },
        type,
      };
}

/**
 * `m[k]` over a string map and a non-null string key: the value of the first
 * entry with the key, or, when none has it, the empty string for `String`
 * values and NULL for `Nullable(String)` values. A nullable key types as
 * `Nullable(String)` in ClickHouse and stays remote, as does an array subscript.
 */
function typedMapElement(operands: InMemoryOperands): InMemoryTypedExpression | undefined {
  const source = operands.at(0);
  if (source === undefined || !('map' in source.type.value)) {
    return undefined;
  }
  const lookup = operands.at(1);
  if (lookup === undefined || !('string' in lookup.type.value) || lookup.type.nullable) {
    return undefined;
  }
  const value = source.type.value.map.value;
  return {
    expression: {
      map_element: {
        source: source.expression,
        lookup: lookup.expression,
        missing: value.nullable ? null : '',
      },
    },
    type: value,
  };
}

/**
 * `toDateTime64(operand, 3[, timezone])` over a temporal operand. Other
 * precisions change rounding or the representable range of subsequent
 * arithmetic.
 */
function typedToDateTime64(
  operands: InMemoryOperands,
): InMemoryTypedExpression | InMemoryRefusal | undefined {
  const operand = operands.at(0);
  const precision = operands.constant(operands.at(1));
  const timezone = operands.count === 3 ? operands.constant(operands.at(2)) : undefined;
  if (operand === undefined || !('temporal' in operand.type.value) || precision === undefined) {
    return undefined;
  }
  const source = operand.type.value.temporal;
  if (precision.value !== 3) {
    return refuse('datetime64_precision');
  }
  if (operands.count === 3 && typeof timezone?.value !== 'string') {
    return undefined;
  }
  const zone = timezone !== undefined ? timezone.value : (source.timezone ?? 'UTC');
  if (typeof zone !== 'string') {
    return undefined;
  }
  return zoned(operand.expression, operand, zone);
}

/** `fromUnixTimestamp64Milli(operand[, timezone])`: preserves the instant and the calendar zone. */
function typedFromEpochMillis(
  operands: InMemoryOperands,
  settings: InMemoryRuleSettings,
): InMemoryTypedExpression | InMemoryRefusal | undefined {
  const operand = operands.at(0);
  const timezone = operands.count === 2 ? operands.constant(operands.at(1)) : undefined;
  if (
    operand === undefined ||
    !('integer' in operand.type.value) ||
    (operands.count === 2 && typeof timezone?.value !== 'string')
  ) {
    return undefined;
  }
  const zone = timezone !== undefined ? timezone.value : settings.session_timezone;
  if (typeof zone !== 'string') {
    return refuse('session_timezone');
  }
  return zoned({ from_epoch_millis: { expression: operand.expression } }, operand, zone);
}

/** A millisecond temporal `expression` in `zone`, NULL when `operand` is, or a refusal for an unknown zone. */
function zoned(
  expression: InMemoryExpression,
  operand: InMemoryTypedExpression,
  zone: string,
): InMemoryTypedExpression | InMemoryRefusal {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
  } catch {
    return refuse('unknown_timezone');
  }
  return { expression, type: temporalValueType(zone, operand.type.nullable) };
}

/** Shifts a UTC temporal operand by an interval: elapsed time for clock units, calendar arithmetic otherwise. */
function typedIntervalShift(
  shift: { unit: 'second' | 'minute' | 'hour' | 'day' | 'month' | 'year'; amount: number },
  operand: InMemoryTypedExpression,
): InMemoryTypedExpression | undefined {
  if (!('temporal' in operand.type.value)) {
    return undefined;
  }
  if ((operand.type.value.temporal.timezone ?? 'UTC') !== 'UTC') {
    return undefined;
  }
  const { unit, amount } = shift;
  const type = operand.type;
  if (unit === 'hour' || unit === 'minute' || unit === 'second') {
    const milliseconds = amount * (unit === 'hour' ? 3_600_000 : unit === 'minute' ? 60_000 : 1000);
    if (!Number.isSafeInteger(milliseconds)) {
      return undefined;
    }
    return {
      type,
      expression: { duration_shift: { expression: operand.expression, milliseconds } },
    };
  }
  return {
    type,
    expression: {
      calendar_shift: { expression: operand.expression, unit, amount, min_year: 0, max_year: 9999 },
    },
  };
}

const MAX: InMemoryAggregateOp = { max: {} };

function aggregate(
  op: InMemoryAggregateOp,
  typed: InMemoryOperands,
  settings: InMemoryRuleSettings,
): InMemoryAggregateValue | InMemoryRefusal | undefined {
  const operands = new ClickHouseOperands(typed);
  if ('min' in op) {
    // Temporal extrema share result and empty-input types; numeric/string MIN needs separate ordering semantics.
    const maximum = aggregate(MAX, operands, settings);
    return maximum !== undefined && 'max' in maximum && 'temporal' in maximum.type.value
      ? {
          type: maximum.type,
          min: { expression: maximum.max.expression, empty: maximum.max.empty },
        }
      : undefined;
  }
  if ('count' in op || 'count_rows' in op) {
    return typedCount(operands, 'count' in op && op.count.distinct, false);
  }
  const nullForEmpty = settings.empty_aggregate_null;
  if ('sum' in op) {
    return typedSum(operands.at(0), {
      result: ({ type }) =>
        !type.nullable && nullForEmpty === null
          ? undefined
          : sumValueType(type.value, type.nullable || nullForEmpty === true),
      empty: ({ type }) =>
        type.nullable || nullForEmpty === true ? null : 'float' in type.value ? 0 : 0n,
    });
  }
  const empty = ({
    type,
  }: InMemoryTypedExpression): { value: InMemoryScalar; nullable: boolean } | undefined => {
    if ('list' in type.value || 'map' in type.value) {
      return undefined;
    }
    if (type.nullable || nullForEmpty === true) {
      return { value: null, nullable: true };
    }
    if (nullForEmpty === null) {
      return undefined;
    }
    const value = type.value;
    return {
      nullable: false,
      value:
        'string' in value
          ? ''
          : 'boolean' in value
            ? false
            : 'integer' in value && value.integer.bits === 64
              ? 0n
              : 0,
    };
  };
  const planned = operands.at(0);
  const argument = planned === undefined ? undefined : result(planned, 'projection');
  return 'any' in op
    ? typedAny(argument, empty)
    : typedMax(argument, { strings: 'utf8', nan: 'ignore', empty });
}

/** WHERE-style truth: a number or 64-bit integer is true when nonzero. */
function condition(
  value: InMemoryTypedExpression,
  position: 'predicate' | 'branch',
): InMemoryTypedExpression | undefined {
  const type = value.type.value;
  // A CASE branch or aggregate FILTER reads only a `UInt8` condition as a number.
  if (
    position === 'branch' &&
    !('integer' in type && type.integer.bits === 8 && !type.integer.signed)
  ) {
    return STANDARD_IN_MEMORY_RULES.condition(value, position);
  }
  const scalar = scalarType(value.type);
  if (scalar === 'number' || scalar === 'bigint') {
    return {
      expression: { truth: { expression: value.expression } },
      type: scalarValueType('boolean', value.type.nullable),
    };
  }
  return STANDARD_IN_MEMORY_RULES.condition(value, position);
}

function result(
  value: InMemoryTypedExpression,
  position: 'branch' | 'projection' | 'group',
): InMemoryTypedExpression | undefined {
  const expression = value.expression;
  const keyType = value.type.value;
  if (
    position === 'group' &&
    (('float' in keyType && keyType.float.bits !== 64) ||
      'null' in keyType ||
      'list' in keyType ||
      'map' in keyType)
  ) {
    // Float32 keys require exact 32-bit representations. NULL-only, list and
    // map keys have no supported scalar identity for grouping.
    return undefined;
  }
  if (
    position !== 'branch' &&
    scalarType(value.type) === 'boolean' &&
    !isBoolOnClickHouse(expression)
  ) {
    // ClickHouse returns `UInt8` for most boolean expressions and `Bool` for
    // boolean literals and columns. CASE and coalesce use their first branch
    // or argument to determine the result type.
    const type = {
      value: { integer: { bits: 8 as const, signed: false } },
      nullable: value.type.nullable,
    };
    return {
      type,
      expression: { cast: { nulls: 'propagate', expression, source_type: value.type, type } },
    };
  }
  return value;
}

/**
 * Returns whether ClickHouse types `expression` as `Bool` rather than `UInt8`.
 * Boolean literals and columns are `Bool`. Comparisons and null checks are
 * `UInt8`; `NOT` keeps its operand type. `AND` and `OR` return `Bool` when an
 * operand is `Bool`. `if`, `multiIf`, `CASE`, and `coalesce` use the type of
 * their first branch or argument. Nullable `Bool` operands of `AND` and `OR`
 * produce `Nullable(UInt8)` in ClickHouse, but the plan does not track operand
 * nullability.
 */
function isBoolOnClickHouse(expression: InMemoryExpression): boolean {
  if ('literal' in expression) {
    return typeof expression.literal.value === 'boolean';
  }
  if ('column' in expression) {
    return true;
  }
  if ('cast' in expression) {
    // The CASE planner casts every branch to the common type; a cast to
    // `UInt8` is the projection's own.
    return (
      'boolean' in expression.cast.type.value && isBoolOnClickHouse(expression.cast.expression)
    );
  }
  if ('not' in expression) {
    return isBoolOnClickHouse(expression.not.expression);
  }
  if ('and' in expression) {
    return isBoolOnClickHouse(expression.and.left) || isBoolOnClickHouse(expression.and.right);
  }
  if ('or' in expression) {
    return isBoolOnClickHouse(expression.or.left) || isBoolOnClickHouse(expression.or.right);
  }
  if ('case' in expression) {
    const first = expression.case.branches[0];
    return isBoolOnClickHouse(first === undefined ? expression.case.otherwise : first.then);
  }
  if ('coalesce' in expression) {
    const first = expression.coalesce.expressions[0];
    return first !== undefined && isBoolOnClickHouse(first);
  }
  return false;
}

function joinKey(type: InMemoryValueType): boolean {
  return !('float' in type.value) && !('list' in type.value) && !('map' in type.value);
}

/** ClickHouse outer joins use NULLs or type defaults according to `join_use_nulls`. */
function joinNullExtension(
  type: InMemoryValueType,
  settings: InMemoryRuleSettings,
): { type: InMemoryValueType; value: InMemoryScalar } | undefined {
  if ('list' in type.value || 'map' in type.value) {
    // `Nullable(Array(...))` and `Nullable(Map(...))` are not ClickHouse
    // types: an unmatched array or map cell is empty whatever
    // `join_use_nulls` says.
    return { type: { ...type, nullable: false }, value: [] };
  }
  const nulls = settings.unmatched_join_null;
  if (nulls === true) {
    return { type: { ...type, nullable: true }, value: null };
  }
  if (type.nullable) {
    return { type, value: null };
  }
  if (nulls === null) {
    return undefined;
  }
  const value = type.value;
  return {
    type,
    value:
      'integer' in value
        ? value.integer.bits === 64
          ? 0n
          : 0
        : 'float' in value
          ? 0
          : 'string' in value
            ? ''
            : 'boolean' in value
              ? false
              : 'temporal' in value
                ? 0
                : null,
  };
}

/** A null extension for list Arrow types, or `undefined` for unsupported types. */
function joinOpaqueExtension(
  arrowTypeId: number | undefined,
): { value: InMemoryScalar } | undefined {
  // Arrow IPC type IDs: `List` is 12 and `LargeList` is 21.
  const LIST = 12;
  const LARGE_LIST = 21;
  return arrowTypeId === LIST || arrowTypeId === LARGE_LIST ? { value: null } : undefined;
}

/**
 * Only the `Bool` or `UInt8` reading of a boolean value depends on its
 * structure (see {@link isBoolOnClickHouse}), and a column reads as `Bool`.
 */
function readsAsColumn(value: InMemoryTypedExpression): boolean {
  if ('list' in value.type.value && value.type.nullable) {
    return 'column' in value.expression;
  }
  return scalarType(value.type) !== 'boolean' || isBoolOnClickHouse(value.expression);
}

function scalarBinding(effects: InMemoryExpressionAnalysis): boolean {
  // ClickHouse can constant-fold errors before WHERE or CASE selects rows and branches.
  return effects.rowDependent || !effects.mayThrow;
}
