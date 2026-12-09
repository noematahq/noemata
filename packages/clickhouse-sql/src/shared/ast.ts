/**
 * The ClickHouse `SELECT` AST.
 *
 * Typed syntax tree for ClickHouse `SELECT` statements. Nodes follow
 * ClickHouse's syntax, preserve literal text, and include source spans when
 * parsed from SQL.
 *
 * @module
 *
 * @module
 */

/** `[start, end)` offsets into the source, in UTF-16 code units. */
export type ClickHouseSpan = readonly [start: number, end: number];

interface ClickHouseSpanned {
  span?: ClickHouseSpan;
}

/** A `{name:Type}` query parameter. `type` is the type text as written. */
export interface ClickHouseQueryParameter {
  name: string;
  type: string;
}

/** One segment of a dotted name: a decoded name or an `{name:Identifier}` parameter. */
export type ClickHouseIdentifierPart = string | ClickHouseQueryParameter;

/** A qualified name with decoded parts and any JSON subcolumn markers. */
export interface ClickHouseIdentifier {
  parts: ClickHouseIdentifierPart[];
}

export interface ClickHouseIdentifierNode extends ClickHouseSpanned {
  identifier: ClickHouseIdentifier;
}

/** A numeric literal as written, sign included when it was folded into the literal (`-1`). */
interface ClickHouseNumberNode extends ClickHouseSpanned {
  number: { text: string };
}

/**
 * A string literal as written, quotes and escapes included: `'it''s'`,
 * `$$heredoc$$`, `x'0A'`. Decode with `stringValue`.
 */
export interface ClickHouseStringNode extends ClickHouseSpanned {
  string: { text: string };
}

interface ClickHouseNullNode extends ClickHouseSpanned {
  null: Record<string, never>;
}

interface ClickHouseBoolNode extends ClickHouseSpanned {
  bool: { value: boolean };
}

interface ClickHouseParamNode extends ClickHouseSpanned {
  param: ClickHouseQueryParameter;
}

/** How a window function treats nulls: `first_value(x) IGNORE NULLS`. */
type ClickHouseNullsAction = 'ignore' | 'respect';

/** A named window inherited by a specification: `OVER (w ORDER BY x)`. */
export interface ClickHouseWindowSpec {
  parent?: string;
  partition_by?: ClickHouseExpression[];
  order_by?: ClickHouseSort[];
  frame?: ClickHouseWindowFrame;
}

export interface ClickHouseWindowFrame {
  unit: 'rows' | 'range' | 'groups';
  start: ClickHouseFrameBound;
  /** Present for the `BETWEEN start AND end` form. */
  end?: ClickHouseFrameBound;
}

export type ClickHouseFrameBound =
  | { unbounded_preceding: Record<string, never> }
  | { preceding: { offset: ClickHouseExpression } }
  | { current_row: Record<string, never> }
  | { following: { offset: ClickHouseExpression } }
  | { unbounded_following: Record<string, never> };

interface ClickHouseCall {
  name: string;
  args: ClickHouseExpression[];
  /**
   * Written as an operator (`a = b`, `-x`, `x[1]`, `a IN b`, `a ? b : c`)
   * rather than as a call. The printer keeps that spelling.
   */
  operator?: boolean;
  /** `count(DISTINCT x)`. */
  distinct?: boolean;
  /** First argument list of a parametric aggregate, including an empty list. */
  parameters?: ClickHouseExpression[];
  /** `count(x) FILTER (WHERE …)`. */
  filter?: ClickHouseExpression;
  nulls?: ClickHouseNullsAction;
  /** `OVER w` names a window declared by the select; `OVER (…)` spells one. */
  over?: string | ClickHouseWindowSpec;
  /**
   * Set on an `and` or `or` operator call that a statement composer wrote
   * for a binary node: the first argument, when it is itself an `and` or
   * `or` operator call of the same name without a window, a filter or
   * parameters, belongs to this chain and prints without parentheses. The
   * parser does not set it, so `(a AND b) AND c` keeps its parentheses.
   */
  chained?: boolean;
}

