import isPlainObject from 'lodash-es/isPlainObject.js';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { isQueryExpressionNode, q } from '@noemata/sql/query_node.ts';
import type { QueryIdentifierObject } from '@noemata/sql/query_fragment.ts';
import { isQueryFragment, isQueryIdentifierObject } from '@noemata/sql/query_fragment.ts';
import type {
  QueryTableExpression,
  QueryGroupByClause,
  QueryJoinTag,
  QueryLimitClause,
  QueryOrderByClause,
  QueryOrderByNames,
  QuerySelectClause,
  QueryTableFunction,
  QueryWhereExpression,
} from '@noemata/sql/structured_query.ts';
import {
  isQueryTableFunction,
  joinTargetEntries,
  QUERY_JOIN_TAGS,
  queryTableFunctionSchema,
} from '@noemata/sql/structured_query.ts';
import { Table } from '@noemata/table/table.ts';
import type { Resolution, ResolutionOrNone } from '@noemata/std/resolution.ts';
import type { TimeBound } from '@noemata/std/timerange/timerange_types.ts';
import { isTimeUnit } from '@noemata/std/timerange/timerange_types.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import { isExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { AnyQueryExpression } from '@noemata/frames-schema/blocks/nodes/expressions/query/any_query_expression.ts';
import {
  isTaggedQuery,
  type TaggedQuery,
} from '@noemata/frames-schema/blocks/nodes/expressions/query/tagged_query.ts';
import { queryRelationValueSchema } from '@noemata/frames-schema/blocks/nodes/expressions/query/expression_structured_query.ts';
import type { CollectedExpression, Reconstruct } from '../resolve/walk_embedded_expressions.ts';
import { collectEmbeddedExpressions } from '../resolve/walk_embedded_expressions.ts';
import {
  FromRelationExpressionError,
  InvalidFromQueryError,
  InvalidGroupByValueError,
  InvalidLimitValueError,
  InvalidOrderByValueError,
  InvalidResolutionValueError,
  InvalidSelectValueError,
  InvalidTableReferenceError,
  InvalidTimeBoundValueError,
  InvalidWhereValueError,
  MaterializedCTEExpressionError,
  SQLTextInterpolationError,
} from './query_errors.ts';
import { mapRelationPositions, textsOf } from './relation_positions.ts';
import { findSQLTextInterpolations, SQL_TEXT_FIELDS } from './sql_text_interpolation.ts';

/**
 * Root path / identifier prefix for the synthetic table bindings this walk
 * lifts out of a `from:` slot (e.g. `__inline_from`, `__inline_from_from`,
 * `__inline_with_<name>_cte_from`). Internal — never authored by a user.
 * Callers that surface a binding failure use the inline-id set (not this
 * prefix) to tell synthetic bindings from authored context keys.
 */
export const INLINE_BINDING_PREFIX = '__inline';

// Step-2 escape pass — keeps `_` safe because step 1 already
// doubled every literal `_` to `__`, and re-escaping the doubles
// would defeat the round-trip.
const UNSAFE_IDENT_CHARS = /[^a-zA-Z0-9_]/g;

/**
 * Encode an arbitrary `with.<name>` key into a SQL-safe identifier
 * fragment that round-trips uniquely. Each literal `_` escapes as
 * `__`, and any other non-`[A-Za-z0-9_]` character becomes
 * `_x<hex>` — so distinct keys like `'a-b'` and `'a_b'` never
 * collide. The output stays deterministic and stable across renders.
 */
function sanitizeKey(key: string): string {
  return key.replace(/_/g, '__').replace(UNSAFE_IDENT_CHARS, (ch) => {
    const hex = ch.charCodeAt(0).toString(16).padStart(2, '0');
    return `_x${hex}`;
  });
}

/**
 * Coerce/validate the present value resolved from a `limit:`
 * expression. Mirrors the static `QueryLimitClause` shapes a literal
 * `limit` already accepts (number, `[limit, offset]` tuple, or
 * `{ limit, offset }`); a raw SQL fragment is intentionally rejected
 * because a "value" should be data, not SQL text.
 */
function validateResolvedLimit(value: unknown): QueryLimitClause {
  if (typeof value === 'number') {
    return value;
  }
  if (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'number' &&
    typeof value[1] === 'number'
  ) {
    return [value[0], value[1]];
  }
  if (isLimitOffsetObject(value)) {
    return { limit: value.limit, offset: value.offset };
  }
  throw new InvalidLimitValueError(value);
}

