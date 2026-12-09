import type { InMemoryFragmentCode } from './in_memory_fragment_code.ts';
import type { InMemoryValueType } from './in_memory_type.ts';
import type { RemoteReason } from './plan_result.ts';
import type { UntypedStatementPlan } from './untyped_plan.ts';
/** Query plans for in-memory execution or database fallback. */

/**
 * A reason to execute the query in the database. `refusals` holds the
 * dialect's refusal keywords for the statement, and is empty when the dialect
 * refused nothing.
 */
export interface QueryPlanRemote extends RemoteReason {
  refusals: readonly string[];
}

/**
 * The executor's specialisation of a statement plan for its inputs: the
 * typed plan bound to column positions, or the reason the statement must run
 * in the database.
 */
export type QueryPlan = { in_memory: InMemoryQueryPlan<number> } | { remote: QueryPlanRemote };

/**
 * A planned statement, or the reason it must run in the database. The
 * statement's plan is untyped; `specializeInMemoryPlan` types, prunes and
 * binds it for the executor.
 */
export type StatementPlan = { statement: UntypedStatementPlan } | { remote: QueryPlanRemote };

/** The schema of each input table, by name. */
export type InMemorySchemas = ReadonlyMap<string, InMemorySchema>;

/** A query source and its operations in execution order. */
export interface InMemoryQueryPlan<C = string> {
  source: InMemoryQuerySource<C>;
  operations: readonly InMemoryTableOperation<C>[];
}

/** Operations consume the preceding table; nested sources execute their own complete plan. */
export type InMemoryTableOperation<C = string> =
  | { filter: { predicate: InMemoryExpression<C> } }
  | { sort: { items: readonly InMemoryOrderByItem<C>[]; strings: 'utf8' | 'utf16' } }
  | { slice: { offset: InMemoryRowCount; limit: InMemoryRowCount | null } }
  | { project: { columns: readonly { source: C; output: string }[] } }
  | {
      compute: {
        columns: readonly {
          output: string;
          expression: InMemoryExpression<C>;
          type: InMemoryValueType;
        }[];
      };
    }
  | {
      window: {
        columns: readonly InMemoryWindowColumn<C>[];
        strings: 'utf8' | 'utf16';
      };
    }
  | {
      aggregate: {
        /** Whether argument errors are observable on rows rejected by the aggregate predicate. */
        argument_evaluation: 'before_filter' | 'after_filter';
        /** Whether `-0` and `0` are distinct in grouping keys and `count(DISTINCT …)` values. */
        signed_zeros: 'equal' | 'distinct';
        keys: readonly InMemoryComputedColumn<C>[];
        aggregates: readonly InMemoryAggregate<C>[];
      };
    }
  | { array_join: InMemoryArrayJoin<C> }
  | { changes: InMemoryChanges<C> }
  | { densify: InMemoryDensify<C> };

/**
 * Produces one output row for each element of `expression` on each input
 * row, preserving row and element order. Each output row contains the input
 * columns and the element in column `output`. Empty and NULL lists produce
 * no output rows.
 */
export interface InMemoryArrayJoin<C = string> {
  readonly expression: InMemoryExpression<C>;
  readonly output: string;
  /** The type of the element column: the list's element type. */
  readonly type: InMemoryValueType;
}

/**
 * A `LIMIT` or `OFFSET` count: a number written in the statement, or the
 * index of the execution parameter that supplies it. A parameter's value is a
 * count as {@link rowCountValue} reads it.
 */
export type InMemoryRowCount = number | { parameter: number };

/** Fill an axis/group grid, preserving source values and reading bucket bounds from table metadata. */
export interface InMemoryDensify<C = string> {
  along: C;
  by: readonly C[];
  fill: 0 | null;
}

/** The annotation columns a `changes` operation appends, in output order. */
export const IN_MEMORY_CHANGES_ANNOTATIONS = [
  'kind',
  'direction',
  'magnitude',
  'severity',
  'provisional',
  'value_before',
  'value_after',
] as const;

/**
 * Change point detection over the numeric series in `value`, ordered by
 * `along`, with one series per distinct `by` key. The operation keeps every
 * input column and row and appends the {@link IN_MEMORY_CHANGES_ANNOTATIONS}
 * columns under the names in `outputs`, in that order. The annotations are
 * null except on rows where a change lands. The SQL planner does not produce
 * this operation; `@expr/changes` builds it.
 */
