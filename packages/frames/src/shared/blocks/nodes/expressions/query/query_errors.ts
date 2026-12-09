/**
 * Thrown by `lowerQueryExpression` when a non-query `@expr/*` expression
 * reaches a `from:` slot without first being rewritten by
 * {@link walkQueryExpressions}. The walker is responsible for rewriting
 * these positions before the query is lowered, so an
 * unreplaced expression here is an internal pipeline invariant failure
 * rather than a user-facing input error — the message points at the
 * missing walk step.
 */
export class UnresolvedInlineFromError extends Error {
  readonly expression: unknown;

  constructor(expression: unknown) {
    super(
      'lowerQueryExpression: non-query expression in `from:` should have been replaced by `walkQueryExpressions` before reaching this point',
    );
    this.name = 'UnresolvedInlineFromError';
    this.expression = expression;
  }

  static is(value: unknown): value is UnresolvedInlineFromError {
    return value instanceof UnresolvedInlineFromError;
  }
}

/**
 * Thrown when a `limit:` expression resolves to a value that isn't a
 * valid `QueryLimitClause`. Value positions are inlined as literals,
 * so the resolved value must be a `number`, a `[limit, offset]` tuple,
 * or a `{ limit, offset }` object — a raw SQL fragment is not accepted.
 * User-actionable: the expression bound to `limit` produced the wrong
 * kind of value.
 */
export class InvalidLimitValueError extends Error {
  readonly value: unknown;

  constructor(value: unknown) {
    super(
      `A \`limit\` expression must resolve to a number, a [limit, offset] tuple, or a { limit, offset } object, but got ${describeValue(value)}`,
    );
    this.name = 'InvalidLimitValueError';
    this.value = value;
  }

  static is(value: unknown): value is InvalidLimitValueError {
    return value instanceof InvalidLimitValueError;
  }
}

/**
 * Thrown when an `order_by:` expression resolves to a value that isn't a
 * valid `QueryOrderByClause`. Value positions are inlined as literals, so
 * the resolved value must be a `{ by: { <column>: 'ASC' | 'DESC' } }` map,
 * `{ all: {} }`, or `undefined` (no sort) — a raw SQL fragment is not accepted.
 * User-actionable: the expression bound to `order_by` produced the wrong
 * kind of value.
 */
export class InvalidOrderByValueError extends Error {
  readonly value: unknown;

  constructor(value: unknown) {
    super(
      `An \`order_by\` expression must resolve to a { by: { <column>: 'ASC' | 'DESC' } } map, { all: {} }, or undefined, but got ${describeValue(value)}`,
    );
    this.name = 'InvalidOrderByValueError';
    this.value = value;
  }

  static is(value: unknown): value is InvalidOrderByValueError {
    return value instanceof InvalidOrderByValueError;
  }
}

/**
 * Thrown when a `select:` expression resolves to a value that isn't a
 * valid `QuerySelectClause`. Value positions are inlined as literals, so
 * the resolved value must be a column/expression string, an
 * `alias -> expression` map, or an array of those. Unlike `limit` /
 * `order_by`, a string here is legitimate — a `select` value *is* SQL
 * text. User-actionable: the expression bound to `select` produced the
 * wrong kind of value.
 */
export class InvalidSelectValueError extends Error {
  readonly value: unknown;

  constructor(value: unknown) {
    super(
      `A \`select\` expression must resolve to a column/expression string, an { alias: expression } map, ` +
        `or an array of those, but got ${describeValue(value)}`,
    );
    this.name = 'InvalidSelectValueError';
    this.value = value;
  }

  static is(value: unknown): value is InvalidSelectValueError {
    return value instanceof InvalidSelectValueError;
  }
}

/**
 * Thrown when a `group_by:` expression resolves to a value that isn't a
 * valid `QueryGroupByClause` — a dimension string or an array of them.
 * A string is legitimate here (a `group_by` value *is* SQL text).
 * User-actionable: the expression bound to `group_by` produced the wrong
 * kind of value.
 */
export class InvalidGroupByValueError extends Error {
  readonly value: unknown;

  constructor(value: unknown) {
    super(
      `A \`group_by\` expression must resolve to a dimension string or an array of dimension strings, ` +
        `but got ${describeValue(value)}`,
    );
    this.name = 'InvalidGroupByValueError';
    this.value = value;
  }