function isLimitOffsetObject(value: unknown): value is { limit: number; offset: number } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'limit' in value &&
    'offset' in value &&
    typeof (value as { limit: unknown }).limit === 'number' &&
    typeof (value as { offset: unknown }).offset === 'number'
  );
}

/**
 * Coerce/validate the present value resolved from an `order_by:`
 * expression. Accepts the data shapes a literal `order_by` already
 * takes — `{ by: { <column>: 'ASC' | 'DESC' } }` or `{ all: {} }` — plus
 * `undefined` for "no sort" (an expression-bound sort that is currently
 * inactive), which a `by` naming no column also spells. A raw SQL fragment is
 * rejected, mirroring `limit`: a resolved value should be data, not SQL text.
 */
function validateResolvedOrderBy(value: unknown): QueryOrderByClause | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (isPlainObject(value)) {
    const clause = value as Partial<QueryOrderByNames> & { all?: unknown };
    if (clause.all !== undefined) {
      return value as QueryOrderByClause;
    }
    if (clause.by !== undefined) {
      // A `by` naming no column is how a control spells "unsorted".
      return Object.keys(clause.by).length === 0 ? undefined : (value as QueryOrderByClause);
    }
  }
  throw new InvalidOrderByValueError(value);
}

/**
 * Whether a resolved `select` / `group_by` value has a shape that can
 * carry SQL text: a string (a column or dimension), an array (of items /
 * dimensions), or an object (an `alias -> expression` map or a `{ sql }`
 * fragment). A bare scalar that can't name a column — a number, boolean,
 * or null — is not. Unlike `limit` / `order_by`, a string *is* legitimate
 * here, since these positions hold SQL text.
 */
function isSqlTextClause(value: unknown): boolean {
  return typeof value === 'string' || Array.isArray(value) || isPlainObject(value);
}

/** Whether a text-clause value is empty — `''`, `[]`, or `{}` — i.e. names nothing. */
function isEmptyClause(value: unknown): boolean {
  if (typeof value === 'string') {
    return value.length === 0;
  }
  if (Array.isArray(value)) {
    return value.length === 0;
  }
  if (isPlainObject(value)) {
    return Object.keys(value as object).length === 0;
  }
  return false;
}

/**
 * Coerce/validate the present value resolved from a `select:` expression.
 * A `select` must name at least one column, so an empty clause (`{}`,
 * `[]`, `''`) is an error — unlike `group_by`, "select nothing" has no
 * meaning.
 */
function validateResolvedSelect(value: unknown): QuerySelectClause | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isSqlTextClause(value) || isEmptyClause(value)) {
    throw new InvalidSelectValueError(value);
  }
  return value as QuerySelectClause;
}

/**
 * Coerce/validate the present value resolved from a `group_by:`
 * expression. An empty grouping (an expression resolving to `{}`, `[]`,
 * or `''`) means "no grouping" — the clause is dropped — so a control can
 * toggle grouping off. A non-text value (number / boolean / null) is an
 * error.
 */
function validateResolvedGroupBy(value: unknown): QueryGroupByClause | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isSqlTextClause(value)) {
    throw new InvalidGroupByValueError(value);
  }
  if (isEmptyClause(value)) {
    return undefined;
  }
  return value as QueryGroupByClause;
}

/**
 * Coerce/validate the present value resolved from a `where:` expression: a
 * predicate string, a `{ sql, parameters }` fragment, or a node. An empty predicate
 * (`''`, or `undefined` from a slot that resolved to nothing) drops the clause,
 * which is how a control spells "no filter".
 *
 * Everything else throws rather than being ignored. Unlike `group_by`, where a
 * dropped clause only coarsens the grouping, a dropped predicate *widens* the
 * result set — so a malformed `where` must fail loudly instead of quietly
 * showing rows the author meant to exclude.
 */
function validateResolvedWhere(
  value: unknown,
): QueryWhereExpression | QueryExpressionNode | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value === 'string') {
    return value.length === 0 ? undefined : value;
  }
  if (isQueryFragment(value)) {
    return value;
  }
  // A `where:` expression that resolves to a pre-built node — an
  // `@expr/literal(node)` or an `@expr/case` whose branch is a node — passes
  // through here as one. A node handed to the slot directly bypasses this
  // validator, since the walker doesn't collect an expression to resolve.
  if (isQueryExpressionNode(value)) {
    return value;
  }
  throw new InvalidWhereValueError(value);
}