export interface ClickHouseCallNode extends ClickHouseSpanned {
  call: ClickHouseCall;
}

/** `expression AS alias`, in a select list or anywhere ClickHouse allows an alias. */
interface ClickHouseAliasedNode extends ClickHouseSpanned {
  aliased: { expression: ClickHouseExpression; alias: string };
}

interface ClickHouseCaseBranch {
  when: ClickHouseExpression;
  then: ClickHouseExpression;
}

interface ClickHouseCaseNode extends ClickHouseSpanned {
  case: {
    operand?: ClickHouseExpression;
    branches: ClickHouseCaseBranch[];
    else?: ClickHouseExpression;
  };
}

/**
 * `CAST(x AS T)` and `x::T`. `type` is the type text as written. `cast(x, 'T')`
 * is an ordinary {@link CallNode}, since it is one syntactically.
 */
interface ClickHouseCastNode extends ClickHouseSpanned {
  cast: { expression: ClickHouseExpression; type: string; operator?: boolean };
}

interface ClickHouseLambdaNode extends ClickHouseSpanned {
  lambda: { params: string[]; body: ClickHouseExpression };
}

/**
 * `INTERVAL 1 DAY`; `INTERVAL '1 day'` when the unit is inside the literal;
 * `INTERVAL '1:30' HOUR TO MINUTE` when the literal spans a range of units.
 */
interface ClickHouseIntervalNode extends ClickHouseSpanned {
  interval: { value: ClickHouseExpression; unit?: string; to_unit?: string };
}

/** The SQL-standard `EXTRACT(unit FROM expression)`. */
interface ClickHouseExtractNode extends ClickHouseSpanned {
  extract: { unit: string; expression: ClickHouseExpression };
}

interface ClickHouseBetweenNode extends ClickHouseSpanned {
  between: {
    expression: ClickHouseExpression;
    lower: ClickHouseExpression;
    upper: ClickHouseExpression;
    negated?: boolean;
  };
}

/** A query in expression position: a scalar subquery, or the operand of `IN` / `EXISTS`. */
interface ClickHouseSubqueryNode extends ClickHouseSpanned {
  subquery: { query: ClickHouseQueryExpression };
}

interface ClickHouseArrayNode extends ClickHouseSpanned {
  array: { items: ClickHouseExpression[] };
}

/** `(a, b)`, or `(a,)`: a one-element tuple needs its trailing comma. */
interface ClickHouseTupleNode extends ClickHouseSpanned {
  tuple: { items: ClickHouseExpression[] };
}

interface ClickHouseMapEntry {
  key: ClickHouseExpression;
  value: ClickHouseExpression;
}

/** `{'k': 'v'}`, which ClickHouse accepts as a setting value. */
interface ClickHouseMapNode extends ClickHouseSpanned {
  map: { entries: ClickHouseMapEntry[] };
}

/** What a `COLUMNS` matcher or an `EXCEPT` transformer selects by. */
export type ClickHouseColumnsMatch =
  { pattern: ClickHouseStringNode } | { names: ClickHouseIdentifier[] };

export type ClickHouseColumnsTransformer =
  | { except: { strict?: boolean; match: ClickHouseColumnsMatch } }
  | { replace: { strict?: boolean; items: { expression: ClickHouseExpression; name: string }[] } }
  | { apply: { expression: ClickHouseExpression } };

/** `* LIKE 'pattern'`: the matcher that narrows a star by name. */
export interface ClickHouseStarMatcher {
  pattern: ClickHouseStringNode;
  insensitive?: boolean;
  negated?: boolean;
}

/** `*` or `t.*`, with any `LIKE` matcher and `EXCEPT` / `REPLACE` / `APPLY` transformers. */
interface ClickHouseStarNode extends ClickHouseSpanned {
  star: {
    qualifier?: ClickHouseIdentifier;
    like?: ClickHouseStarMatcher;
    transformers?: ClickHouseColumnsTransformer[];
  };
}

