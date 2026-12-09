import { MAX_NESTING_DEPTH } from '../plan/plan_nesting_depth.ts';
import { nodeAccounting } from '../node_accounting.ts';
import { PlanCodeBuilder } from '../plan/plan_code.ts';
import { JOIN_ON_EXPRESSION } from '../plan/plan_refusals.ts';
import { ok, remote, remoteFor, type Result } from '../plan/plan_result.ts';
import type { InMemoryLiteral, StatementPlan } from '../plan/query_plan.ts';
import {
  NO_WITH_NAMES,
  type PlanExpr,
  type UntypedJoin,
  type UntypedQuery,
  type UntypedRowSelect,
  type UntypedSource,
  type UntypedWithNames,
} from '../plan/untyped_plan.ts';
import { NO_CURSOR, type Cursor } from './cursor.ts';
import { CursorRangeError } from './cursor_errors.ts';
import type { FragmentPrograms } from './fragment_programs.ts';
import { needsAggregation, planAggregateSelect } from './plan_aggregation.ts';
import { PlanArrayJoin } from './plan_array_join.ts';
import { createExpressionPlanner, planPredicate } from './plan_expression.ts';
import { planOrderBy } from './plan_order_by.ts';
import type { ParameterReads } from './parameter_reads.ts';
import { PlanParameters } from './plan_parameters.ts';
import { planProjectionList } from './plan_projection.ts';
import { planRowCount } from './plan_row_count.ts';
import { readsItself, SelectScope, withNames } from './select_scope.ts';
import type { StatementPlanContext } from './statement_plan_context.ts';
import type { JoinKind, StatementReader } from './statement_reader.ts';

/** A plan of a statement and the execution parameters it runs with. */
export interface PlannedStatement {
  readonly plan: StatementPlan;
  /** The value of each statement parameter the plan reads, by execution parameter index. */
  readonly parameters: readonly InMemoryLiteral[];
  /** The reads of the parameter values that decided the plan, which replay the planning for other values. */
  readonly reads: ParameterReads;
}

/**
 * Plans the statement AST that `reader` reads, over supplied tables, or
 * returns a remote reason. A remote result carries the
 * planner keyword and any dialect refusal keywords. Every source and
 * expression must be supported; the typer checks the tables, names and
 * types against the inputs (see `specializeInMemoryPlan`). A statement
 * parameter is a value hole: `values` holds the statement's parameter values
 * by position. A value determines whether its hole plans and, when it does,
 * the hole's type. The plan runs with the parameters returned beside it.
 * `programs` keeps the programs of the statement's kept fragments.
 *
 * A statement with more regions or composition environments than a cursor
 * addresses plans as remote with the keyword `cursor_range`. A statement
 * that cannot be read at all is an error of its caller, which the reader
 * throws: a disposed or unknown region, or a fragment whose chunk was freed.
 */
export function planStatementAST(
  reader: StatementReader,
  values: readonly unknown[],
  programs: FragmentPrograms,
): PlannedStatement {
  nodeAccounting?.engine?.beginPlanning();
  const ctx: StatementPlanContext = {
    reader,
    refusals: new Set<string>(),
    parameters: new PlanParameters(values),
    code: new PlanCodeBuilder(),
    bindings: [],
    fragments: [],
    programs,
    constants: 0,
  };
  let result: Result<UntypedQuery>;
  try {
    result = planStatement(reader.root, ctx, null, 0);
  } catch (error) {
    if (!CursorRangeError.is(error)) {
      throw error;
    }
    result = remote('cursor_range', error.message);
  }
  return {
    plan:
      'remote' in result
        ? { remote: { ...result.remote, refusals: [...ctx.refusals] } }
        : {
            statement: {
              dialect: reader.dialect,
              code: ctx.code.finish(),
              query: result.ok,
              bindings: ctx.bindings,
              fragments: ctx.fragments,
              settings: reader.ruleSettings,
              refusals: [...ctx.refusals],
            },
          },
    parameters: ctx.parameters.parameters(),
    reads: ctx.parameters.reads(),
  };
}

/** A query at any depth: the root, or a query in `FROM` position, read inside `enclosing`. */
function planStatement(
  query: Cursor,
  ctx: StatementPlanContext,
  enclosing: SelectScope | null,
  depth: number,
): Result<UntypedQuery> {
  if (depth > MAX_NESTING_DEPTH) {
    return remote(
      'nesting_depth',
      `query nesting depth exceeds the in-memory planning limit of ${MAX_NESTING_DEPTH}`,
    );
  }
  const { reader } = ctx;
  const form = reader.queryForm(query);
  if (form === 'set_operation') {
    return planUnionAll(query, reader.armCount(query) - 1, ctx, enclosing, depth);
  }
  if (form !== 'select') {
    return remote('statement_kind', 'a statement of this form is not supported in memory');
  }
  return planSelect(query, ctx, enclosing, depth);
}