/**
 * Coerce/validate the present value resolved from a `resolution:`
 * expression: `'low'`, `'high'` or `'none'`, a level carrying a bucket-width
 * clamp (`{ high: { min_interval: { value: 1, unit: 'minutes' } } }`), or a
 * fixed width (`{ interval: { value: 5, unit: 'minutes' } }`). The per-tag
 * illegality of `'none'` on `@expr/timeseries_query` is enforced later, in
 * `lowerQueryExpression`, where the tag is known.
 */
function validateResolvedResolution(value: unknown): ResolutionOrNone | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === 'low' || value === 'high' || value === 'none') {
    return value;
  }
  if (isPlainObject(value)) {
    const fields = value as Record<string, unknown>;
    const [key, ...rest] = Object.keys(fields);
    if (rest.length === 0) {
      if ((key === 'low' || key === 'high') && isResolutionClamp(fields[key])) {
        return value as Resolution;
      }
      if (key === 'interval' && isBucketWidth(fields[key])) {
        return value as Resolution;
      }
    }
  }
  throw new InvalidResolutionValueError(value);
}

/**
 * Whether every bound present on a resolved clamp is a bucket width — a
 * positive whole number of a known time unit. Mirrors
 * `positiveTimeIntervalSchema`, which guards the same value when it is authored
 * literally: a width the schema would reject must not slip through because it
 * arrived from an expression instead. An unchecked unit is the quiet one —
 * `intervalToMs` would yield `NaN`, every comparison against it is false, and
 * the bound silently never applies.
 */
function isResolutionClamp(clamp: unknown): boolean {
  if (!isPlainObject(clamp)) {
    return false;
  }
  return Object.entries(clamp as Record<string, unknown>).every(
    ([bound, interval]) =>
      (bound === 'min_interval' || bound === 'max_interval') && isBucketWidth(interval),
  );
}

/** Whether a resolved value is a `{ value, unit }` interval usable as a width. */
function isBucketWidth(interval: unknown): boolean {
  if (!isPlainObject(interval)) {
    return false;
  }
  const { value, unit } = interval as { value?: unknown; unit?: unknown };
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && isTimeUnit(unit);
}

/**
 * Validate a single resolved `timerange` bound: an absolute unix-ms
 * `number`, a date-math / ISO `string`, or a `{ value, unit }` interval.
 * Date-math/ISO strings and intervals are resolved to absolute
 * milliseconds later, in `lowerQueryExpression`, where "now" is known.
 */
function validateResolvedBound(value: unknown): number | TimeBound {
  if (typeof value === 'number' || typeof value === 'string') {
    return value;
  }
  if (
    isPlainObject(value) &&
    typeof (value as { value?: unknown }).value === 'number' &&
    typeof (value as { unit?: unknown }).unit === 'string'
  ) {
    return value as TimeBound;
  }
  throw new InvalidTimeBoundValueError(value);
}

/**
 * Coerce/validate a resolved `timerange` option object. Only `start` and
 * `end` are expressible (via {@link validateResolvedBound}); `transform`
 * is left untouched. Runs only when the walk actually lifted an
 * expression out of the timerange (a fully-literal one passes through
 * unvalidated, exactly like the other positions).
 */
function validateResolvedTimerange(value: unknown): unknown {
  if (!isPlainObject(value)) {
    return value;
  }
  const timerange = value as Record<string, unknown>;
  return {
    ...timerange,
    ...(timerange.start !== undefined ? { start: validateResolvedBound(timerange.start) } : {}),
    ...(timerange.end !== undefined ? { end: validateResolvedBound(timerange.end) } : {}),
  };
}

/**
 * The value-position slots that resolve to a present value, mapped to
 * the validator that turns each resolved value into the literal the
 * SQL compiler (or, for `timerange` / `resolution`,
 * `lowerQueryExpression`) expects. Each is inlined only when it actually
 * carried an expression, so fully-literal slots pass through untouched.
 */
const VALUE_POSITIONS: Record<string, (value: unknown) => unknown> = {
  select: validateResolvedSelect,
  where: validateResolvedWhere,
  group_by: validateResolvedGroupBy,
  order_by: validateResolvedOrderBy,
  limit: validateResolvedLimit,
  resolution: validateResolvedResolution,
  timerange: validateResolvedTimerange,
};