  static is(value: unknown): value is InvalidGroupByValueError {
    return value instanceof InvalidGroupByValueError;
  }
}

/**
 * Thrown when a `where:` expression resolves to a value that isn't a valid
 * `QueryWhereExpression` — a predicate string or a `{ sql, parameters }`
 * fragment. A string is legitimate here (a `where` value *is* SQL text), and
 * an empty one drops the clause rather than failing, so a control can spell
 * "no filter". Anything else throws instead of being ignored: a predicate that
 * silently disappears widens the result set, which is the one failure mode a
 * filter must not have. User-actionable: the expression bound to `where`
 * produced the wrong kind of value.
 */
export class InvalidWhereValueError extends Error {
  readonly value: unknown;

  constructor(value: unknown) {
    super(
      `A \`where\` expression must resolve to a predicate string or a { sql, parameters } fragment ` +
        `(or an empty string for no filter), but got ${describeValue(value)}`,
    );
    this.name = 'InvalidWhereValueError';
    this.value = value;
  }

  static is(value: unknown): value is InvalidWhereValueError {
    return value instanceof InvalidWhereValueError;
  }
}

/**
 * Thrown when a `resolution:` expression resolves to a value that isn't
 * `'low'`, `'high'`, `'none'`, or a level carrying a bucket-width clamp.
 * User-actionable: the expression bound to `resolution` produced the wrong
 * kind of value.
 */
export class InvalidResolutionValueError extends Error {
  readonly value: unknown;

  constructor(value: unknown) {
    super(
      `A \`resolution\` expression must resolve to 'low', 'high', 'none', or a ` +
        `clamped level such as { "high": { "min_interval": { "value": 1, "unit": "minutes" } } }, ` +
        `but got ${describeValue(value)}`,
    );
    this.name = 'InvalidResolutionValueError';
    this.value = value;
  }

  static is(value: unknown): value is InvalidResolutionValueError {
    return value instanceof InvalidResolutionValueError;
  }
}

/**
 * Thrown when a `timerange.start` / `timerange.end` expression resolves
 * to a value that isn't a valid bound — an absolute unix-ms `number`, a
 * date-math / ISO `string`, or a `{ value, unit }` interval.
 * User-actionable: the expression bound to a `timerange` bound produced
 * the wrong kind of value.
 */
export class InvalidTimeBoundValueError extends Error {
  readonly value: unknown;

  constructor(value: unknown) {
    super(
      `A \`timerange\` bound must resolve to a unix-ms number, a date-math/ISO string, or a ` +
        `{ value, unit } interval, but got ${describeValue(value)}`,
    );
    this.name = 'InvalidTimeBoundValueError';
    this.value = value;
  }

  static is(value: unknown): value is InvalidTimeBoundValueError {
    return value instanceof InvalidTimeBoundValueError;
  }
}

/**
 * Thrown when `@expr/timeseries_query` is given a `resolution` of
 * `'none'`. A timeseries query is defined by its time buckets, so opting
 * out of bucketing is a contradiction — use `@expr/query` (or
 * `@expr/range_query`) for a single whole-window reading. The schema
 * rejects the literal `'none'` on this tag; this covers a `resolution`
 * bound to an expression that resolves to `'none'` too late for the
 * schema to see.
 */
export class TimeseriesResolutionNoneError extends Error {
  constructor() {
    super(
      `\`@expr/timeseries_query\` cannot use \`resolution: "none"\` — a timeseries is defined by its ` +
        `buckets. Use \`@expr/query\` or \`@expr/range_query\` for an unbucketed, whole-window reading.`,
    );
    this.name = 'TimeseriesResolutionNoneError';
  }

  static is(value: unknown): value is TimeseriesResolutionNoneError {
    return value instanceof TimeseriesResolutionNoneError;
  }
}

/**
 * Thrown by `lowerQueryExpression` when a value-position (`limit`) slot
 * still holds an `@expr/*` expression. `walkQueryExpressions` +
 * `reconstruct` resolve value positions to literals before the
 * query is lowered, so an expression here is an internal
 * pipeline invariant failure rather than user input error.
 */
export class UnresolvedValueExpressionError extends Error {
  readonly key: string;