export interface InMemoryChanges<C = string> {
  value: C;
  along: C;
  by: readonly C[];
  /**
   * Whether `along` is the table's time axis in epoch milliseconds. Only then
   * is a provisional change judged against the `now_parameter` value.
   */
  time_axis: boolean;
  /** The index of the numeric execution parameter supplying the settling instant in epoch milliseconds. */
  now_parameter: number;
  /** The change kinds to report; `null` reports every kind. */
  kinds: readonly string[] | null;
  min_magnitude: number | null;
  max_changes: number | null;
  min_segment_size: number | null;
  /** `'auto'`, `'none'` or a period in points; `null` uses the detector's default. */
  seasonality: 'auto' | 'none' | number | null;
  /** The output name of each annotation column, in {@link IN_MEMORY_CHANGES_ANNOTATIONS} order. */
  outputs: readonly string[];
}

/** A `<function> OVER (...)` column appended to the current table. */
export interface InMemoryWindowColumn<C = string> {
  output: string;
  value: InMemoryWindowValue<C>;
  partition_by: readonly InMemoryExpression<C>[];
  order_by: readonly InMemoryWindowOrderItem<C>[];
  type: InMemoryValueType;
}

/** The supported window functions; each dialect maps its own spellings onto these. */
export type InMemoryWindowValue<C = string> =
  | { row_number: Record<string, never> }
  /** `count(*)` when `expression` is `null`; `count(<expr>)` counts non-nulls. */
  | { count: { expression: InMemoryExpression<C> | null } }
  | { sum: { expression: InMemoryExpression<C> } };

/** Window ORDER BY reads arbitrary expressions, not just source columns. */
export interface InMemoryWindowOrderItem<C = string> {
  expression: InMemoryExpression<C>;
  desc: boolean;
}

/** A typed output column evaluated against the operation's input. */
export interface InMemoryComputedColumn<C = string> {
  output: string;
  expression: InMemoryExpression<C>;
  type: InMemoryValueType;
}

/** An aggregate kernel and its materialized result type. */
export type InMemoryAggregateValue<C = string> = InMemoryAggregateKernel<C> & {
  /** Only rows whose predicate is true update this aggregate; grouping still sees every row. */
  filter?: InMemoryExpression<C>;
};

type InMemoryAggregateKernel<C> =
  /** Retain the first non-null argument in input order. */
  | { first: { expression: InMemoryExpression<C>; empty: InMemoryScalar }; type: InMemoryValueType }
  | { min: { expression: InMemoryExpression<C>; empty: InMemoryScalar }; type: InMemoryValueType }
  | { count: { expression: InMemoryExpression<C> | null }; type: InMemoryValueType }
  /** Count distinct non-null values of the argument. */
  | { count_distinct: { expression: InMemoryExpression<C> }; type: InMemoryValueType }
  | {
      sum: { expression: InMemoryExpression<C>; empty: InMemoryScalar };
      type: InMemoryValueType;
    }
  | {
      max: {
        expression: InMemoryExpression<C>;
        empty: InMemoryScalar;
        strings: 'utf8' | 'utf16';
        nan: 'ignore' | 'greatest';
      };
      type: InMemoryValueType;
    };

export type InMemoryAggregate<C = string> = InMemoryAggregateValue<C> & { output: string };

export type InMemoryScalarType =
  'number' | 'bigint' | 'string' | 'boolean' | 'temporal' | 'list' | 'map' | 'null';
/** A literal's value: the scalar categories a query text can spell. */
export type InMemoryLiteral = number | bigint | string | boolean | null;
/**
 * A parsed JSON document, the cell of a `json_document` instruction. `root`
 * is `undefined` for text that is not a JSON document. Only the JSON readers
 * consume one; it is never a column value.
 */
export interface InMemoryJSONDocument {
  readonly root: unknown;
}
/**
 * A constant of a typed plan. For a typed value hole, `parameter` is the
 * index of the execution parameter that supplies the value, and `value` is
 * the value of the execution the typer typed, which a type rule reads only
 * through `InMemoryOperands.constant`. The executor's specialisation
 * replaces such a constant with a `parameter` instruction.
 */
export interface InMemoryLiteralValue {
  readonly value: InMemoryLiteral;
  /**
   * The id the planner gave the constant, a number of its own for each
   * literal of the statement, which identifies the constant within an
   * execution; `null` for a constant that the typer or a type rule writes,
   * which is identified by its value.
   */
  readonly id: number | null;
  readonly parameter?: number;
}
/** A scalar value, an array-like list cell, or a parsed JSON document used by the executor. */
export type InMemoryScalar = InMemoryLiteral | ArrayLike<unknown> | InMemoryJSONDocument;

