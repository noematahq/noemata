import {
  AGGREGATE_ORDER_BY_EXPRESSION,
  GROUP_BY_EXPRESSION,
  HAVING_EXPRESSION,
  SELECT_AGGREGATE,
} from '../plan/plan_refusals.ts';
import { nodeAccounting } from '../node_accounting.ts';
import { ok, remote, remoteFor, type Result } from '../plan/plan_result.ts';
import {
  lastPart,
  unqualifiedName,
  type PlanExpr,
  type UntypedGroupedSelect,
  type UntypedQuery,
  type UntypedSource,
  type UntypedWithNames,
} from '../plan/untyped_plan.ts';
import { NO_CURSOR, type Cursor } from './cursor.ts';
import type { PlanArrayJoin } from './plan_array_join.ts';
import { isTextLiteral, TextRead } from './parameter_reads.ts';
import { createExpressionPlanner, isBoundParameter, planPredicate } from './plan_expression.ts';
import { planRowCount } from './plan_row_count.ts';
import { answerName, answeringAlias, type SelectScope } from './select_scope.ts';
import type { StatementPlanContext } from './statement_plan_context.ts';
import type { PlanExpressionRead } from './statement_reader.ts';

/**
 * Whether the select at `select` aggregates: it has a `GROUP BY` or a
 * `HAVING`, or an aggregate call in a select item, in a sort item, or in
 * the scalar WITH bodies they read, outside nested queries. A name that
 * reads an enclosing binding unless a source column has its name is read as
 * the column here, so the select does not aggregate through it; the typer
 * refuses the select when no column has the name.
 */
export function needsAggregation(
  select: Cursor,
  scope: SelectScope,
  names: UntypedWithNames,
  ctx: StatementPlanContext,
): boolean {
  const { reader } = ctx;
  if (reader.groupBy(select) !== NO_CURSOR || reader.having(select) !== NO_CURSOR) {
    return true;
  }
  // Only a binding the select declares itself is read here, so only a name
  // the select declares can read one.
  const { declared } = names;
  let readsAggregate: ((identifier: Cursor) => boolean) | null = null;
  if (declared.length > 0) {
    const active = new Set<string>();
    // Each binding is tested once; testing it per read is exponential in a
    // chain of bindings.
    const tested = new Map<string, boolean>();
    const test = (identifier: Cursor): boolean => {
      const path = reader.identifier(identifier);
      const name = unqualifiedName(path);
      if (name === undefined || !declared.includes(name)) {
        return false;
      }
      const answer = answerName(reader, path, scope, NO_CURSOR);
      if (!('binding' in answer) || answer.binding.column_first) {
        return false;
      }
      const known = tested.get(name);
      if (known !== undefined) {
        return known;
      }
      // A binding read inside its own body is a cycle.
      if (active.has(name)) {
        return true;
      }
      active.add(name);
      const result = reader.holdsAggregate(reader.withScalarBody(answer.binding.entry), test);
      active.delete(name);
      tested.set(name, result);
      return result;
    };
    readsAggregate = test;
  }
  const items = reader.items(select);
  for (let index = 0, length = reader.length(items); index < length; index++) {
    const item = reader.element(items, index);
    if (
      reader.itemForm(item) === 'expression' &&
      reader.holdsAggregate(reader.itemExpression(item), readsAggregate)
    ) {
      return true;
    }
  }
  const sorts = reader.orderBy(select);
  for (let index = 0, length = reader.length(sorts); index < length; index++) {
    if (
      reader.holdsAggregate(reader.sortExpression(reader.element(sorts, index)), readsAggregate)
    ) {
      return true;
    }
  }
  return false;
}

/** Whether the statement holds the parameter at `expression` with `value` as a string or a boolean literal. */
function isTextParameter(ctx: StatementPlanContext, expression: Cursor): boolean {
  const { reader, parameters } = ctx;
  const position = reader.parameterPosition(expression);
  const literals = reader.parameterLiterals(expression);
  const text = isTextLiteral(literals, parameters.values[position]);
  parameters.read(new TextRead(position, literals, text));
  nodeAccounting?.engine?.recordValueType(position, text ? 'text literal' : 'no text literal');
  return text;
}