/** `COLUMNS('regex')` or `COLUMNS(a, b)`, optionally qualified. */
interface ClickHouseColumnsNode extends ClickHouseSpanned {
  columns: {
    qualifier?: ClickHouseIdentifier;
    match: ClickHouseColumnsMatch;
    transformers?: ClickHouseColumnsTransformer[];
  };
}

/** One `{name:Type}` query parameter in SQL text. */
export interface ClickHouseRawPlaceholder {
  name: string;
  /** The declared type as written: `String`, `Array(String)`, `DateTime64(3, 'UTC')`. */
  type: string;
  /** Offset of the opening brace, in UTF-16 code units of the text. */
  start: number;
  /** Offset after the closing brace. */
  end: number;
}

/**
 * Opaque SQL text, printed verbatim. The parser produces one for a statement
 * kind it does not model inside a subquery (`FROM (EXPLAIN …)`); the rollup
 * `expressionTree` returns one for printed SQL the parser cannot read.
 *
 * `placeholders` is what a scan of `sql` finds (`scanPlaceholders`), in
 * source order. The writer of a fragment sets it on every `raw` record whose
 * text holds a brace, so the fragment printer marks, renames and binds the
 * placeholders without reading the text with the lexer. An empty list is
 * text with a brace in which the scan finds no placeholder: text the lexer
 * cannot read, or a brace that opens no placeholder. The parser does not set
 * the field and a decoded tree does not hold it: the encoder scans the text.
 */
interface ClickHouseRawNode extends ClickHouseSpanned {
  raw: { sql: string; placeholders?: ClickHouseRawPlaceholder[] };
}

export type ClickHouseExpression =
  | ClickHouseIdentifierNode
  | ClickHouseNumberNode
  | ClickHouseStringNode
  | ClickHouseNullNode
  | ClickHouseBoolNode
  | ClickHouseParamNode
  | ClickHouseCallNode
  | ClickHouseAliasedNode
  | ClickHouseCaseNode
  | ClickHouseCastNode
  | ClickHouseLambdaNode
  | ClickHouseIntervalNode
  | ClickHouseExtractNode
  | ClickHouseBetweenNode
  | ClickHouseSubqueryNode
  | ClickHouseArrayNode
  | ClickHouseTupleNode
  | ClickHouseMapNode
  | ClickHouseStarNode
  | ClickHouseColumnsNode
  | ClickHouseRawNode;

export interface ClickHouseSort {
  expression: ClickHouseExpression;
  direction?: 'asc' | 'desc';
  nulls?: 'first' | 'last';
  collate?: ClickHouseExpression;
  /** `WITH FILL`, with whichever of its parts were written. */
  fill?: {
    from?: ClickHouseExpression;
    to?: ClickHouseExpression;
    step?: ClickHouseExpression;
    staleness?: ClickHouseExpression;
  };
}

interface ClickHouseCTE {
  name: string;
  columns?: string[];
  materialized?: boolean;
  query: ClickHouseQueryExpression;
}

/** `WITH name AS (query)` binds a table; `WITH expression AS name` binds a scalar. */
export type ClickHouseWithItem =
  { cte: ClickHouseCTE } | { scalar: { expression: ClickHouseExpression; alias: string } };

export interface ClickHouseWithClause {
  recursive?: boolean;
  items: ClickHouseWithItem[];
}

export type ClickHouseGroupBy =
  | { all: Record<string, never> }
  | { items: ClickHouseExpression[] }
  | { grouping_sets: ClickHouseExpression[][] };

/** One `GROUP BY` element as written on its own: an expression, `ROLLUP`, `CUBE`, or `GROUPING SETS`. */
export type ClickHouseGroupingElement =
  | { expression: ClickHouseExpression }
  | { rollup: ClickHouseExpression[] }
  | { cube: ClickHouseExpression[] }
  | { grouping_sets: ClickHouseExpression[][] };