const VALUE_POSITION_KEYS = Object.keys(VALUE_POSITIONS);

/**
 * The narrow shape this walk reads off a structured-query body: the
 * `from:` slot or the `union_all` arms, an optional `with` map of CTE/CSE
 * entries, and any value positions (`limit`, …) reached by key.
 */
type StructuredBody = {
  from?: unknown;
  union_all?: unknown[];
  with?: Record<string, { cte?: unknown; cse?: unknown; materialized?: true }>;
} & Record<string, unknown>;

/**
 * Outcome of {@link walkQueryExpressions}: the embedded sub-expressions
 * lifted out of a query tree, plus the reconstructor that rebuilds it.
 *
 * - `tableBindings` — non-query `from:` / `with.<name>.cte` expressions
 *   (`[id, expression]`), keyed by a stable, path-based identifier that
 *   the reconstructor leaves in the tree as a table reference (resolved
 *   late as an external table). The CTE of a `with.<name>.cte` leaf stays
 *   and reads that table.
 * - `valueExpressions` — value-position (`limit`, …) expressions, in
 *   walk order, ready to be compiled and `combineLatest`ed.
 * - `reconstruct` — given the resolved value-expression values (in walk
 *   order), rebuilds the query tree with table references inlined as
 *   identifiers and value positions inlined as validated literals.
 * - `fromBindingIds` — the identifiers in `tableBindings` that a `from:` slot,
 *   a `union_all` arm, or a join's `from` binds, as opposed to a
 *   `with.<name>.cte` leaf.
 * - `cteBindings` — the CTE name of each identifier in `tableBindings` that
 *   a `with.<name>.cte` expression binds.
 * - `texts` — the strings and object keys of the query, which no generated
 *   identifier occurs in.
 * - `tableValues` — table data in relation positions and CTE bodies of a
 *   returned query, keyed by the identifier the query reads.
 * - `withFromRelations` — the authored query with relations substituted in
 *   matching `from` slots.
 * - `skeleton` — the tree every reconstruction shares: table references
 *   inlined as `reconstruct` inlines them, and each value position that
 *   holds an expression left out. A lowering built from it puts a slot in
 *   each left-out `select`, `where`, `group_by`, `order_by`, and `limit`.
 *
 * Identifiers and walk order are stable across renders: both derive
 * from the structural path through the tree, not a render-order
 * counter, so re-walking an unchanged input yields the same shape.
 */
export interface WalkQueryExpressionsResult {
  tableBindings: Array<[string, AbstractExpression]>;
  valueExpressions: CollectedExpression[];
  reconstruct: (resolved: ReadonlyArray<unknown>) => AnyQueryExpression;
  fromBindingIds: ReadonlySet<string>;
  cteBindings: ReadonlyMap<string, string>;
  tableValues: ReadonlyArray<readonly [string, Table]>;
  texts: readonly string[];
  withFromRelations: (relations: ReadonlyMap<string, FromRelation>) => AnyQueryExpression;
  skeleton: AnyQueryExpression;
}

/**
 * A relation that a `from` expression returned: a value of the authored
 * relation schema (`QueryRelationValue`), or an `{ identifier }` part. The
 * query reads it the same as that value written in the slot.
 */
export type FromRelation = QueryTableExpression | TaggedQuery | QueryIdentifierObject;

/**
 * Returns the relation `value` holds, or `undefined` when `value` is a `Table`
 * to read as an external table. Checks `value` against the authored relation
 * schema, and checks a returned query for embedded expressions. Text is read
 * as text written in the slot: a table name or a table function call.
 *
 * @throws InvalidFromQueryError when a returned query does not match the query schema.
 * @throws InvalidTableReferenceError when any other value does not match the relation schema.
 * @throws FromRelationExpressionError when a tagged query holds an `@expr/*`
 * expression.
 */