/** Aggregation replaces the row scope with grouping keys and collected aggregate results. */
interface AggregationPlanner {
  /** The GROUP BY expressions, planned over the source rows. */
  keys: readonly PlanExpr[];
  /**
   * A planner over the grouped rows. An unqualified name that is one of
   * `outputs` reads the value of the select item with that output name
   * before the grouped keys and aggregates.
   */
  planGrouped(outputs: readonly string[]): PlanExpressionRead;
}

/**
 * Plans the grouping keys and expression planner for the select at `select`.
 * Grouping keys and aggregate arguments read `arrayJoin` elements over
 * source rows. On grouped rows, a call using the SELECT's array reads the
 * element only when the element is a grouping key.
 */
function createAggregationPlanner(
  select: Cursor,
  ctx: StatementPlanContext,
  scope: SelectScope,
  arrayJoin: PlanArrayJoin,
): Result<AggregationPlanner> {
  const { reader, code } = ctx;
  const element = arrayJoin.resolver(NO_CURSOR);
  const rowPlan = createExpressionPlanner(ctx, scope, NO_CURSOR, element);
  if (reader.groupingSets(select)) {
    return remote('grouping_sets', 'GROUPING SETS, ROLLUP and CUBE are not supported in memory');
  }
  const keys: PlanExpr[] = [];
  const groupBy = reader.groupBy(select);
  for (let index = 0, length = reader.length(groupBy); index < length; index++) {
    const key = reader.element(groupBy, index);
    const form = reader.expressionForm(key);
    // Integer GROUP BY expressions can denote SELECT positions in some dialects. A declared
    // parameter that the statement holds as a string or a boolean is a constant key.
    if (
      form === 'literal' ||
      (form === 'parameter' &&
        reader.parameterDeclared(key) &&
        isBoundParameter(ctx, key) &&
        !isTextParameter(ctx, key))
    ) {
      return remote(
        'group_by_position',
        'constant or positional GROUP BY is not supported in memory',
      );
    }
    // The dialect's scoping (`reader.scoping`) says whether a name is looked up in the
    // SELECT aliases before the source columns, so that `GROUP BY x` groups by the `AS x`
    // expression.
    const alias = form === 'identifier' ? answeringAlias(reader, key, scope) : NO_CURSOR;
    const planned = rowPlan(alias === NO_CURSOR ? key : reader.itemExpression(alias));
    if (planned === undefined) {
      return remoteFor(GROUP_BY_EXPRESSION);
    }
    keys.push(planned);
  }
  const aggregate = (expression: Cursor): PlanExpr | undefined => {
    const lowered = reader.aggregate(expression, rowPlan);
    if (lowered === undefined) {
      return undefined;
    }
    if ('refused' in lowered) {
      ctx.refusals.add(lowered.refused);
      return undefined;
    }
    const { op, arguments: args, filter } = lowered;
    // The operand planner plans each argument and the filter as a statement expression.
    if (args.some((argument) => typeof argument !== 'number')) {
      return undefined;
    }
    if (filter !== null && typeof filter !== 'number') {
      return undefined;
    }
    return code.aggregate(op, filter, args as readonly PlanExpr[]);
  };
  const planGrouped = (outputs: readonly string[]) =>
    createExpressionPlanner(ctx, scope, NO_CURSOR, (expression) => {
      const form = reader.expressionForm(expression);
      if (form === 'aggregate') {
        return aggregate(expression);
      }
      // On grouped rows, a call reads the array selected for the source rows.
      const read = arrayJoin.array === null ? undefined : element(expression);
      if (read !== undefined) {
        return read;
      }
      const name =
        form === 'identifier' ? unqualifiedName(reader.identifier(expression)) : undefined;
      const index = name === undefined ? -1 : outputs.indexOf(name);
      return index === -1 ? undefined : code.output(index);
    });
  return ok({ keys, planGrouped });
}