/** `ORDER BY ALL [ASC | DESC] [NULLS FIRST | LAST]`: every output column. */
export interface ClickHouseOrderByAll {
  direction?: 'asc' | 'desc';
  nulls?: 'first' | 'last';
}

export interface ClickHouseNamedWindow {
  name: string;
  spec: ClickHouseWindowSpec;
}

/** `ORDER BY … INTERPOLATE (column AS expression)`. */
export interface ClickHouseInterpolation {
  column: string;
  expression?: ClickHouseExpression;
}

/** A `SETTINGS` entry. A bare name is a boolean setting switched on. */
export interface ClickHouseSetting {
  name: string;
  value?: ClickHouseExpression;
}

/** `INTO OUTFILE 'path' [AND STDOUT] [APPEND | TRUNCATE] [COMPRESSION 'method' [LEVEL n]]`. */
export interface ClickHouseIntoOutfile {
  path: ClickHouseStringNode;
  stdout?: boolean;
  mode?: 'append' | 'truncate';
  compression?: { method: ClickHouseStringNode; level?: ClickHouseExpression };
}

/** A row limit or a ClickHouse range over the ordered rows. */
export type ClickHouseLimit =
  { rows: { count: ClickHouseExpression; with_ties?: boolean } } | ClickHouseLimitRange;

/** ClickHouse boundary forms: `AFTER start [ALL] [UNTIL end]` or `UNTIL end`. */
export type ClickHouseLimitRange =
  | {
      after: {
        bound?: ClickHouseLimitBound;
        start: ClickHouseExpression;
        all?: boolean;
        until?: ClickHouseExpression;
      };
    }
  | { until: { bound?: ClickHouseLimitBound; end: ClickHouseExpression } };

/**
 * The row count and optional offset before a boundary keyword. ClickHouse
 * writes the offset before the count, as in `LIMIT 2, 5 AFTER c`. The count
 * limits each range opened by an `AFTER` condition. `ALL` opens a new range at
 * each later match. Range offsets belong here rather than in `Select.offset`.
 * `with_ties` records `WITH TIES` before a boundary keyword. ClickHouse 26.9
 * parses this form but rejects the query at execution.
 */
export interface ClickHouseLimitBound {
  count: ClickHouseExpression;
  offset?: ClickHouseExpression;
  with_ties?: boolean;
}

export interface ClickHouseSelect {
  with?: ClickHouseWithClause;
  /** `SELECT DISTINCT`, or `SELECT DISTINCT ON (…)` when `on` is present. */
  distinct?: { on?: ClickHouseExpression[] };
  items: ClickHouseExpression[];
  from?: ClickHouseRelation;
  prewhere?: ClickHouseExpression;
  where?: ClickHouseExpression;
  group_by?: ClickHouseGroupBy;
  /** `WITH ROLLUP`, `WITH CUBE` and `WITH TOTALS` are flags: `GROUP BY ROLLUP(a)` is `GROUP BY a WITH ROLLUP`. */
  with_rollup?: boolean;
  with_cube?: boolean;
  with_totals?: boolean;
  having?: ClickHouseExpression;
  windows?: ClickHouseNamedWindow[];
  qualify?: ClickHouseExpression;
  order_by?: ClickHouseSort[];
  order_by_all?: ClickHouseOrderByAll;
  interpolate?: ClickHouseInterpolation[];
  /** `LIMIT n [, m] BY …`; `by` is `{ all: {} }` for `LIMIT n BY ALL`. */
  limit_by?: {
    count: ClickHouseExpression;
    offset?: ClickHouseExpression;
    by: ClickHouseExpression[] | { all: Record<string, never> };
  };
  limit?: ClickHouseLimit;
  offset?: ClickHouseExpression;
  settings?: ClickHouseSetting[];
  into_outfile?: ClickHouseIntoOutfile;
  /** `FORMAT name`, with the settings ClickHouse attaches to the statement when they follow it. */
  format?: { name: string; settings?: ClickHouseSetting[] };
}