/**
 * A value that is constant within one execution: a constant of the
 * statement, or the execution parameter at `index`. An instruction holds one
 * where the executor reads the value once the execution supplies it, without
 * evaluating it as an operand. Binding replaces a constant with a
 * `parameter` index by `{ parameter: { index } }`.
 */
export type InMemoryExecutionValue =
  { literal: InMemoryLiteralValue } | { parameter: { index: number } };

/**
 * The compiled forms of a fragment's code, which the executor's package
 * declares by augmenting this interface with one function type, because
 * this package cannot name the executor's closures.
 */
export interface InMemoryFragmentCompilations {}

/** Scalar instructions are shared by dialect lowerers and the table executor. */
export type InMemoryExpression<C = string> =
  | { column: { ref: C } }
  | { duration_shift: { expression: InMemoryExpression<C>; milliseconds: number } }
  /** UTC calendar arithmetic with dialect-selected date bounds. */
  | {
      calendar_shift: {
        expression: InMemoryExpression<C>;
        unit: 'day' | 'month' | 'year';
        amount: number;
        min_year: number;
        max_year: number;
      };
    }
  | { literal: InMemoryLiteralValue }
  /** The value of the execution parameter at `index`, constant within one execution. */
  | { parameter: { index: number } }
  /**
   * The typed code of a fragment applied to `arguments`: its body reads the
   * argument at index `i` as `{ column: { ref: i } }` or as
   * `{ parameter: { index: i } }`.
   */
  | {
      fragment: {
        code: InMemoryFragmentCode;
        arguments: readonly InMemoryExpression<C>[];
      };
    }
  | {
      cast: {
        /** Implicit branch coercions preserve NULL; explicit casts can reject it. */
        nulls: 'propagate' | 'reject';
        expression: InMemoryExpression<C>;
        /** Source representation used to determine whether conversion can fail. */
        source_type: InMemoryValueType;
        type: InMemoryValueType;
      };
    }
  | {
      in: {
        expression: InMemoryExpression<C>;
        /**
         * The list items, each a literal or, in a bound plan, a `parameter`
         * instruction, which the executor reads at execution.
         */
        items: readonly InMemoryExpression<C>[];
        /** Unknown includes NULL list entries; propagate only propagates a NULL operand; equal matches NULL keys. */
        nulls: 'unknown' | 'propagate' | 'equal';
        negated: boolean;
      };
    }
  | { coalesce: { expressions: readonly InMemoryExpression<C>[] } }
  | { add: { left: InMemoryExpression<C>; right: InMemoryExpression<C>; type: InMemoryValueType } }
  | {
      subtract: {
        left: InMemoryExpression<C>;
        right: InMemoryExpression<C>;
        type: InMemoryValueType;
      };
    }
  | {
      multiply: {
        left: InMemoryExpression<C>;
        right: InMemoryExpression<C>;
        type: InMemoryValueType;
      };
    }
  /** Floating division; `type` is the dialect's result type (Float64 on ClickHouse). */
  | {
      divide: {
        left: InMemoryExpression<C>;
        right: InMemoryExpression<C>;
        type: InMemoryValueType;
      };
    }
  /**
   * Remainder follows truncating division; integer division by zero and
   * signed-minimum divided by -1 raise.
   */
  | {
      modulo: {
        left: InMemoryExpression<C>;
        right: InMemoryExpression<C>;
        type: InMemoryValueType;
        dividend_min: number | bigint | null;
      };
    }
  /** A number, 64-bit integer or boolean as text, floats in the dialect's {@link NumberTextStyle}. */
  | { to_string: { expression: InMemoryExpression<C>; style: NumberTextStyle } }
  /** The absolute value; `type` is the dialect's result type (ClickHouse: the unsigned sibling of a signed integer). */
  | { abs: { expression: InMemoryExpression<C>; type: InMemoryValueType } }
  | { truth: { expression: InMemoryExpression<C> } }
  | {
      case: {
        operand: InMemoryExpression<C> | null;
        nulls_equal: boolean;
        branches: readonly { when: InMemoryExpression<C>; then: InMemoryExpression<C> }[];
        otherwise: InMemoryExpression<C>;
      };
    }
  | {
      compare: {
        operator:
          | 'not_distinct'
          | 'equal'
          | 'not_equal'
          | 'less_than'
          | 'less_than_or_equal'
          | 'greater_than'
          | 'greater_than_or_equal';
        left: InMemoryExpression<C>;
        right: InMemoryExpression<C>;
        strings: 'utf8' | 'utf16';
      };
    }
  | { and: { left: InMemoryExpression<C>; right: InMemoryExpression<C> } }
  | { or: { left: InMemoryExpression<C>; right: InMemoryExpression<C> } }
  | { not: { expression: InMemoryExpression<C> } }
  | { is_null: { expression: InMemoryExpression<C> } }
  /** Read a temporal cell as its epoch-millisecond number. */
  | { epoch_millis: { expression: InMemoryExpression<C> } }
  /** Read an integer of epoch milliseconds as a temporal cell. */
  | { from_epoch_millis: { expression: InMemoryExpression<C> } }
  /** Read a temporal cell as its ISO 8601 UTC string. */
  | { iso_timestamp: { expression: InMemoryExpression<C> } }
  /** Replaces each occurrence of `needle` in `source`; an empty needle leaves `source` unchanged. */
  | {
      replace_all: {
        source: InMemoryExpression<C>;
        needle: InMemoryExpression<C>;
        replacement: InMemoryExpression<C>;
      };
    }
  /** Whether the source string begins with the prefix; an empty prefix matches every string. */
  | { starts_with: { source: InMemoryExpression<C>; prefix: InMemoryExpression<C> } }
  /** String concatenation over UTF-8 operands; NULL when an operand is NULL. */
  | { concat: { arguments: readonly InMemoryExpression<C>[] } }
  /** Lowercase hex-encoded SHA-256 of a UTF-8 string operand. */
  | { sha256_hex: { expression: InMemoryExpression<C> } }
  /** A UTF-8 string operand percent-encoded as one frame ID segment. */
  | { encode_route_segment: { expression: InMemoryExpression<C> } }
  /** An array of the element values; `type` is the list type. */
  | { list: { elements: readonly InMemoryExpression<C>[]; type: InMemoryValueType } }
  /** The concatenation of the array operands, NULL when one is NULL; `type` is the list type. */
  | { list_concat: { arrays: readonly InMemoryExpression<C>[]; type: InMemoryValueType } }
  /**
   * The elements from `offset` on, as ClickHouse's `arraySlice` counts: a
   * positive offset from the first element as 1, a negative offset from the
   * end (the whole array when it is shorter), 0 for an empty array. The
   * offset is an integer.
   */
  | { list_slice: { source: InMemoryExpression<C>; offset: InMemoryExecutionValue } }
  /**
   * Whether an element of the list `source` equals `needle`. Numbers compare
   * by value across integer and float representations, a NULL `needle`
   * matches a NULL element, and a NULL list cell has no elements.
   */
  | { list_has: { source: InMemoryExpression<C>; needle: InMemoryExpression<C> } }
  /**
   * A map of the entries `arguments` spells as key, value, key, value, in
   * that order. A repeated key is kept as another entry. The rules type the
   * keys and values as the map's key and value types, so no element is
   * converted.
   */
  | { map: { arguments: readonly InMemoryExpression<C>[] } }
  /**
   * A map of the element of `keys` and of `items` at each index, in index
   * order. Arrays of different lengths raise `InMemoryMapSizeError`; a NULL
   * array, which the rules do not type, is a planner bug.
   */
  | { map_from_arrays: { keys: InMemoryExpression<C>; items: InMemoryExpression<C> } }
  /**
   * The value of the first entry of the map `source` whose key equals
   * `lookup`, or `missing` when no entry has it. A NULL `lookup`, which the
   * rules do not type, is a planner bug.
   */
  | {
      map_element: {
        source: InMemoryExpression<C>;
        lookup: InMemoryExpression<C>;
        missing: InMemoryLiteral;
      };
    }
  /**
   * A string operand parsed as one JSON document, for the JSON readers
   * below. The readers of one operand share the instruction, so the executor
   * parses a cell once per row. NULL when the operand is NULL.
   *
   * A reader's `path` holds the key of each object member it steps into, in
   * order. The executor reads a key that is an execution parameter during
   * the execution, and a key that is not a string selects nothing.
   *
   * The parser follows RFC 8259 with these rules, which are ClickHouse's
   * `JSONExtract*` rules. Lower another dialect's functions to these
   * instructions only where that dialect agrees.
   *
   * - A number without a fraction or exponent is an integer. An integer in
   *   the `Int64` or `UInt64` range keeps its exact value.
   * - An integer outside the 64-bit range is read as a JSON string holding
   *   its digits.
   * - A number with a fraction or exponent is a double. A document with a
   *   number that overflows a double is invalid.
   * - An object keeps every member in document order. A key that occurs
   *   more than once selects its first member.
   * - A value's depth is the number of arrays and objects around it, plus
   *   one. A value deeper than 1024 makes the document invalid: 1024 nested
   *   empty arrays are valid, and a number inside 1024 arrays is not.
   * - Text after the document and an unpaired surrogate make the document
   *   invalid. A leading byte order mark is accepted.
   */
  | { json_document: { source: InMemoryExpression<C> } }
  /**
   * The JSON text of the value at `path`: no whitespace, members in document
   * order, an integer as its digits and a double in `numbers` style. Strings
   * are escaped as ClickHouse writes them: `\"`, `\\`, `\b`, `\f`, `\n`,
   * `\r` and `\t`, `\u00XX` with uppercase digits for the other control
   * characters, and `\u2028` and `\u2029`.
   *
   * With `unquote`, a JSON string gives its value and JSON `null` gives NULL.
   * NULL when the document is NULL or invalid, or the path selects nothing.
   */
  | {
      json_text: {
        document: InMemoryExpression<C>;
        path: readonly InMemoryExecutionValue[];
        unquote: boolean;
        numbers: NumberTextStyle;
      };
    }
  /**
   * Whether `path` selects a value; JSON `null` is a value. False for an
   * invalid document, NULL when the document is NULL.
   */
  | {
      json_exists: {
        document: InMemoryExpression<C>;
        path: readonly InMemoryExecutionValue[];
      };
    }
  /**
   * The element count of the array or the member count of the object at
   * `path`, as a 64-bit integer. NULL for any other value, an invalid or NULL
   * document, and a path that selects nothing. Members with the same key
   * count separately.
   */
  | {
      json_length: {
        document: InMemoryExpression<C>;
        path: readonly InMemoryExecutionValue[];
      };
    }
  /**
   * Returns the value at `path` as a signed 64-bit integer. Returns NULL when
   * conversion fails, the document is NULL or invalid, or the path selects
   * nothing.
   *
   * - A JSON integer converts when it is in the `Int64` range.
   * - With `doubles: 'truncate'`, a double is truncated toward zero and
   *   converts when the result is in the `Int64` range.
   * - With `strings: 'parse'`, a JSON string converts when it spells an
   *   integer in the `Int64` range (`17`, `+5`, `0017`), or a decimal number
   *   (`1.5`, `1e3`, `.5`, `5.`), which then converts as a double does.
   *   Surrounding whitespace and any other spelling do not convert. This is
   *   how ClickHouse's `JSONExtractInt` reads a string.
   *
   * ClickHouse converts a string that spells NaN (`nan`, `-NaN`, `nan(1)`)
   * to a value that depends on the server's CPU, so with `strings: 'parse'`
   * such a string raises `InMemoryConversionError`.
   */
  | {
      json_integer: {
        document: InMemoryExpression<C>;
        path: readonly InMemoryExecutionValue[];
        doubles: 'truncate' | 'reject';
        strings: 'parse' | 'reject';
      };
    }
  /**
   * Returns the value at `path` as a boolean. Returns NULL when conversion
   * fails, the document is NULL or invalid, or the path selects nothing.
   *
   * A JSON boolean converts to itself. With `integers: 'nonzero'`, a JSON
   * integer converts to whether it is nonzero. A double, a string and every
   * other value do not convert.
   */
  | {
      json_boolean: {
        document: InMemoryExpression<C>;
        path: readonly InMemoryExecutionValue[];
        integers: 'nonzero' | 'reject';
      };
    }
  /**
   * Returns the elements of the array at `path` as strings. Each element uses
   * the same `unquote` and `numbers` options as `json_text`. When `json_text`
   * returns NULL for an element, as it does for JSON `null` with `unquote`,
   * this instruction returns `null_element` for that element.
   *
   * Returns NULL when the value at `path` is not an array, the document is
   * NULL or invalid, or the path selects nothing.
   */
  | {
      json_array_text: {
        document: InMemoryExpression<C>;
        path: readonly InMemoryExecutionValue[];
        unquote: boolean;
        numbers: NumberTextStyle;
        null_element: string | null;
      };
    };