/** The clauses of a select the plan models; a select with any other clause is not read as a select. */
function planSelect(
  select: Cursor,
  ctx: StatementPlanContext,
  enclosing: SelectScope | null,
  depth: number,
): Result<UntypedQuery> {
  const { reader } = ctx;
  const clauses = new SelectScope(reader, select, 'clauses', enclosing);
  const withClause = checkScalarWith(select, reader);
  if ('remote' in withClause) {
    return withClause;
  }
  if (reader.distinct(select)) {
    return remote('distinct', 'DISTINCT is not supported in memory');
  }
  if (reader.namedWindows(select)) {
    return remote('window_clause', 'WINDOW is not supported in memory');
  }
  const from = reader.from(select);
  if (from === NO_CURSOR) {
    return remote('missing_from', 'SELECT without a FROM clause is not supported in memory');
  }
  const names = withNames(reader, clauses);
  const sources = new SelectScope(reader, select, 'sources', enclosing);
  const sourceResult = planFrom(from, clauses, sources, names, ctx, depth);
  if ('remote' in sourceResult) {
    return sourceResult;
  }
  const source = sourceResult.ok;
  const arrayJoin = new PlanArrayJoin(ctx, clauses);
  return arrayJoin.checked(
    needsAggregation(select, clauses, names, ctx)
      ? planAggregateSelect(select, source, names, ctx, clauses, arrayJoin)
      : planRowSelect(select, source, names, ctx, clauses, arrayJoin),
  );
}

/**
 * Refuses a select whose WITH clause the planner does not support: a WITH
 * clause the dialect's scalar WITH mode does not read, a recursive one, a
 * table binding, two scalar bindings of one name, and a scalar binding named
 * like a select alias of another value.
 */
function checkScalarWith(select: Cursor, reader: StatementReader): Result<null> {
  const entries = reader.withEntries(select);
  if (entries === NO_CURSOR) {
    return ok(null);
  }
  if (reader.scalarWith === 'disabled' || reader.withRecursive(select)) {
    return remote('scalar_with_scope', 'scalar WITH scope semantics are not supported in memory');
  }
  const names: string[] = [];
  for (let index = 0, length = reader.length(entries); index < length; index++) {
    const name = reader.withScalarName(reader.element(entries, index));
    if (name === undefined) {
      return remote('table_with', 'table WITH bindings are not supported in memory');
    }
    if (names.includes(name)) {
      return remote(
        'duplicate_scalar_with',
        'duplicate scalar WITH bindings are not supported in memory',
      );
    }
    names.push(name);
  }
  const items = reader.items(select);
  for (let index = 0, length = reader.length(items); index < length; index++) {
    const item = reader.element(items, index);
    const alias = reader.itemForm(item) === 'expression' ? reader.itemAlias(item) : undefined;
    if (alias !== undefined && names.includes(alias) && !readsItself(reader, item)) {
      return remote(
        'scalar_with_alias_conflict',
        'SELECT aliases conflicting with scalar WITH bindings are not supported in memory',
      );
    }
  }
  return ok(null);
}

/** The clauses of a select without aggregation, over the planned `source`. */
function planRowSelect(
  select: Cursor,
  source: UntypedSource,
  names: UntypedWithNames,
  ctx: StatementPlanContext,
  scope: SelectScope,
  arrayJoin: PlanArrayJoin,
): Result<UntypedQuery> {
  const { reader } = ctx;
  const projection = planProjectionList(
    reader.items(select),
    'join' in source,
    ctx,
    scope,
    arrayJoin,
  );
  if ('remote' in projection) {
    return projection;
  }
  const limit = planRowCount(reader.limit(select), 'LIMIT', ctx);
  if ('remote' in limit) {
    return limit;
  }
  const offset = planRowCount(reader.offset(select), 'OFFSET', ctx);
  if ('remote' in offset) {
    return offset;
  }
  let sorts: UntypedRowSelect['sorts'] = [];
  const orderBy = reader.orderBy(select);
  if (reader.length(orderBy) > 0) {
    const planned = planOrderBy(orderBy, ctx, scope);
    if ('remote' in planned) {
      return planned;
    }
    sorts = planned.ok;
  }
  let where: PlanExpr | null = null;
  const whereClause = reader.where(select);
  if (whereClause !== NO_CURSOR) {
    const predicate = planPredicate(whereClause, ctx, scope, arrayJoin.resolver(NO_CURSOR));
    if ('remote' in predicate) {
      return predicate;
    }
    where = predicate.ok;
  }
  return ok({
    rows: {
      source,
      with: names,
      array_join: arrayJoin.array,
      where,
      items: projection.ok,
      sorts,
      slice:
        limit.ok !== null || offset.ok !== null
          ? { offset: offset.ok ?? 0, limit: limit.ok }
          : null,
    },
  });
}

/**
 * The arms 0 to `last` of the set operation chain at `query` as a select of
 * every column of a `union_all` source, which reads its two arms by
 * position: the chain before `last`, and the arm at `last`. Another set
 * operator or quantifier stays remote; an arm's own clauses plan with the
 * arm.
 */