export function fromRelation(id: string, value: unknown): FromRelation | undefined {
  if (value instanceof Table) {
    return undefined;
  }
  if (isQueryIdentifierObject(value)) {
    return value;
  }
  // A field set to `undefined`, such as an inactive `order_by`, is absent for
  // validation and for planning alike.
  const relation = withoutUndefinedFields(value);
  const issues = relationIssues(id, relation);
  if (issues.length > 0) {
    throw isTaggedQuery(relation)
      ? new InvalidFromQueryError(issues)
      : new InvalidTableReferenceError(id, value, 'from');
  }
  if (isTaggedQuery(relation)) {
    const collected = collectedFor(relation, []);
    walk(relation, id, collected);
    if (collected.tableBindings.length > 0 || collected.valueExpressions.length > 0) {
      throw new FromRelationExpressionError();
    }
  }
  return relation as FromRelation;
}

let relationValidator: ReturnType<typeof createValidatorFromSchema> | undefined;

/**
 * The ways `relation` does not match the authored relation schema
 * (`QueryRelationValue`), checked after converting runtime values to the
 * equivalent JSON values:
 *
 * - Table data and `{ identifier }` parts in the relation positions of a
 *   returned query become table names.
 * - Table data in a `with.<name>.cte` becomes SQL text.
 * - `bigint` values, such as UInt64 SQL parameters, become numbers.
 */
function relationIssues(id: string, relation: unknown): string[] {
  const checked = jsonValue(
    isTaggedQuery(relation)
      ? mapRelationPositions(relation, {
          position: (value) =>
            value instanceof Table ? id : isQueryIdentifierObject(value) ? value.identifier : value,
          cte: (value) => (value instanceof Table ? `SELECT * FROM ${id}` : value),
        })
      : relation,
  );
  relationValidator ??= createValidatorFromSchema(queryRelationValueSchema);
  const result = relationValidator.validate(checked);
  return result.valid
    ? []
    : result.errors.map(({ instanceLocation, error }) => `${instanceLocation}: ${error}`);
}

/** Returns `value` with each `bigint` replaced by a number, and fields set to `undefined` omitted. */
function jsonValue(value: unknown): unknown {
  return mapPlainValue(value, (leaf) => (typeof leaf === 'bigint' ? Number(leaf) : leaf));
}

/** Returns `value` with the plain-object fields set to `undefined` omitted. */
function withoutUndefinedFields(value: unknown): unknown {
  return mapPlainValue(value, (leaf) => leaf);
}

/**
 * Rebuilds the plain objects and arrays of `value`, leaving out object fields
 * set to `undefined` and replacing every other value by `leaf`. Values other
 * than plain objects and arrays, such as table data, are passed to `leaf`
 * whole.
 */
function mapPlainValue(value: unknown, leaf: (value: unknown) => unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => mapPlainValue(item, leaf));
  }
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).flatMap(([key, item]) =>
        item === undefined ? [] : [[key, mapPlainValue(item, leaf)]],
      ),
    );
  }
  return leaf(value);
}

let tableFunctionValidator: ReturnType<typeof createValidatorFromSchema> | undefined;

/**
 * Returns `value` when it matches the `{ table_function }` schema after
 * {@link jsonValue} converts its values. This allows `bigint` SQL parameters.
 *
 * @throws InvalidTableReferenceError when it does not.
 */
function validTableFunction(id: string, value: QueryTableFunction): QueryTableFunction {
  tableFunctionValidator ??= createValidatorFromSchema(queryTableFunctionSchema);
  if (!tableFunctionValidator.validate(jsonValue(value)).valid) {
    throw new InvalidTableReferenceError(id, value, 'from');
  }
  return value;
}

/**
 * Walk an `AnyQueryExpression` and lift every embedded `@expr/*`
 * sub-expression out of the tree.
 *
 * Query positions (`from:`, a `union_all` arm, `with.<name>.cte`):
 * - A {@link TaggedQuery} (`{ query | … : … }`) is recursed into as a
 *   sub-query so deeply nested sub-expressions are caught too, and the
 *   reconstructor preserves the tag.
 * - Any `@expr/*` expression — a query expression included — is evaluated
 *   as a binding. A `from:` result can be table data or a relation; a CTE
 *   result must be table data. A `from:` binding uses a path-based id (e.g.
 *   `__inline_from`, `__inline_from_from` for nested, `__inline_union_all_1`
 *   for the second arm of a union) that the reconstructor uses as a table
 *   reference; a `with.<name>.cte` binding uses a path-based id (e.g.
 *   `__inline_with_events_cte`) that the CTE body reads, so the CTE name
 *   stays local to its level. Table data in a returned query's CTE binds
 *   the same way.
 *
 * Value positions (`limit`, …):
 * - Embedded expressions are collected (via the shared
 *   {@link collectEmbeddedExpressions} walk) and the reconstructor
 *   inlines their resolved present values, validated per position.
 *   These can't be parameterised, so they resolve to a literal.
 */