/**
 * Plans WHERE, aggregation, HAVING, output expressions, ordering, and
 * slicing of the select at `select` in SQL order. WHERE, grouping keys, and
 * aggregate arguments read `arrayJoin` elements over source rows. Other
 * clauses read elements over grouped rows only when the elements are
 * grouping keys.
 */
export function planAggregateSelect(
  select: Cursor,
  source: UntypedSource,
  names: UntypedWithNames,
  ctx: StatementPlanContext,
  scope: SelectScope,
  arrayJoin: PlanArrayJoin,
): Result<UntypedQuery> {
  const { reader } = ctx;
  const grouped = createAggregationPlanner(select, ctx, scope, arrayJoin);
  if ('remote' in grouped) {
    return grouped;
  }
  const { keys, planGrouped } = grouped.ok;
  const plan = planGrouped([]);
  const items: UntypedGroupedSelect['items'][number][] = [];
  const outputs: string[] = [];
  const list = reader.items(select);
  for (let index = 0, length = reader.length(list); index < length; index++) {
    const item = reader.element(list, index);
    const itemForm = reader.itemForm(item);
    if (itemForm === 'star' || itemForm === 'qualified_star') {
      return remote(
        'select_star_aggregation',
        'SELECT * with GROUP BY or aggregation is not supported in memory',
      );
    }
    if (itemForm === 'other') {
      return remote(
        'projection_item',
        'a select item the dialect cannot read is not supported in memory',
      );
    }
    const alias = reader.itemAlias(item);
    const expression = reader.itemExpression(item);
    const identifier = reader.expressionForm(expression) === 'identifier';
    const output =
      alias ??
      (identifier ? lastPart(reader.identifier(expression)) : reader.aggregateOutput(expression));
    if (output === undefined || outputs.includes(output)) {
      return remote(
        'aggregate_output_names',
        'aggregate projections require unique output names and aliases for expressions',
      );
    }
    const value = plan(expression);
    if (value === undefined) {
      return remoteFor(SELECT_AGGREGATE);
    }
    items.push({
      output,
      expression: value,
      unaliased_name: alias === undefined && identifier,
    });
    outputs.push(output);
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
  // Plans a name from the SELECT aliases before the source columns, for a dialect whose scoping
  // (`reader.scoping`) answers a name of HAVING with an alias.
  const planAliased = planGrouped(outputs);
  let having: PlanExpr | null = null;
  const havingClause = reader.having(select);
  if (havingClause !== NO_CURSOR) {
    const value = (reader.scoping.expression.includes('alias') ? planAliased : plan)(havingClause);
    if (value === undefined) {
      return remoteFor(HAVING_EXPRESSION);
    }
    having = value;
  }
  const orderBy: { expression: PlanExpr; desc: boolean }[] = [];
  const sorts = reader.orderBy(select);
  for (let index = 0, length = reader.length(sorts); index < length; index++) {
    const sort = reader.element(sorts, index);
    const sortExpression = reader.sortExpression(sort);
    if (reader.sortNulls(sort) || reader.expressionForm(sortExpression) === 'literal') {
      return remote(
        'order_by_form',
        'explicit NULL ordering and positional ORDER BY are not supported in memory',
      );
    }
    const value = planAliased(sortExpression);
    if (value === undefined) {
      return remoteFor(AGGREGATE_ORDER_BY_EXPRESSION);
    }
    orderBy.push({ expression: value, desc: reader.sortDescending(sort) });
  }
  const limit = planRowCount(reader.limit(select), 'LIMIT', ctx);
  const offset = planRowCount(reader.offset(select), 'OFFSET', ctx);
  if ('remote' in limit) {
    return limit;
  }
  if ('remote' in offset) {
    return offset;
  }
  return ok({
    grouped: {
      source,
      with: names,
      array_join: arrayJoin.array,
      keys,
      items,
      where,
      having,
      order_by: orderBy,
      slice:
        limit.ok !== null || offset.ok !== null
          ? { offset: offset.ok ?? 0, limit: limit.ok }
          : null,
      argument_evaluation: reader.aggregateArgumentEvaluation,
      signed_zeros: reader.signedZeros,
    },
  });
}