function planUnionAll(
  query: Cursor,
  last: number,
  ctx: StatementPlanContext,
  enclosing: SelectScope | null,
  depth: number,
): Result<UntypedQuery> {
  const { reader } = ctx;
  if (last === 0) {
    return planStatement(reader.arm(query, 0), ctx, enclosing, depth);
  }
  if (depth > MAX_NESTING_DEPTH) {
    return remote(
      'nesting_depth',
      `query nesting depth exceeds the in-memory planning limit of ${MAX_NESTING_DEPTH}`,
    );
  }
  if (!reader.armIsUnionAll(query, last)) {
    return remote('set_operation', 'only UNION ALL is supported in memory');
  }
  if (reader.setOperationWith === 'every_query' && firstSelectHasWith(reader, query)) {
    // Planning each query of the chain on its own loses the entries that every query reads.
    return remote(
      'set_operation_with',
      "a WITH of a UNION ALL's first select is not supported in memory",
    );
  }
  const left = planUnionAll(query, last - 1, ctx, enclosing, depth + 1);
  if ('remote' in left) {
    return left;
  }
  const right = planStatement(reader.arm(query, last), ctx, enclosing, depth + 1);
  if ('remote' in right) {
    return right;
  }
  return ok({
    rows: {
      source: { union_all: { arms: [left.ok, right.ok] } },
      with: NO_WITH_NAMES,
      array_join: null,
      where: null,
      items: null,
      sorts: [],
      slice: null,
    },
  });
}

/** Whether the first select of the set operation chain at `query` has `WITH` entries. */
function firstSelectHasWith(reader: StatementReader, query: Cursor): boolean {
  let first = query;
  while (reader.queryForm(first) === 'set_operation') {
    first = reader.arm(first, 0);
  }
  return reader.queryForm(first) === 'select' && reader.length(reader.withEntries(first)) > 0;
}

/**
 * Plans the `FROM` relation at `relation` recursively. `clauses` is the
 * scope of the clauses of the select whose FROM holds the relation, in which
 * a join condition reads names; a nested query is read inside `sources`, and
 * `names` are that select's scalar WITH names.
 */
function planFrom(
  relation: Cursor,
  clauses: SelectScope,
  sources: SelectScope,
  names: UntypedWithNames,
  ctx: StatementPlanContext,
  depth: number,
): Result<UntypedSource> {
  if (depth > MAX_NESTING_DEPTH) {
    return remote('join_nesting', 'JOIN nesting exceeds the in-memory planning limit');
  }
  const { reader } = ctx;
  const alias = reader.relationAlias(relation) ?? null;
  if (alias !== null && reader.relationColumns(relation)) {
    return remote(
      'source_column_aliases',
      'a column-alias list on a FROM source is not supported in memory',
    );
  }
  const form = reader.relationForm(relation);
  if (form === 'join' || form === 'other') {
    const kind = form === 'join' ? reader.joinKind(relation) : undefined;
    return kind !== undefined && alias === null
      ? planJoin(relation, kind, clauses, sources, names, ctx, depth)
      : remote('opaque_source', 'JOIN or opaque FROM source semantics are not supported in memory');
  }
  if (form === 'table_function') {
    return remote('table_function', 'a table function is not supported in memory');
  }
  if (form === 'table') {
    const name = reader.tableName(relation);
    // The typer refuses a name that is not an input table.
    return name === undefined
      ? remote('qualified_table', 'a qualified table reference is not supported in memory')
      : ok({ external_table: { name, alias } });
  }
  const inner = planStatement(reader.relationQuery(relation), ctx, sources, depth + 1);
  return 'remote' in inner ? inner : ok({ subquery: { query: inner.ok, alias } });
}

/** Plans the binary join at `relation` of kind `kind`; its condition reads names in `clauses`. */
function planJoin(
  relation: Cursor,
  kind: JoinKind,
  clauses: SelectScope,
  sources: SelectScope,
  names: UntypedWithNames,
  ctx: StatementPlanContext,
  depth: number,
): Result<UntypedSource> {
  const { reader } = ctx;
  const left = planFrom(reader.joinLeft(relation), clauses, sources, names, ctx, depth + 1);
  const right = planFrom(reader.joinRight(relation), clauses, sources, names, ctx, depth + 1);
  if ('remote' in left) {
    return left;
  }
  if ('remote' in right) {
    return right;
  }
  const sides: Omit<UntypedJoin, 'on'> = { kind, left: left.ok, right: right.ok, with: names };
  if (kind === 'cross') {
    return ok({ join: { ...sides, on: null } });
  }
  const condition = reader.joinOn(relation);
  if (condition === NO_CURSOR) {
    return remote('join_using', 'JOIN USING is not supported in memory');
  }
  // ON reads names in the enclosing select's scope, restricted to this join's columns.
  const on = createExpressionPlanner(ctx, clauses, NO_CURSOR)(condition);
  return on === undefined ? remoteFor(JOIN_ON_EXPRESSION) : ok({ join: { ...sides, on } });
}