export interface ClickHouseSelectNode extends ClickHouseSpanned {
  select: ClickHouseSelect;
}

export type ClickHouseSetOperator = 'union' | 'intersect' | 'except';

export interface ClickHouseSetOperand {
  operator: ClickHouseSetOperator;
  quantifier?: 'all' | 'distinct';
  query: ClickHouseQueryExpression;
}

/**
 * `first UNION ALL second INTERSECT third …` as one flat list, the way
 * ClickHouse's parser keeps it. A parenthesised chain is a nested node.
 *
 * `chained` is set on a set operation that a statement composer wrote for a
 * set operation node: a first operand that is itself such a set operation
 * belongs to this list and prints without parentheses. The parser does not
 * set it.
 */
interface ClickHouseSetOperationNode extends ClickHouseSpanned {
  set_operation: {
    first: ClickHouseQueryExpression;
    rest: ClickHouseSetOperand[];
    chained?: boolean;
  };
}

export type ClickHouseQueryExpression =
  ClickHouseSelectNode | ClickHouseSetOperationNode | ClickHouseRawNode;

/** The modifiers a table expression may carry. */
export interface ClickHouseRelationModifiers {
  alias?: string;
  /** `AS t (a, b)` renames the columns. */
  columns?: string[];
  final?: boolean;
  sample?: { ratio: ClickHouseExpression; offset?: ClickHouseExpression };
}

interface ClickHouseTableNode extends ClickHouseSpanned {
  table: { name: ClickHouseIdentifier } & ClickHouseRelationModifiers;
}

interface ClickHouseTableFunctionNode extends ClickHouseSpanned {
  table_function: { name: string; args: ClickHouseExpression[] } & ClickHouseRelationModifiers;
}

/** A derived table: a query in `FROM` position. */
export interface ClickHouseDerivedNode extends ClickHouseSpanned {
  derived: { query: ClickHouseQueryExpression } & ClickHouseRelationModifiers;
}

type ClickHouseJoinKind = 'inner' | 'left' | 'right' | 'full' | 'cross' | 'paste' | 'comma';
type ClickHouseJoinStrictness = 'any' | 'all' | 'asof' | 'semi' | 'anti';

export interface ClickHouseJoinNode extends ClickHouseSpanned {
  join: {
    left: ClickHouseRelation;
    right: ClickHouseRelation;
    kind: ClickHouseJoinKind;
    strictness?: ClickHouseJoinStrictness;
    locality?: 'global' | 'local';
    /** `NATURAL JOIN`: joined on the columns both sides share. */
    natural?: boolean;
    on?: ClickHouseExpression;
    using?: ClickHouseExpression[];
    /**
     * Set on a join that a statement composer wrote for a join node:
     * ClickHouse requires a joined subquery to have an alias, so the printer
     * names each operand that is a derived table without an alias
     * `__subquery_N`. The tree holds no alias for such an operand. The
     * parser does not set it, so a join read from text prints as written.
     */
    names_subqueries?: boolean;
  };
}

/** `left ARRAY JOIN items`, or `LEFT ARRAY JOIN` when `outer` is set. */
export interface ClickHouseArrayJoinNode extends ClickHouseSpanned {
  array_join: { left: ClickHouseRelation; items: ClickHouseExpression[]; outer?: boolean };
}

export type ClickHouseRelation =
  | ClickHouseTableNode
  | ClickHouseTableFunctionNode
  | ClickHouseDerivedNode
  | ClickHouseJoinNode
  | ClickHouseArrayJoinNode
  /** Relation text the parser cannot read, printed as written. */
  | ClickHouseRawNode;

/** Every node kind the tree holds. */
export type ClickHouseNode = ClickHouseExpression | ClickHouseQueryExpression | ClickHouseRelation;

/** The kind of a node: the one key naming its variant. */
export function kindOf(node: ClickHouseNode): string {
  for (const key in node) {
    if (key !== 'span') {
      return key;
    }
  }
  throw new Error('a node holds no variant');
}