  constructor(key: string) {
    super(
      `lowerQueryExpression: value position "${key}" still holds an expression — it should have been resolved by \`walkQueryExpressions\` + \`reconstruct\` before reaching this point`,
    );
    this.name = 'UnresolvedValueExpressionError';
    this.key = key;
  }

  static is(value: unknown): value is UnresolvedValueExpressionError {
    return value instanceof UnresolvedValueExpressionError;
  }
}

function describeValue(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return `an array of length ${value.length}`;
  }
  return typeof value;
}

/**
 * Thrown when a non-query `@expr/*` expression appears in a
 * `with.<name>.cte` slot. The schema accepts any `Expression` there
 * (so the type system doesn't have to express which positions are
 * narrower than others), but at runtime a CTE body compiles to a
 * SQL fragment — only `@expr/query` / `@expr/range_query` /
 * `@expr/timeseries_query` / `@expr/unbound_query` make sense. Use a
 * `from:` slot instead if you want the value materialised as an
 * external table.
 */
export class UnsupportedCTEExpressionError extends Error {
  readonly expression: unknown;

  constructor(expression: unknown) {
    super(
      'lowerQueryExpression: only query expressions (`@expr/query`, `@expr/range_query`, `@expr/timeseries_query`, `@expr/unbound_query`) are supported in `with.<name>.cte`; move non-query expressions to a `from:` slot if you need them as an external table',
    );
    this.name = 'UnsupportedCTEExpressionError';
    this.expression = expression;
  }

  static is(value: unknown): value is UnsupportedCTEExpressionError {
    return value instanceof UnsupportedCTEExpressionError;
  }
}

/**
 * Thrown when a `with.<name>` entry sets `materialized: true` on a `cte` that
 * is an evaluated `@expr/*` expression. Noemata sends the evaluated rows as an
 * external table, so the database has no CTE body to materialize.
 */
export class MaterializedCTEExpressionError extends Error {
  readonly cte: string;

  constructor(cte: string) {
    super(
      `\`with.${cte}\` sets \`materialized: true\` on an evaluated expression. Noemata sends ` +
        `the expression's rows as a table, which needs no materialization. Remove ` +
        `\`materialized\`, or use a tagged query (\`{ "query": … }\`) as the \`cte\`.`,
    );
    this.name = 'MaterializedCTEExpressionError';
    this.cte = cte;
  }

  static is(value: unknown): value is MaterializedCTEExpressionError {
    return value instanceof MaterializedCTEExpressionError;
  }
}

/**
 * Thrown when a returned relation contains an `@expr/*` expression. Use
 * `@expr/struct/query` to evaluate expressions while building a relation.
 */
export class FromRelationExpressionError extends Error {
  constructor() {
    super(
      'A query `from` expression resolved to a relation that holds an `@expr/*` expression. ' +
        'Build the relation with `@expr/struct/query`, which resolves the expressions inside it.',
    );
    this.name = 'FromRelationExpressionError';
  }

  static is(value: unknown): value is FromRelationExpressionError {
    return value instanceof FromRelationExpressionError;
  }
}

/**
 * Thrown when a `from` expression returns a tagged query that fails schema
 * validation, such as a query level with an unknown clause key.
 */
export class InvalidFromQueryError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(
      `A query \`from\` expression returned a query that does not match the query schema: ${issues.join('; ')}`,
    );
    this.name = 'InvalidFromQueryError';
    this.issues = issues;
  }

  static is(value: unknown): value is InvalidFromQueryError {
    return value instanceof InvalidFromQueryError;
  }
}

/**
 * Thrown when a returned relation contains an identifier reserved for another
 * `from` binding, CTE binding, or external table.
 */
export class FromRelationNameError extends Error {
  readonly relationName: string;

  constructor(relationName: string) {
    super(
      `A query \`from\` expression returned a relation containing text that matches "${relationName}", ` +
        `which the query uses for another table it sends. Rename the table or CTE in the relation.`,
    );
    this.name = 'FromRelationNameError';
    this.relationName = relationName;
  }

  static is(value: unknown): value is FromRelationNameError {
    return value instanceof FromRelationNameError;
  }
}