export function walkQueryExpressions(expr: AnyQueryExpression): WalkQueryExpressionsResult {
  return walkWith(expr, collectedFor(expr, []));
}

/**
 * Walks a query after relation results were substituted by `walked`. Generated
 * identifiers avoid text in both queries, so each remaining binding keeps
 * its original identifier unless a relation contains that identifier.
 */
export function walkSubstitutedQuery(
  expr: AnyQueryExpression,
  walked: WalkQueryExpressionsResult,
): WalkQueryExpressionsResult {
  return walkWith(expr, collectedFor(expr, walked.texts));
}

function walkWith(expr: AnyQueryExpression, collected: Collected): WalkQueryExpressionsResult {
  const { texts } = collected;
  const { tableBindings, valueExpressions, fromBindingIds, cteBindings, tableValues } = collected;
  // The top node is always an `@expr/*` query (never a bare tagged query), so
  // its reconstruction is an `AnyQueryExpression`; only nested `from:` / `cte`
  // slots below it may reconstruct as `TaggedQuery`.
  const walked = walk(expr, INLINE_BINDING_PREFIX, collected);
  const reconstruct = walked.reconstruct as WalkQueryExpressionsResult['reconstruct'];
  const withFromRelations = walked.substitute as WalkQueryExpressionsResult['withFromRelations'];
  const skeleton = walked.skeleton as AnyQueryExpression;
  if (valueExpressions.length > 0) {
    return {
      tableBindings,
      valueExpressions,
      reconstruct,
      fromBindingIds,
      cteBindings,
      tableValues,
      texts,
      withFromRelations,
      skeleton,
    };
  }
  // Without value expressions, cache the reconstructed tree so lowering can
  // reuse the expression object across calls.
  let reconstructed: AnyQueryExpression | undefined;
  return {
    tableBindings,
    valueExpressions,
    reconstruct: (resolved) => (reconstructed ??= reconstruct(resolved)),
    fromBindingIds,
    cteBindings,
    tableValues,
    texts,
    withFromRelations,
    skeleton,
  };
}

/** The sub-expressions a walk lifts out, collected across its levels. */
interface Collected {
  tableBindings: Array<[string, AbstractExpression]>;
  valueExpressions: CollectedExpression[];
  fromBindingIds: Set<string>;
  cteBindings: Map<string, string>;
  /** Each bound `from` expression with its binding id, so an equal expression reuses the binding. */
  fromExpressions: Array<{ expression: AbstractExpression; id: string }>;
  /**
   * Table data in the relation positions and `with.<name>.cte` bodies of a
   * returned query, by the identifier the query reads.
   */
  tableValues: Array<[string, Table]>;
  /** The strings and object keys of the walked query, which no generated identifier occurs in. */
  texts: readonly string[];
  /** The identifiers the walk generated. */
  generated: Set<string>;
}

/** An empty {@link Collected} for a walk of `query`. */
function collectedFor(
  query: AnyQueryExpression | TaggedQuery,
  reserved: readonly string[],
): Collected {
  return {
    tableBindings: [],
    valueExpressions: [],
    fromBindingIds: new Set(),
    cteBindings: new Map(),
    fromExpressions: [],
    tableValues: [],
    texts: textsOf(query, [...reserved]),
    generated: new Set(),
  };
}

/**
 * Returns `path`, or `path` with the first `_<n>` suffix, such that the
 * identifier occurs in none of the query's texts and differs from the
 * identifiers the walk generated before. A query whose SQL text reads
 * `__inline_from` therefore gets another identifier for its `from` binding.
 */
function generatedId(path: string, collected: Collected): string {
  let id = path;
  for (
    let suffix = 1;
    collected.generated.has(id) || collected.texts.some((text) => text.includes(id));
    suffix++
  ) {
    id = `${path}_${suffix}`;
  }
  collected.generated.add(id);
  return id;
}

/**
 * A walked query position: how each reconstruction rebuilds it, the skeleton
 * it contributes, and the authored position with `from:` relations
 * substituted.
 */
interface Walked {
  reconstruct: (resolved: ReadonlyArray<unknown>) => unknown;
  skeleton: unknown;
  substitute: (relations: ReadonlyMap<string, FromRelation>) => unknown;
}