/** Dialect-specific representations for floating-point values. */
export interface NumberTextStyle {
  /** `1e+21` when true, `1e21` when false. */
  exponent_plus: boolean;
  nan: string;
  /** Positive infinity; negative infinity is this with a leading `-`. */
  infinity: string;
  negative_zero: string;
}

/** An expression paired with its inferred type. */
export interface InMemoryTypedExpression {
  expression: InMemoryExpression;
  type: InMemoryValueType;
}

/**
 * A supplied table as it is, a supplied table read through the columns a
 * specialised plan reads, a nested query, or a recursively planned binary
 * join.
 */
export type InMemoryQuerySource<C = string> =
  | { external_table: { name: string; alias: string | null } }
  | { external_columns: InMemoryExternalColumns<C> }
  | { subquery: { plan: InMemoryQueryPlan<C>; alias: string | null } }
  | { join: InMemoryJoin<C> }
  | { union_all: InMemoryUnionAll<C> };

/**
 * The rows of every arm, the arms in order, as one table. Every arm outputs
 * the same number of columns, which the union reads by position.
 */
export interface InMemoryUnionAll<C = string> {
  readonly arms: readonly InMemoryQueryPlan<C>[];
  /** The output columns: the first arm's names, typed as the type rules unify the arms' columns. */
  readonly columns: readonly { readonly output: string; readonly type: InMemoryValueType }[];
}