/**
 * Identifies which query input supplied an invalid table reference:
 *
 * - `context` — an authored context key the query reads as a table.
 * - `from` — an expression in a `from` slot, a `union_all` arm, or a join's
 *   `from`, bound under a synthetic id by `walkQueryExpressions`.
 * - `cte` — the expression of a `with.<name>.cte` entry, bound under the CTE
 *   name.
 */
export type TableReferenceBinding = 'context' | 'from' | 'cte';

/**
 * Thrown when a table binding resolves to a value its position does not
 * support. A `from` expression accepts table data, a table function, a
 * nested query, or an identifier. Context keys and CTE expressions accept
 * table data.
 *
 * `reference` is the unresolved SQL identifier: a context key, generated
 * `from` binding id, or CTE name. The error message names the `from` slot
 * instead of exposing its generated id.
 */
export class InvalidTableReferenceError extends Error {
  readonly reference: string;
  readonly value: unknown;
  readonly binding: TableReferenceBinding;

  constructor(reference: string, value: unknown, binding: TableReferenceBinding) {
    super(buildTableReferenceMessage(reference, value, binding));
    this.name = 'InvalidTableReferenceError';
    this.reference = reference;
    this.value = value;
    this.binding = binding;
  }

  static is(value: unknown): value is InvalidTableReferenceError {
    return value instanceof InvalidTableReferenceError;
  }
}

function buildTableReferenceMessage(
  reference: string,
  value: unknown,
  binding: TableReferenceBinding,
): string {
  switch (binding) {
    case 'from':
      return (
        `A query \`from\` expression resolved to ${describeValue(value)}, but a \`from\` expression ` +
        `must resolve to table data (e.g. \`@expr/data_table\`), to a value \`from\` accepts when ` +
        `written inline (a table name, a table function call, or a tagged query), or to an ` +
        `identifier built with \`@expr/struct/query\`.`
      );
    case 'cte':
      return (
        `The expression of CTE "${reference}" resolved to ${describeValue(value)}, but a CTE ` +
        `expression must resolve to table data, such as the result of \`@expr/query\` or \`@expr/data_table\`.`
      );
    case 'context':
      return (
        `Context key "${reference}" is referenced as a table \`from\` but resolved to ${describeValue(value)}. ` +
        `Bind it to a query or table data, or reference it as a scalar value instead.`
      );
  }
}

/**
 * Thrown when a context value bound to a `{name:Type}` query parameter
 * resolves to a non-scalar. SQL parameters must be scalar (string,
 * number, bigint, or boolean); a table, object, array, or null can't be
 * substituted as a parameter value. User-actionable: the context entry
 * bound to the parameter produced the wrong kind of value.
 */
export class InvalidParameterValueError extends Error {
  readonly parameter: string;
  readonly value: unknown;

  constructor(parameter: string, value: unknown) {
    super(
      `Query parameter "${parameter}" must resolve to a scalar (string, number, bigint, or boolean), ` +
        `but got ${describeValue(value)}.`,
    );
    this.name = 'InvalidParameterValueError';
    this.parameter = parameter;
    this.value = value;
  }

  static is(value: unknown): value is InvalidParameterValueError {
    return value instanceof InvalidParameterValueError;
  }
}

/**
 * Thrown when a `@expr/paired_query` background names a `select` alias the
 * foreground doesn't declare. A background stands *against* a foreground
 * metric, so its keys must be foreground aliases — a typo would otherwise
 * silently yield a background column paired with nothing.
 */
export class PairedQueryBackgroundAliasError extends Error {
  readonly unknownAliases: readonly string[];

  constructor(unknownAliases: readonly string[], declared: readonly string[]) {
    super(
      `A \`background.select\` is keyed by the foreground alias it stands against, but ` +
        `[${unknownAliases.join(', ')}] ${unknownAliases.length === 1 ? 'is' : 'are'} not selected. ` +
        `This query selects [${declared.join(', ')}].`,
    );
    this.name = 'PairedQueryBackgroundAliasError';
    this.unknownAliases = unknownAliases;
  }

  static is(value: unknown): value is PairedQueryBackgroundAliasError {
    return value instanceof PairedQueryBackgroundAliasError;
  }
}