/** A position the walk leaves as authored. */
function fixed(value: unknown): Walked {
  return { reconstruct: () => value, skeleton: value, substitute: () => value };
}

/** A `with` entry's contribution to the reconstructed clause. */

function walk(expr: AnyQueryExpression | TaggedQuery, path: string, collected: Collected): Walked {
  const { tableBindings, valueExpressions } = collected;
  const { type, value } = fromExternalVariant(expr);

  // Plain text / `{ sql, parameters? }` body — nothing to lift.
  if (isQueryFragment(value)) {
    return fixed(expr);
  }

  const structured = value as StructuredBody;

  for (const field of SQL_TEXT_FIELDS) {
    if (field in structured) {
      const [found] = findSQLTextInterpolations(structured[field], `/${field}`);
      if (found !== undefined) {
        throw new SQLTextInterpolationError(found.expression, field);
      }
    }
  }

  // `from:` — recurse a nested query, bind an expression, or pass a relation
  // part or plain table reference through. Absent only for a `QueryObject` +
  // options body that slipped past `isQueryFragment`.
  const fromPlan =
    'from' in structured ? planFromSlot(structured.from, `${path}_from`, collected) : undefined;

  // Each union arm is a query position like `from:`, planned under its index.
  const armPlans = structured.union_all?.map((arm, index) =>
    planFromSlot(arm, `${path}_union_all_${index}`, collected),
  );

  // Each join target's `from` is a query position, so nested queries recurse
  // and expressions, relation parts, and table references follow the same
  // rules as the top-level `from`. The join key (`inner_join` / …) and target
  // list are preserved.
  let joinPlan:
    | {
        tag: QueryJoinTag;
        list: boolean;
        targets: { target: Record<string, unknown>; fromPlan: Walked | undefined }[];
      }
    | undefined;
  for (const tag of QUERY_JOIN_TAGS) {
    const authored = structured[tag];
    if (authored === undefined) {
      continue;
    }
    joinPlan = {
      tag,
      list: Array.isArray(authored),
      targets: joinTargetEntries(authored).map(({ target, segment }) => {
        const fields = target as Record<string, unknown>;
        return {
          target: fields,
          fromPlan:
            'from' in fields
              ? planFromSlot(
                  fields.from,
                  `${path}_${tag}${segment === '' ? '' : `_${segment}`}_from`,
                  collected,
                )
              : undefined,
        };
      }),
    };
    break;
  }

  // `with.<name>` — recurse query CTEs, bind table data and expression CTE
  // bodies as external tables the CTE reads, pass CSE / literal CTEs through.
  const withPlans: Array<{ name: string } & Walked> = structured.with
    ? Object.entries(structured.with).map(([name, entry]): { name: string } & Walked => {
        if ('cse' in entry) {
          return { name, ...fixed(entry) };
        }
        if (isTaggedQuery(entry.cte)) {
          const ctePath = `${path}_with_${sanitizeKey(name)}_cte`;
          const cte = walk(entry.cte, ctePath, collected);
          return {
            name,
            reconstruct: (resolved) => ({ ...entry, cte: cte.reconstruct(resolved) }),
            skeleton: { ...entry, cte: cte.skeleton },
            substitute: (relations) => ({ ...entry, cte: cte.substitute(relations) }),
          };
        }
        if (entry.cte instanceof Table || isExpression(entry.cte)) {
          if (entry.materialized === true) {
            throw new MaterializedCTEExpressionError(name);
          }
          // The CTE keeps its name, which is local to its level, and reads
          // the table data from an external table with a generated name.
          const id = generatedId(`${path}_with_${sanitizeKey(name)}_cte`, collected);
          if (entry.cte instanceof Table) {
            collected.tableValues.push([id, entry.cte]);
          } else {
            tableBindings.push([id, entry.cte]);
            collected.cteBindings.set(id, name);
          }
          const reading = { ...entry, cte: { unbound_query: { from: id } } };
          return {
            name,
            reconstruct: () => reading,
            skeleton: reading,
            substitute: () => entry,
          };
        }
        return { name, ...fixed(entry) };
      })
    : [];

  // Value positions — collect embedded expressions; validate a slot's
  // result only when it actually carried an expression (a literal
  // `limit`, including a raw fragment, stays untouched).
  const valueReconstructs = new Map<string, Reconstruct>();
  const carried = new Set<string>();
  for (const key of VALUE_POSITION_KEYS) {
    if (!(key in structured)) {
      continue;
    }
    const before = valueExpressions.length;
    const inner = collectEmbeddedExpressions(structured[key], `${path}_${key}`, valueExpressions);
    const validate = VALUE_POSITIONS[key];
    if (valueExpressions.length > before) {
      carried.add(key);
      valueReconstructs.set(key, (resolved) => validate(inner(resolved)));
    } else {
      valueReconstructs.set(key, inner);
    }
  }

  /** The level's body with each query position built by `part`. */
  const build = (part: (walked: Walked) => unknown): Record<string, unknown> => {
    const body: Record<string, unknown> = { ...structured };
    if (fromPlan) {
      body.from = part(fromPlan);
    }
    if (armPlans) {
      body.union_all = armPlans.map(part);
    }
    if (joinPlan) {
      const targets = joinPlan.targets.map(({ target, fromPlan: targetFrom }) =>
        targetFrom ? { ...target, from: part(targetFrom) } : target,
      );
      body[joinPlan.tag] = joinPlan.list ? targets : targets[0];
    }
    if (structured.with) {
      body.with = Object.fromEntries(withPlans.map((plan) => [plan.name, part(plan)]));
    }
    return body;
  };

  const skeleton = build((walked) => walked.skeleton);
  for (const key of carried) {
    delete skeleton[key];
  }

  return {
    reconstruct: (resolved) => {
      const body = build((walked) => walked.reconstruct(resolved));
      for (const [key, reconstruct] of valueReconstructs) {
        body[key] = reconstruct(resolved);
      }
      return { [type]: body } as AnyQueryExpression | TaggedQuery;
    },
    skeleton: { [type]: skeleton },
    substitute: (relations) => ({ [type]: build((walked) => walked.substitute(relations)) }),
  };
}