/**
 * The columns a specialised plan reads from the supplied table `name`, in
 * an order the plan fixes: the source outputs the input column `source` of
 * each entry as `output`. Every position downstream depends only on the
 * plan, so another input schema with these columns runs the same plan.
 */
export interface InMemoryExternalColumns<C = string> {
  readonly name: string;
  readonly columns: readonly { readonly source: string; readonly output: string }[];
  /**
   * Whether the source returns a projected table when it reads every input
   * column in input order without renaming one. A source that only narrows
   * the input returns the input table then; one that holds the select's own
   * projection projects it.
   */
  readonly projects: boolean;
  /**
   * The input position of each entry's `source`, which the executor's
   * program writes in place for each input schema it runs over; `null`
   * before binding.
   */
  readonly positions: C extends number ? Int32Array : null;
}

/** A visible SQL column name and qualifier mapped to a logical input reference. */
export interface InMemoryColumnBinding {
  name: string;
  qualifier: string | null;
  ref: string;
}

export interface InMemoryJoinColumn extends InMemoryColumnBinding {
  /** Scalar type of the output cell, or `undefined` for an opaque pass-through column. */
  type: InMemoryValueType | undefined;
  /** Arrow type ID for an opaque pass-through column, when known. */
  arrow_type_id?: number;
  unmatched: InMemoryScalar;
}