/**
 * Thrown when a `@expr/paired_query` declares both its own
 * `timerange.transform` and a `timerange` background. The background would
 * have to apply its transform after the foreground's, and a query level
 * carries one transform. Shift the ambient range instead, or drop one of the
 * two.
 *
 * The schema rejects the literal pair, so an authored frame fails offline;
 * this covers a `background` bound to an expression, which resolves too late
 * for the schema to see.
 */
export class PairedQueryTransformCompositionError extends Error {
  constructor() {
    super(
      'A `@expr/paired_query` cannot combine its own `timerange.transform` with a `timerange` background — ' +
        'the background would have to apply its transform after the foreground transform, and a query level carries one transform. ' +
        'Apply the shift to the ambient timerange instead.',
    );
    this.name = 'PairedQueryTransformCompositionError';
  }

  static is(value: unknown): value is PairedQueryTransformCompositionError {
    return value instanceof PairedQueryTransformCompositionError;
  }
}

/**
 * Thrown when a `@expr/paired_query` declares the same output name twice —
 * `["Cost", { "Cost": "sum(Value)" }]`. A pair is read back by name, so a
 * duplicate would leave one of the two silently unpaired. Only expressible
 * since `select` took a list; a map couldn't say it.
 */
export class PairedQueryDuplicateAliasError extends Error {
  readonly alias: string;

  constructor(alias: string) {
    super(
      `A \`@expr/paired_query\` selects "${alias}" twice. Each metric is paired and read back ` +
        'by its own name, so every selected name has to be distinct.',
    );
    this.name = 'PairedQueryDuplicateAliasError';
    this.alias = alias;
  }

  static is(value: unknown): value is PairedQueryDuplicateAliasError {
    return value instanceof PairedQueryDuplicateAliasError;
  }
}

/**
 * Thrown when a `@expr/paired_query` select alias ends in the suffix a
 * same-window background rides under inside the generated SQL. The schema
 * reserves it too, so authored frames are caught by offline validation; this
 * covers a query built in code.
 */
export class PairedQueryColumnCollisionError extends Error {
  readonly derived: string;

  constructor(derived: string) {
    super(
      `A \`@expr/paired_query\` selects \`${derived}\`, but the \`__background\` suffix is reserved: ` +
        'it is the alias a same-window background rides under. Rename the select.',
    );
    this.name = 'PairedQueryColumnCollisionError';
    this.derived = derived;
  }

  static is(value: unknown): value is PairedQueryColumnCollisionError {
    return value instanceof PairedQueryColumnCollisionError;
  }
}

/**
 * Thrown when a query tag is used as a pipeline operator with SQL text or a
 * `{ sql }` object as its body. Both carry the source inside the SQL, which
 * has no slot for the incoming value, so only the structured form can name
 * it. The schema rejects these bodies in operator position; this covers a
 * step built in code. User-actionable: write the step as
 * `{ select, where, ... }`, or keep the SQL and name the source in a
 * standalone `from:`.
 */
export class QueryOperatorTextError extends Error {
  readonly tag: string;

  constructor(tag: string) {
    super(
      `\`${tag}\` as a pipeline operator requires the structured query form ` +
        `(\`select\` / \`where\` / \`group_by\` / a join): SQL text has no slot for the ` +
        `incoming value. Write the step as a structured query, or use the standalone form ` +
        `with an explicit \`from\`.`,
    );
    this.name = 'QueryOperatorTextError';
    this.tag = tag;
  }

  static is(value: unknown): value is QueryOperatorTextError {
    return value instanceof QueryOperatorTextError;
  }
}

/**
 * Thrown when a query SQL field or paired-query `background` contains
 * `@expr/handlebars` or `@expr/cel`. These expressions insert context values
 * into SQL text. Bind query values as `{name:Type}` parameters instead.
 */
export class SQLTextInterpolationError extends Error {
  readonly expression: string;
  readonly field: string;

  constructor(expression: string, field: string) {
    super(
      `\`${expression}\` in a query's \`${field}\` inserts values into SQL text. ` +
        `Bind each value as a {name:Type} parameter instead, e.g. \`Route = {route:String}\` ` +
        `with \`route\` in the block context.`,
    );
    this.name = 'SQLTextInterpolationError';
    this.expression = expression;
    this.field = field;
  }

  static is(value: unknown): value is SQLTextInterpolationError {
    return value instanceof SQLTextInterpolationError;
  }
}
