import type { SQLDialect } from '../sql_dialect.ts';
import type { InMemoryExpressionAnalysis } from './analyze_in_memory_expression.ts';
import type { InMemoryValueType } from './in_memory_type.ts';
import type {
  InMemoryAggregateValue,
  InMemoryLiteralValue,
  InMemoryScalar,
  InMemoryTypedExpression,
  InMemoryWindowValue,
} from './query_plan.ts';

/**
 * A dialect's refusal of a recognized expression or aggregate. `refused` is a
 * dialect-defined `snake_case` keyword, such as the name of a query setting
 * whose value the executor does not implement.
 */
export interface InMemoryRefusal {
  refused: string;
}

/**
 * The query settings the type rules read, normalised by the dialect when it
 * is created. `null` is a setting the server decides, which a rule refuses
 * where the value changes the result.
 */
export interface InMemoryRuleSettings {
  /** Whether an explicit cast of a nullable operand keeps it nullable. */
  readonly cast_keeps_nullable: boolean | null;
  /** Whether an aggregate over no rows returns NULL instead of its type's default. */
  readonly empty_aggregate_null: boolean | null;
  /** Whether an unmatched outer-join column reads NULL instead of its type's default. */
  readonly unmatched_join_null: boolean | null;
  /** The session time zone, or `null` when the statement does not set one. */
  readonly session_timezone: string | null;
}

/** Settings of a dialect that sends none, so the server decides each one. */
export const UNSET_RULE_SETTINGS: InMemoryRuleSettings = Object.freeze({
  cast_keeps_nullable: null,
  empty_aggregate_null: null,
  unmatched_join_null: null,
  session_timezone: null,
});

/** The comparison operators of a `compare` operation. */
export type InMemoryComparison =
  | 'equal'
  | 'not_equal'
  | 'less_than'
  | 'less_than_or_equal'
  | 'greater_than'
  | 'greater_than_or_equal'
  | 'distinct'
  | 'not_distinct';

/** The arithmetic operators of an `arithmetic` operation. */
export type InMemoryArithmetic = 'add' | 'subtract' | 'multiply' | 'divide' | 'modulo';

/** The JSON readers of a `json` operation. */
export type InMemoryJSONFunction =
  'string' | 'raw' | 'integer' | 'boolean' | 'has' | 'length' | 'array_raw' | 'array_string';

type NoOptions = Record<string, never>;

/**
 * A recognized scalar operation, with the options the statement spells. The
 * rules type its operands and choose the instruction, its casts and its
 * result type. Operand layouts:
 *
 * - `case`: the simple CASE operand when `simple`, then a `when` and a
 *   `then` per branch, then the `ELSE` result.
 * - `in`: the tested operand, then the list items.
 * - `json`: the document, the path keys, and for `array_string` the result
 *   type name last.
 * - `to_datetime64`: the operand, the precision, and an optional time zone.
 * - `from_epoch_millis`: the operand and an optional time zone.
 * - `interval_shift`: the temporal operand.
 * - every other operation: its arguments in call order.
 */
export type InMemoryOp =
  | { compare: { operator: InMemoryComparison } }
  | { and: NoOptions }
  | { or: NoOptions }
  | { not: NoOptions }
  | { is_null: { negated: boolean } }
  | { arithmetic: { operator: InMemoryArithmetic } }
  /** `CAST(x AS <target>)`, which rejects a NULL operand unless the rules keep it nullable. */
  | { cast: { target: 'float64' | 'int64' | 'string' } }
  | { to_int64: NoOptions }
  | { to_float64: NoOptions }
  | { to_string: NoOptions }
  | { abs: NoOptions }
  | { coalesce: NoOptions }
  | { case: { simple: boolean } }
  | { greatest: NoOptions }
  | { least: NoOptions }
  | { in: { negated: boolean; nulls: 'unknown' | 'propagate' | 'equal' } }
  | { concat: NoOptions }
  | { replace_all: NoOptions }
  | { starts_with: NoOptions }
  | { list: NoOptions }
  | { list_concat: NoOptions }
  | { list_slice: NoOptions }
  /** Whether an element of the array operand equals the value operand. */
  | { list_has: NoOptions }
  /** A map of the alternating key and value operands. */
  | { map: NoOptions }
  /** A map of a key array and a value array. */
  | { map_from_arrays: NoOptions }
  /** `a[i]`: the collection operand, then the subscript. */
  | { subscript: NoOptions }
  | { to_datetime64: NoOptions }
  | { epoch_millis: NoOptions }
  | { from_epoch_millis: NoOptions }
  | { iso_timestamp: NoOptions }
  | { sha256_hex: NoOptions }
  | { encode_route_segment: NoOptions }
  /** Adds `amount` units of an interval written in the statement to a temporal operand. */
  | {
      interval_shift: {
        unit: 'second' | 'minute' | 'hour' | 'day' | 'month' | 'year';
        amount: number;
      };
    }
  | { json: { function: InMemoryJSONFunction } };

/** A recognized aggregate kernel; `count_rows` is `count(*)`. */
export type InMemoryAggregateOp =
  | { any: NoOptions }
  | { count: { distinct: boolean } }
  | { count_rows: NoOptions }
  | { sum: NoOptions }
  | { max: NoOptions }
  | { min: NoOptions };

/** A recognized window function; `count` without an argument is `count(*)`. */
export type InMemoryWindowOp =
  { row_number: NoOptions } | { count: NoOptions } | { sum: NoOptions };