/** Equality keys select candidates; the full ON predicate decides matches before outer extension. */
export interface InMemoryJoin<C = string> {
  kind: 'inner' | 'left' | 'right' | 'full' | 'cross';
  left: InMemoryQuerySource<C>;
  right: InMemoryQuerySource<C>;
  keys: readonly { left: C; right: C; nulls_equal: boolean }[];
  predicate: InMemoryExpression<C> | null;
  columns: readonly InMemoryJoinColumn[];
}

export interface InMemoryOrderByItem<C = string> {
  /** A source column; a projection alias has been resolved to the column it projects. */
  column: C;
  desc: boolean;
}

/**
 * What the planner knows of one external table: its column names, and the
 * subset the executor cannot order with the database's precision (a Decimal
 * column reads as a lossy `number`).
 */
export interface InMemorySchema {
  columns: ReadonlySet<string>;
  unorderable: ReadonlySet<string>;
  /** Columns whose decoded values support scalar execution without conversion or precision loss. */
  scalar_types: ReadonlyMap<string, InMemoryValueType>;
  /**
   * The Arrow type-id of every column without a `scalar_types` entry — a
   * list, a decimal, or another opaque shape. A dialect consults this at
   * plan time to decide whether it accepts a pass-through through an
   * outer join (see `InMemoryTypeRules.joinOpaqueExtension`). Absent means the
   * schema was built without type-id knowledge, and any opaque decision
   * refuses upstream.
   */
  opaque_type_ids?: ReadonlyMap<string, number>;
}

export function isInMemoryPlan(plan: QueryPlan): plan is { in_memory: InMemoryQueryPlan<number> } {
  return 'in_memory' in plan;
}