/**
 * Plan a `from:` slot:
 *
 * - Recurse a {@link TaggedQuery} as a sub-query.
 * - Bind an `@expr/*` expression (including a query expression) under an
 *   identifier. Its result can be table data or a relation. Equal expressions
 *   in `from` positions share one binding.
 * - Read an `{ identifier }` part as an identifier node, and validate a
 *   `{ table_function }` part. A relation that a `from` expression returned
 *   carries these parts in its nested positions.
 * - Pass a plain table reference through unchanged.
 */
function planFromSlot(from: unknown, id: string, collected: Collected): Walked {
  if (isTaggedQuery(from)) {
    return walk(from, id, collected);
  }
  if (isExpression(from)) {
    const bound =
      collected.fromExpressions.find(({ expression }) => isSameExpression(expression, from))?.id ??
      bindFromExpression(from, generatedId(id, collected), collected);
    return {
      reconstruct: () => bound,
      skeleton: bound,
      substitute: (relations) => relations.get(bound) ?? from,
    };
  }
  if (from instanceof Table) {
    const bound = generatedId(id, collected);
    collected.tableValues.push([bound, from]);
    return { reconstruct: () => bound, skeleton: bound, substitute: () => from };
  }
  if (isQueryIdentifierObject(from)) {
    const node = q.uncached.ident(from.identifier);
    return { reconstruct: () => node, skeleton: node, substitute: () => from };
  }
  if (isQueryTableFunction(from)) {
    return fixed(validTableFunction(id, from));
  }
  return fixed(from);
}

/** Adds `expression` to the binding for a `from` position and returns its identifier. */
function bindFromExpression(expression: AbstractExpression, id: string, collected: Collected) {
  collected.tableBindings.push([id, expression]);
  collected.fromBindingIds.add(id);
  collected.fromExpressions.push({ expression, id });
  return id;
}

/**
 * Whether two authored expressions are equal, including the order of the keys
 * of each object: the order of `select.as` keys is the column order. Values
 * other than plain objects and arrays, such as an observable in `@expr/raw`,
 * are equal only when they are the same value.
 */
function isSameExpression(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (Array.isArray(a)) {
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => isSameExpression(item, b[index]))
    );
  }
  if (!isPlainObject(a) || !isPlainObject(b)) {
    return false;
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  const otherKeys = Object.keys(right);
  return (
    keys.length === otherKeys.length &&
    keys.every((key, index) => key === otherKeys[index] && isSameExpression(left[key], right[key]))
  );
}