/**
 * The operands of one operation, typed on request. A rule reads each operand
 * at most once, in the order the dialect evaluates them, and stops at the
 * first operand that does not type.
 *
 * An operand whose expression is a `literal` is a constant of the statement
 * or an execution parameter. A rule may test for a `literal` expression and
 * store that expression in an instruction as an `InMemoryExecutionValue`,
 * which the executor reads at execution. Such a rule decides from the
 * operand's type alone and does not read the literal's value.
 */
export interface InMemoryOperands {
  readonly count: number;
  /** The typed operand at `index`, or `undefined` when it has no in-memory plan. */
  at(index: number): InMemoryTypedExpression | undefined;
  /**
   * The literal of `operand`, an operand {@link at} returned, when it is a
   * constant, for a rule whose decision or instruction depends on the value.
   * Reading the value of a value hole this way makes the value
   * part of what the typing read, so an execution with another value types
   * again. A rule reads a value only through this method.
   */
  constant(operand: InMemoryTypedExpression | undefined): InMemoryLiteralValue | undefined;
  /**
   * Whether `operand`, an operand {@link at} returned, is a constant or a
   * value hole. The test reads no value, so the typing does not depend on
   * the value of a value hole. A rule may place such an operand in its
   * instruction without reading it through {@link constant}; the executor
   * then evaluates the operand at execution. The rule decides from the kind
   * and the nullability of the operand's type alone (`sameValueTypeKind`),
   * so values of one kind with other widths type the same way.
   */
  isConstant(operand: InMemoryTypedExpression | undefined): boolean;
}

/**
 * The type rules an executor holds, by the dialect a statement plan names
 * (`UntypedStatementPlan.dialect`).
 */
export type InMemoryTypeRulesByDialect = Readonly<Partial<Record<SQLDialect, InMemoryTypeRules>>>;

/**
 * A dialect's typing of in-memory instructions. Every member reads typed
 * instructions and returns a typed instruction, `undefined` for a shape the
 * executor does not reproduce, or a refusal whose keyword the planner
 * reports. The rules read no query nodes, and the settings they depend on
 * arrive as {@link InMemoryRuleSettings}.
 */
export interface InMemoryTypeRules {
  /** String ordering of comparisons, sorts and extrema. */
  readonly strings: 'utf8' | 'utf16';

  /** The instruction of `op` over `operands`. */
  apply(
    op: InMemoryOp,
    operands: InMemoryOperands,
    settings: InMemoryRuleSettings,
  ): InMemoryTypedExpression | InMemoryRefusal | undefined;

  /** The aggregate kernel of `op`; `operands` holds the argument, or nothing for `count_rows`. */
  aggregate(
    op: InMemoryAggregateOp,
    operands: InMemoryOperands,
    settings: InMemoryRuleSettings,
  ): InMemoryAggregateValue | InMemoryRefusal | undefined;

  /** The window value of `op` over `argument`, `null` for a function without one. */
  window(
    op: InMemoryWindowOp,
    argument: InMemoryTypedExpression | null,
  ): { value: InMemoryWindowValue; type: InMemoryValueType } | undefined;

  /**
   * Returns the array and its element type when the executor can join the
   * array with the dialect's semantics. Returns `undefined` for unsupported
   * arrays. The executor drops rows whose list is NULL.
   */
  arrayJoin(
    array: InMemoryTypedExpression,
  ): { array: InMemoryTypedExpression; element: InMemoryValueType } | undefined;

  /**
   * Truth conversion of `value` as a WHERE, HAVING, ON or NOT operand
   * (`predicate`), or as a CASE condition or aggregate `FILTER` (`branch`).
   */
  condition(
    value: InMemoryTypedExpression,
    position: 'predicate' | 'branch',
  ): InMemoryTypedExpression | undefined;

  /** The materialized representation of a scalar in a CASE branch, a projection or a group key. */
  result(
    value: InMemoryTypedExpression,
    position: 'branch' | 'projection' | 'group',
  ): InMemoryTypedExpression | undefined;

  /** Whether hash equality preserves the dialect's join-key semantics for this type. */
  joinKey(type: InMemoryValueType): boolean;

  /** An unmatched outer-join column's type and fill value, or `undefined` to refuse. */
  joinNullExtension(
    type: InMemoryValueType,
    settings: InMemoryRuleSettings,
  ): { type: InMemoryValueType; value: InMemoryScalar } | undefined;

  /**
   * The type of a `UNION ALL` output column whose arms' columns have `types`,
   * in arm order, or `undefined` to refuse. The executor converts no cell, so
   * a type the rules return holds every arm's cells as they are.
   */
  unionColumn(types: readonly InMemoryValueType[]): InMemoryValueType | undefined;

  /** The unmatched-row fill value for an opaque Arrow type, or `undefined` if unsupported. */
  joinOpaqueExtension(arrowTypeId: number | undefined): { value: InMemoryScalar } | undefined;

  /**
   * Whether lazy execution preserves the dialect's errors for an operand in
   * a scope with scalar bindings, given the operand's effects.
   */
  scalarBinding(effects: InMemoryExpressionAnalysis): boolean;

  /**
   * Whether every rule reads `value`, held as an operand, as it reads a
   * column of `value`'s type. A fragment use whose argument is another
   * fragment's value types through the typed-code cache, which types the
   * body over a column in the argument's place, only when this holds.
   */
  readsAsColumn(value: InMemoryTypedExpression): boolean;
}
