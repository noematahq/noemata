import { ControlFlowError } from '@noemata/std/control_flow_error.ts';
import type {
  QueryAggregateArguments,
  QueryNativeNode,
  QueryBinaryOperator,
  QueryExpressionNode,
  QueryGroupingElementNode,
  QueryInSource,
  QueryJoinCondition,
  QueryNode,
  QueryNullsOrder,
  QueryQueryExpressionNode,
  QuerySyntaxNode,
  QueryRelationNode,
  QueryRowCount,
  QuerySelectItemNode,
  QuerySelectNode,
  QuerySetOperator,
  QuerySetQuantifier,
  QuerySortDirection,
  QuerySortNode,
  QueryTableNode,
  QueryUnaliasedRelationNode,
  QueryWindowFrame,
  QueryWindowFrameBound,
  QueryWindowNode,
  QueryWithEntryNode,
  QueryRenderContext,
  RenderedLevel,
  QueryBuilder,
  QuerySortItemNode,
  QueryIdentifierNode,
  QuerySelectListItemNode,
} from '@noemata/sql/query_node.ts';
import { q } from '@noemata/sql/query_node.ts';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import {
  castLogicalType,
  CLICKHOUSE_INTERVAL_UNITS as INTERVAL_UNITS,
  CLICKHOUSE_TYPE_NAMES,
  logicalType,
} from './logical_type_names.ts';
import type {
  ClickHouseExpression,
  ClickHouseFrameBound,
  ClickHouseIdentifier,
  ClickHouseIdentifierPart,
  ClickHouseNode,
  ClickHouseQueryExpression,
  ClickHouseRelation,
  ClickHouseSelect,
  ClickHouseSetOperator,
  ClickHouseSort,
  ClickHouseWindowSpec,
  ClickHouseGroupingElement,
} from './ast.ts';
import { isAggregateCall } from './aggregate_functions.ts';
import {
  aggregateSpelling,
  aggregatesStar,
  binaryOperatorFunction,
  coalesceCall,
  conditionalCall,
  isNegatedOperatorFunction,
  operatorCall,
  operatorOfBinaryFunction,
  UNSHAPED_SELECT_CLAUSES,
  type BinaryOperatorName,
} from './call_reading.ts';
import { scanPlaceholders } from './placeholders.ts';
import { print, printSort } from './print.ts';
import { identifierName, quoteString, stringValue } from './text.ts';

/**
 * Converts ClickHouse syntax trees to `@noemata/sql`'s `QueryNode` IR. The
 * result reports syntax the IR cannot represent in `gaps`.
 *
 * @module
 */

/** SQL text retained when the IR cannot represent a ClickHouse construct. */
interface ReductionGap {
  kind: string;
  sql: string;
}

export interface Reduction<T> {
  node: T;
  /** Empty when the whole tree fit the IR. */
  gaps: ReductionGap[];
}

export interface ReduceOptions {
  /**
   * Values bound to the statement's `{name:Type}` placeholders. A bound
   * placeholder whose type has a logical counterpart reduces to a `param`
   * node carrying the value; any other bound placeholder keeps its text as a
   * `raw` node with the value attached; an unbound one is text alone.
   */
  parameters?: Record<string, unknown>;
  /**
   * Contexts for the query levels that start at these source offsets, by the
   * kind of query. A set operation and its first select share an offset. A
   * matching level gets the context as its own.
   */
  levels?: ReadonlyMap<number, ReadonlyMap<RenderedLevel['kind'], QueryRenderContext>>;
  /**
   * The builders of the reduction's nodes and text leaves. The reading of an
   * interned syntax builds with the cached builders of the syntax's table. A
   * reduction that holds bound values, or that only an uncached node keeps,
   * builds with uncached builders and stores nothing in a table.
   */
  build: QueryBuilder;
}

/** The constructors a reduction builds its nodes with. */
type NodeBuilders = QueryBuilder;

/** The bound values of a reduction without any. */
const NO_PARAMETERS: Readonly<Record<string, unknown>> = Object.freeze({});

/** The level contexts of a reduction without any. */
const NO_LEVELS: ReadonlyMap<
  number,
  ReadonlyMap<RenderedLevel['kind'], QueryRenderContext>
> = new Map();

/** Reduce a statement. */
export function toQueryNode(
  node: ClickHouseQueryExpression,
  options: ReduceOptions,
): Reduction<QueryNode> {
  const reducer = new Reducer(options);
  return { node: reducer.statement(node), gaps: reducer.gaps };
}

/** Reduce a relation independently, retaining unsupported modifiers as opaque relation text. */
export function toQueryRelationNode(
  node: ClickHouseRelation,
  options: ReduceOptions,
): Reduction<QueryRelationNode> {
  const reducer = new Reducer(options);
  return { node: reducer.relationOrRaw(node), gaps: reducer.gaps };
}

/** Reduce an expression. */
export function toQueryExpressionNode(
  node: ClickHouseExpression,
  options: ReduceOptions,
): Reduction<QueryExpressionNode> {
  const reducer = new Reducer(options);
  return { node: reducer.expressionOrRaw(node), gaps: reducer.gaps };
}

/** The positions a reduction keeps text in when the IR has no shape for it. */
type GapPosition =
  'expression' | 'relation' | 'from_clause' | 'statement' | 'select_item' | 'sort_item';

/** The leaf builder of each position a reduction keeps text in. */
const GAP_BUILDERS = {
  expression: 'expression',
  relation: 'relation',
  from_clause: 'fromClause',
  statement: 'statement',
  select_item: 'selectItem',
  sort_item: 'sortItem',
} as const satisfies Record<GapPosition, keyof QueryBuilder['syntax']>;

/** The leaf of `fragment` in `position`, built with `build`. */
function gapLeafOf<P extends GapPosition>(
  position: P,
  fragment: QueryFragment,
  build: QueryBuilder,
): QuerySyntaxNode<P> {
  return build.syntax[GAP_BUILDERS[position]](fragment) as QuerySyntaxNode<P>;
}

/** Reduce one select list item, such as `x AS y`. */
export function toQuerySelectItemNode(
  node: ClickHouseExpression,
  options: ReduceOptions,
): Reduction<QuerySelectListItemNode> {
  const reducer = new Reducer(options);
  return { node: reducer.selectItemOrRaw(node), gaps: reducer.gaps };
}

/** Reduce one `ORDER BY` item. */
export function toQuerySortNode(
  node: ClickHouseSort,
  options: ReduceOptions,
): Reduction<QuerySortItemNode> {
  const reducer = new Reducer(options);
  return { node: reducer.sortItemOrRaw(node), gaps: reducer.gaps };
}

/** Reduce one `GROUP BY` element. */
export function toQueryGroupingElementNode(
  node: ClickHouseGroupingElement,
  options: ReduceOptions,
): Reduction<QueryGroupingElementNode> {
  const reducer = new Reducer(options);
  return { node: reducer.groupingElement(node), gaps: reducer.gaps };
}

/**
 * Reduce a name to its identifier. Returns `undefined` for a name with an
 * unbound `Identifier` placeholder, which has no identifier node.
 */
export function toQueryIdentifierNode(
  node: ClickHouseIdentifier,
  options: ReduceOptions,
): QueryIdentifierNode | undefined {
  const reducer = new Reducer(options);
  return reducer.name(node);
}

/** Thrown inside the reducer when a node has no IR shape; caught at the nearest opaque position. */
class Unrepresentable extends ControlFlowError {
  readonly kind: string;
  readonly node: ClickHouseNode;

  constructor(kind: string, node: ClickHouseNode) {
    super(kind);
    this.kind = kind;
    this.node = node;
  }
}

/**
 * Returns the query IR shape of a ClickHouse call that evaluates the same as
 * that shape for every input, NULL included. Conversions such as `toString`
 * and `toInt64` stay calls: they return NULL for a NULL operand, where the
 * `CAST` they would print as fails.
 */
function shapedCall(
  name: string,
  args: QueryExpressionNode[],
  build: NodeBuilders,
): QueryExpressionNode | undefined {
  switch (conditionalCall(name, args.length)) {
    case 'if':
      return build.case({ branches: [{ when: args[0]!, then: args[1]! }], else: args[2]! });
    case 'multi_if': {
      const branches = [];
      for (let i = 0; i + 1 < args.length - 1; i += 2) {
        branches.push({ when: args[i]!, then: args[i + 1]! });
      }
      return build.case({ branches, else: args[args.length - 1]! });
    }
    case 'if_null':
      // Match the shape produced by parsing `coalesce(a, b)`.
      return build.coalesce(args);
    default:
      return undefined;
  }
}

/** The operator of a binary node, by its name. */
const BINARY_OPERATORS: {
  readonly [Name in BinaryOperatorName]: Extract<QueryBinaryOperator, Record<Name, unknown>>;
} = {
  add: { add: {} },
  subtract: { subtract: {} },
  multiply: { multiply: {} },
  divide: { divide: {} },
  concatenate: { concatenate: {} },
  equal: { equal: {} },
  not_equal: { not_equal: {} },
  less_than: { less_than: {} },
  less_than_or_equal: { less_than_or_equal: {} },
  greater_than: { greater_than: {} },
  greater_than_or_equal: { greater_than_or_equal: {} },
  is_distinct_from: { is_distinct_from: {} },
  is_not_distinct_from: { is_not_distinct_from: {} },
  and: { and: {} },
  or: { or: {} },
};

const SET_OPERATORS: Readonly<Record<ClickHouseSetOperator, QuerySetOperator>> = {
  union: { union: {} },
  intersect: { intersect: {} },
  except: { except: {} },
};

const SET_QUANTIFIERS: Readonly<Record<'all' | 'distinct', QuerySetQuantifier>> = {
  all: { all: {} },
  distinct: { distinct: {} },
};

const SORT_DIRECTIONS: Readonly<Record<'asc' | 'desc', QuerySortDirection>> = {
  asc: { asc: {} },
  desc: { desc: {} },
};

const NULLS_ORDERS: Readonly<Record<'first' | 'last', QueryNullsOrder>> = {
  first: { first: {} },
  last: { last: {} },
};

/** Whether `relation` is one table reference without an alias, which relation text reads. */
function isTableReference(relation: ClickHouseRelation): boolean {
  const modifiers =
    'table' in relation
      ? relation.table
      : 'table_function' in relation
        ? relation.table_function
        : 'derived' in relation
          ? relation.derived
          : undefined;
  return modifiers !== undefined && modifiers.alias === undefined;
}

class Reducer {
  readonly gaps: ReductionGap[] = [];
  private readonly parameters: Readonly<Record<string, unknown>>;
  /** The level contexts by source offset and kind of query. */
  private readonly levels: ReadonlyMap<
    number,
    ReadonlyMap<RenderedLevel['kind'], QueryRenderContext>
  >;

  private readonly build: NodeBuilders;

  constructor(options: ReduceOptions) {
    this.build = options.build;
    this.parameters = options.parameters ?? NO_PARAMETERS;
    this.levels = options.levels ?? NO_LEVELS;
  }

  /** The context recorded for a level of `node`'s kind that starts where `node` starts. */
  private levelContextOf(node: ClickHouseQueryExpression): QueryRenderContext | undefined {
    if ('raw' in node || node.span === undefined) {
      return undefined;
    }
    return this.levels.get(node.span[0])?.get('select' in node ? 'select' : 'set_operation');
  }

  /** A leaf of `sql` in `position` without bound values, built with the reduction's constructors. */
  private textLeaf<P extends GapPosition>(position: P, sql: string): QuerySyntaxNode<P> {
    return gapLeafOf(position, sql, this.build);
  }

  /**
   * A leaf of `sql` in `position` with the bound values its placeholders
   * name. A leaf that holds values is not interned, so neither are the nodes
   * that hold it.
   */
  private textLeafBound<P extends GapPosition>(position: P, sql: string): QuerySyntaxNode<P> {
    const parameters = this.boundIn(sql);
    return parameters === undefined
      ? this.textLeaf(position, sql)
      : gapLeafOf(position, { sql, parameters }, q.uncached);
  }

  /** A gapped subtree as a leaf in `position`, carrying the bound values its placeholders name. */
  private gapLeaf<P extends GapPosition>(
    position: P,
    kind: string,
    node: ClickHouseNode,
  ): QuerySyntaxNode<P> {
    return this.textLeafBound(position, this.gap(kind, node));
  }

  /** The bound values among the placeholders `sql` names, or `undefined` when it names none. */
  private boundIn(sql: string): Record<string, unknown> | undefined {
    const bound: Record<string, unknown> = {};
    for (const placeholder of scanPlaceholders(sql)) {
      if (placeholder.name in this.parameters) {
        bound[placeholder.name] = this.parameters[placeholder.name];
      }
    }
    return Object.keys(bound).length > 0 ? bound : undefined;
  }

  private gap(kind: string, node: ClickHouseNode): string {
    const sql = print(node);
    this.gaps.push({ kind, sql });
    return sql;
  }

  // --- statements ---

  statement(node: ClickHouseQueryExpression): QueryNode {
    try {
      return this.query(node);
    } catch (error) {
      if (error instanceof Unrepresentable) {
        return this.gapLeaf('statement', error.kind, node);
      }
      throw error;
    }
  }

  /** A statement in a position that needs a structural query: throws when it cannot be one. */
  private query(node: ClickHouseQueryExpression): QueryQueryExpressionNode {
    const context = this.levelContextOf(node);
    const reduced = this.unscopedQuery(node);
    if (context === undefined) {
      return reduced;
    }
    return reduced.kind === 'select'
      ? this.build.select({ ...reduced.body, context })
      : reduced.kind === 'set_operation'
        ? this.build.setOperation({ ...reduced.body, context })
        : reduced;
  }

  private unscopedQuery(node: ClickHouseQueryExpression): QueryQueryExpressionNode {
    if ('raw' in node) {
      throw new Unrepresentable('raw statement', node);
    }
    if ('select' in node) {
      return this.select(node.select, node);
    }
    let left = this.query(node.set_operation.first);
    for (const operand of node.set_operation.rest) {
      left = this.build.setOperation({
        left,
        operator: SET_OPERATORS[operand.operator],
        ...(operand.quantifier !== undefined
          ? { quantifier: SET_QUANTIFIERS[operand.quantifier] }
          : {}),
        right: this.query(operand.query),
      });
    }
    return left;
  }

  private select(select: ClickHouseSelect, node: ClickHouseQueryExpression): QuerySelectNode {
    const limitRows =
      select.limit !== undefined && 'rows' in select.limit ? select.limit.rows : undefined;
    const limitRange =
      select.limit !== undefined && !('rows' in select.limit) ? select.limit : undefined;
    for (const { kind, field, part } of UNSHAPED_SELECT_CLAUSES) {
      const value = part === null ? select[field] : select.distinct?.[part];
      if (value !== undefined && value !== false) {
        throw new Unrepresentable(kind, node);
      }
    }
    if (limitRows?.with_ties) {
      throw new Unrepresentable('LIMIT WITH TIES', node);
    }
    if (limitRange !== undefined) {
      throw new Unrepresentable('after' in limitRange ? 'LIMIT AFTER' : 'LIMIT UNTIL', node);
    }
    if (select.group_by !== undefined && 'all' in select.group_by) {
      throw new Unrepresentable('GROUP BY ALL', node);
    }

    const out: QuerySelectNode['body'] = {
      items: select.items.map((item) => this.selectItem(item)),
    };
    if (select.with !== undefined) {
      const entries: QueryWithEntryNode[] = select.with.items.map((item) => {
        if ('scalar' in item) {
          return this.build.cse(
            this.build.unqualifiedIdentifier(item.scalar.alias),
            this.expression(item.scalar.expression),
          );
        }
        return this.build.cte(
          this.build.unqualifiedIdentifier(item.cte.name),
          this.query(item.cte.query),
          {
            columns: item.cte.columns,
            materialized: item.cte.materialized,
          },
        );
      });
      out.with = select.with.recursive ? { recursive: true, entries } : { entries };
    }
    if (select.distinct !== undefined) {
      out.quantifier = { distinct: {} };
    }
    if (select.from !== undefined) {
      out.from = this.relationOrRaw(select.from);
    }
    if (select.where !== undefined) {
      out.where = this.expressionOrRaw(select.where);
    }
    if (select.group_by !== undefined) {
      const groupBy = select.group_by;
      if ('grouping_sets' in groupBy) {
        out.group_by = this.build.groupBy([
          this.build.groupingSets(
            groupBy.grouping_sets.map((set) => set.map((e) => this.expressionOrRaw(e))),
          ),
        ]);
      } else {
        const items = groupBy.items.map((e) => this.expressionOrRaw(e));
        out.group_by = this.build.groupBy(
          select.with_rollup ? [this.build.rollup(items)] : (items as QueryGroupingElementNode[]),
        );
      }
    }
    if (select.having !== undefined) {
      out.having = this.expressionOrRaw(select.having);
    }
    if (select.windows !== undefined) {
      out.named_windows = select.windows.map((window) =>
        this.build.namedWindow(
          this.build.unqualifiedIdentifier(window.name),
          this.windowSpec(window.spec),
        ),
      );
    }
    if (select.order_by !== undefined) {
      out.order_by = select.order_by.map((sort) => this.sort(sort, node));
    }
    if (select.offset !== undefined) {
      out.offset = this.rowCount(select.offset);
    }
    if (limitRows !== undefined) {
      out.fetch = { count: this.rowCount(limitRows.count) };
    }
    return this.build.select(out);
  }

  private selectItem(item: ClickHouseExpression): QuerySelectItemNode {
    if ('star' in item && item.star.like === undefined && item.star.transformers === undefined) {
      const qualifier =
        item.star.qualifier === undefined
          ? undefined
          : this.build.ident(this.identifierPath(item.star.qualifier, item));
      return this.build.selectStar(qualifier);
    }
    if ('aliased' in item) {
      return this.build.aliasedSelectItem(
        this.build.selectItem(this.expressionOrRaw(item.aliased.expression)),
        this.build.unqualifiedIdentifier(item.aliased.alias),
      );
    }
    return this.build.selectItem(this.expressionOrRaw(item));
  }

  /** A select item, or its text when the IR has no shape for it. */
  selectItemOrRaw(item: ClickHouseExpression): QuerySelectListItemNode {
    try {
      return this.selectItem(item);
    } catch (error) {
      if (error instanceof Unrepresentable) {
        return this.gapLeaf('select_item', error.kind, item);
      }
      throw error;
    }
  }

  /** A sort item, or its text when it has a `COLLATE` or `WITH FILL` modifier. */
  sortItemOrRaw(sort: ClickHouseSort): QuerySortItemNode {
    const kind =
      sort.collate !== undefined ? 'COLLATE' : sort.fill !== undefined ? 'WITH FILL' : undefined;
    if (kind === undefined) {
      return this.sortNode(sort);
    }
    const sql = printSort(sort);
    this.gaps.push({ kind, sql });
    return this.textLeafBound('sort_item', sql);
  }

  /** One grouping element: an expression, a rollup, a cube, or grouping sets. */
  groupingElement(element: ClickHouseGroupingElement): QueryGroupingElementNode {
    if ('expression' in element) {
      return this.expressionOrRaw(element.expression);
    }
    if ('rollup' in element) {
      return this.build.rollup(element.rollup.map((e) => this.expressionOrRaw(e)));
    }
    if ('cube' in element) {
      return this.build.cube(element.cube.map((e) => this.expressionOrRaw(e)));
    }
    return this.build.groupingSets(
      element.grouping_sets.map((set) => set.map((e) => this.expressionOrRaw(e))),
    );
  }

  /** The identifier of a name, or `undefined` when a part is an unbound placeholder. */
  name(identifier: ClickHouseIdentifier): QueryIdentifierNode | undefined {
    const { parts } = identifier;
    return isNamePath(parts) ? this.build.ident(parts.length === 1 ? parts[0]! : parts) : undefined;
  }

  private sort(sort: ClickHouseSort, node: ClickHouseQueryExpression): QuerySortNode {
    if (sort.collate !== undefined) {
      throw new Unrepresentable('COLLATE', node);
    }
    if (sort.fill !== undefined) {
      throw new Unrepresentable('WITH FILL', node);
    }
    return this.sortNode(sort);
  }

  private sortNode(sort: ClickHouseSort): QuerySortNode {
    return this.build.sort(this.expressionOrRaw(sort.expression), {
      ...(sort.direction !== undefined ? { direction: SORT_DIRECTIONS[sort.direction] } : {}),
      ...(sort.nulls !== undefined ? { nulls: NULLS_ORDERS[sort.nulls] } : {}),
    });
  }

  private rowCount(node: ClickHouseExpression): QueryRowCount {
    if ('number' in node && /^\d+$/.test(node.number.text)) {
      const count = Number(node.number.text);
      // Above 2^53 a JS number no longer holds the literal; ClickHouse's
      // unbounded `LIMIT 18446744073709551615` is one, so the text stays.
      if (Number.isSafeInteger(count)) {
        return count;
      }
    }
    if ('param' in node) {
      const reduced = this.expression(node);
      if (reduced.kind === 'param' || reduced.kind === 'syntax') {
        return reduced as QueryRowCount;
      }
    }
    return this.textLeafBound('expression', print(node));
  }

  // --- relations ---

  /** Returns a structured relation or its SQL text when the IR has no shape. */
  relationOrRaw(relation: ClickHouseRelation): QueryRelationNode {
    try {
      return this.relation(relation);
    } catch (error) {
      if (error instanceof Unrepresentable) {
        return isTableReference(relation)
          ? this.gapLeaf('relation', error.kind, relation)
          : this.gapLeaf('from_clause', error.kind, relation);
      }
      throw error;
    }
  }

  private relation(relation: ClickHouseRelation): QueryRelationNode {
    if ('raw' in relation) {
      throw new Unrepresentable('relation text', relation);
    }
    if ('array_join' in relation) {
      throw new Unrepresentable('ARRAY JOIN', relation);
    }
    if ('join' in relation) {
      const { join } = relation;
      if (
        join.strictness !== undefined ||
        join.locality !== undefined ||
        join.natural ||
        join.kind === 'paste'
      ) {
        throw new Unrepresentable('join modifier', relation);
      }
      const left = this.relation(join.left);
      const right = this.relation(join.right);
      if (join.kind === 'cross' || join.kind === 'comma') {
        return this.build.join({ cross: { left, right } });
      }
      let condition: QueryJoinCondition;
      if (join.on !== undefined) {
        condition = { on: this.expressionOrRaw(join.on) };
      } else if (join.using !== undefined) {
        condition = {
          using: {
            columns: join.using.map((column) => {
              if (!('identifier' in column)) {
                throw new Unrepresentable('USING expression', relation);
              }
              return this.identifierText(column.identifier, column);
            }),
          },
        };
      } else {
        throw new Unrepresentable('join without a condition', relation);
      }
      const body = { left, right, condition };
      return this.build.join({ [join.kind]: body } as { inner: typeof body });
    }
    if ('table' in relation) {
      const modifiers = relation.table;
      if (modifiers.final || modifiers.sample !== undefined) {
        throw new Unrepresentable('FINAL or SAMPLE', relation);
      }
      const table = this.build.ident(this.identifierPath(modifiers.name, relation));
      return this.aliased(table, modifiers.alias, modifiers.columns);
    }
    if ('table_function' in relation) {
      const modifiers = relation.table_function;
      if (modifiers.final || modifiers.sample !== undefined) {
        throw new Unrepresentable('FINAL or SAMPLE', relation);
      }
      const call = this.build.tableFunction(
        modifiers.name,
        modifiers.args.map((argument) => this.expressionOrRaw(argument)),
      );
      return this.aliased(call, modifiers.alias, modifiers.columns);
    }
    const { derived } = relation;
    if (derived.final || derived.sample !== undefined) {
      throw new Unrepresentable('FINAL or SAMPLE', relation);
    }
    return this.aliased(this.derivedTable(derived.query), derived.alias, derived.columns);
  }

  /** A derived table's query, as a structural node or the whole text when it cannot be one. */
  private derivedTable(query: ClickHouseQueryExpression): QueryTableNode {
    try {
      return this.query(query);
    } catch (error) {
      if (error instanceof Unrepresentable) {
        return this.gapLeaf('statement', error.kind, query);
      }
      throw error;
    }
  }

  private aliased(
    relation: QueryUnaliasedRelationNode,
    alias: string | undefined,
    columns: string[] | undefined,
  ): QueryRelationNode {
    return alias === undefined
      ? relation
      : this.build.aliasedRelation(relation, this.build.unqualifiedIdentifier(alias), columns);
  }

  // --- expressions ---

  /** An expression, or its whole text when part of it has no IR shape. */
  expressionOrRaw(node: ClickHouseExpression): QueryExpressionNode {
    try {
      return this.expression(node);
    } catch (error) {
      if (error instanceof Unrepresentable) {
        return this.gapLeaf('expression', error.kind, node);
      }
      throw error;
    }
  }

  private expression(node: ClickHouseExpression): QueryExpressionNode {
    if ('identifier' in node) {
      return this.build.ident(this.identifierPath(node.identifier, node));
    }
    if ('number' in node) {
      return this.build.number(node.number.text);
    }
    if ('string' in node) {
      // The IR holds the value; a literal in another spelling is marked as native.
      const value = stringValue(node);
      const literal = this.build.string(value);
      return quoteString(value) === node.string.text ? literal : this.native(literal);
    }
    if ('null' in node) {
      return this.build.null();
    }
    if ('bool' in node) {
      return this.build.bool(node.bool.value);
    }
    if ('param' in node) {
      const { name, type } = node.param;
      if (!(name in this.parameters)) {
        // A placeholder of a logical type, spelled as that type, is a
        // placeholder node; any other type keeps its text.
        const unbound = logicalType(type);
        return unbound !== undefined && CLICKHOUSE_TYPE_NAMES[unbound] === type
          ? this.build.placeholder(name, unbound)
          : this.textLeaf('expression', print(node));
      }
      const logical = logicalType(type);
      return logical !== undefined
        ? q.uncached.param(name, this.parameters[name], logical)
        : q.uncached.syntax.expression({
            sql: print(node),
            parameters: { [name]: this.parameters[name] },
          });
    }
    if ('call' in node) {
      return this.call(node);
    }
    if ('case' in node) {
      return this.build.case({
        ...(node.case.operand !== undefined
          ? { operand: this.expressionOrRaw(node.case.operand) }
          : {}),
        branches: node.case.branches.map((branch) => ({
          when: this.expressionOrRaw(branch.when),
          then: this.expressionOrRaw(branch.then),
        })),
        ...(node.case.else !== undefined ? { else: this.expressionOrRaw(node.case.else) } : {}),
      });
    }
    if ('cast' in node) {
      const logical = castLogicalType(node.cast.type);
      if (logical === undefined) {
        throw new Unrepresentable(`cast to ${node.cast.type}`, node);
      }
      return this.build.cast(this.expressionOrRaw(node.cast.expression), logical);
    }
    if ('interval' in node) {
      const unit =
        node.interval.unit === undefined
          ? undefined
          : INTERVAL_UNITS[node.interval.unit.toUpperCase()];
      const { value } = node.interval;
      if (unit === undefined || node.interval.to_unit !== undefined) {
        throw new Unrepresentable('INTERVAL', node);
      }
      // An interval node holds a placeholder's name without a value, so a count
      // with a supplied value stays text that carries the value.
      if (
        'param' in value &&
        logicalType(value.param.type) === 'uint32' &&
        !(value.param.name in this.parameters)
      ) {
        return this.build.intervalPlaceholder(value.param.name, unit);
      }
      if (!('number' in value) || !/^\d+$/.test(value.number.text)) {
        throw new Unrepresentable('INTERVAL', node);
      }
      return this.build.interval(Number(value.number.text), unit);
    }
    if ('between' in node) {
      return this.build.between(
        this.expressionOrRaw(node.between.expression),
        this.expressionOrRaw(node.between.lower),
        this.expressionOrRaw(node.between.upper),
        node.between.negated ? { negated: true } : {},
      );
    }
    if ('subquery' in node) {
      return this.build.scalarSubquery(this.query(node.subquery.query));
    }
    if ('tuple' in node) {
      return this.build.row(node.tuple.items.map((item) => this.expressionOrRaw(item)));
    }
    throw new Unrepresentable(kindLabel(node), node);
  }

  private call(node: Extract<ClickHouseExpression, { call: unknown }>): QueryExpressionNode {
    const { call } = node;
    const coalesce = coalesceCall(
      call.name,
      call.parameters !== undefined ||
        call.nulls !== undefined ||
        call.distinct ||
        call.filter !== undefined,
      call.over !== undefined,
    );
    if (coalesce === 'unreadable') {
      throw new Unrepresentable('COALESCE modifiers', node);
    }
    if (coalesce === 'coalesce') {
      return this.native(
        this.build.coalesce(call.args.map((value) => this.expressionOrRaw(value))),
      );
    }
    // An operator the IR shapes reads the same whether written as the operator
    // or as the function ClickHouse names it by; the function spelling is
    // marked as native. An operator the IR has no shape for (`a % b`, `t.1`)
    // reduces to the call it names, and the operator spelling is marked.
    const operator =
      call.nulls === undefined && call.parameters === undefined ? this.operator(node) : undefined;
    if (operator !== undefined) {
      return call.operator ? operator : this.native(operator);
    }
    if (call.operator) {
      return this.native(this.plainCall(node));
    }
    return this.plainCall(node);
  }

  private plainCall(node: Extract<ClickHouseExpression, { call: unknown }>): QueryExpressionNode {
    const { call } = node;
    if (call.nulls !== undefined) {
      throw new Unrepresentable('IGNORE NULLS', node);
    }
    const aggregate = isAggregateCall(call.name, call.distinct === true, call.filter !== undefined);
    if (call.parameters !== undefined && !aggregate) {
      throw new Unrepresentable('parametric function', node);
    }
    const { over } = call;
    let expression: QueryExpressionNode;
    if (aggregate) {
      // The `If` and `Distinct` combinators of the name read back as the IR's
      // `filter` and `distinct` quantifier, so each aggregate has one shape
      // (see `aggregateSpelling`).
      const spelling = aggregateSpelling(call.name, call.args.length, {
        name: call.name,
        filtered: false,
        distinct: false,
        count: 0,
      });
      const filter = spelling.filtered ? call.args[call.args.length - 1] : call.filter;
      const plainArgs = spelling.filtered ? call.args.slice(0, -1) : call.args;
      const { name } = spelling;
      const distinct = call.distinct || spelling.distinct;
      let args: QueryAggregateArguments;
      const star = plainArgs.length === 1 && 'star' in plainArgs[0]!;
      if (star && distinct) {
        // The IR's star argument holds no quantifier. Reduced to `count(*)`, the
        // call would share the cached native node of a plain `count(*)`, which
        // keeps the spelling of whichever was read first.
        throw new Unrepresentable('aggregate_call', node);
      }
      // The standard spellings ClickHouse's printer would render as its own:
      // `FILTER (WHERE …)` as `-If`, `DISTINCT` as `-Distinct`, `count(*)` as
      // `count()`.
      const spelled = call.filter !== undefined || call.distinct || star;
      if (aggregatesStar(name, plainArgs.length, star)) {
        // `count()` and `count(*)` are one reading; a filtered count keeps its
        // star so the printer spells `countIf(cond)`.
        args = { star: {} };
      } else {
        args = {
          expressions: plainArgs.map((arg) => this.expressionOrRaw(arg)),
          ...(distinct ? { quantifier: { distinct: {} } } : {}),
        };
      }
      const aggregateNode = this.build.aggregate(name, args, {
        ...(call.parameters !== undefined
          ? { parameters: call.parameters.map((parameter) => this.expressionOrRaw(parameter)) }
          : {}),
        ...(filter !== undefined ? { filter: this.expressionOrRaw(filter) } : {}),
      });
      expression = spelled && over === undefined ? this.native(aggregateNode) : aggregateNode;
    } else {
      const args = call.args.map((arg) => this.expressionOrRaw(arg));
      const shaped = over === undefined ? shapedCall(call.name, args, this.build) : undefined;
      // A call whose ClickHouse name is a spelling of a shape the IR has (`if`
      // for `CASE`, `ifNull` for `coalesce`) reduces to that shape. The node is
      // marked as native, and the printer writes the shape the standard way.
      expression = shaped !== undefined ? this.native(shaped) : this.build.call(call.name, args);
    }
    if (over === undefined) {
      return expression;
    }
    return this.build.over(
      expression,
      typeof over === 'string'
        ? this.build.windowReference(this.build.unqualifiedIdentifier(over))
        : this.windowSpec(over),
    );
  }

  /** Marks `reduced` as an expression that the text wrote in another spelling than the standard one. */
  private native(reduced: QueryExpressionNode): QueryNativeNode {
    return this.build.native(reduced, 'clickhouse');
  }

  /** The IR node for an operator call, or `undefined` for one that is a plain call there. */
  private operator(
    node: Extract<ClickHouseExpression, { call: unknown }>,
  ): QueryExpressionNode | undefined {
    const { name, args } = node.call;
    const binary = binaryOperatorFunction(name, args.length);
    if (binary !== undefined) {
      const operator = BINARY_OPERATORS[operatorOfBinaryFunction(binary)];
      let left = this.expressionOrRaw(args[0]!);
      for (let i = 1; i < args.length; i++) {
        left = this.build.binary(left, operator, this.expressionOrRaw(args[i]!));
      }
      return left;
    }
    const negated = isNegatedOperatorFunction(name) ? { negated: true } : {};
    switch (operatorCall(name, args.length)) {
      case 'not':
        return this.build.unary({ not: {} }, this.expressionOrRaw(args[0]!));
      case 'negate':
        return this.build.unary({ minus: {} }, this.expressionOrRaw(args[0]!));
      case 'in': {
        const right = args[1]!;
        let source: QueryInSource;
        if ('tuple' in right) {
          source = {
            values: { expressions: right.tuple.items.map((item) => this.expressionOrRaw(item)) },
          };
        } else if ('subquery' in right) {
          source = { subquery: this.query(right.subquery.query) };
        } else {
          throw new Unrepresentable('IN operand', node);
        }
        return this.build.in(this.expressionOrRaw(args[0]!), source, negated);
      }
      case 'like':
        return this.build.like(
          this.expressionOrRaw(args[0]!),
          this.expressionOrRaw(args[1]!),
          negated,
        );
      case 'is_null':
        return this.build.isNull(this.expressionOrRaw(args[0]!), negated);
      case 'subscript':
        return this.build.subscript(this.expressionOrRaw(args[0]!), this.expressionOrRaw(args[1]!));
      case 'exists': {
        const argument = args[0]!;
        return 'subquery' in argument
          ? this.build.call('exists', [
              this.build.scalarSubquery(this.query(argument.subquery.query)),
            ])
          : undefined;
      }
      default:
        return undefined;
    }
  }

  private windowSpec(spec: ClickHouseWindowSpec): QueryWindowNode {
    const window: QueryWindowNode['body'] = {};
    if (spec.parent !== undefined) {
      window.existing_window = this.build.windowReference(
        this.build.unqualifiedIdentifier(spec.parent),
      );
    }
    if (spec.partition_by !== undefined) {
      window.partition_by = spec.partition_by.map((e) => this.expressionOrRaw(e));
    }
    if (spec.order_by !== undefined) {
      window.order_by = spec.order_by.map((sort) => this.sortNode(sort));
    }
    if (spec.frame !== undefined) {
      const unit = { [spec.frame.unit]: {} } as QueryWindowFrame['unit'];
      const start = this.bound(spec.frame.start);
      const frame: QueryWindowFrame = {
        unit,
        extent:
          spec.frame.end === undefined
            ? { single: start }
            : { between: { start, end: this.bound(spec.frame.end) } },
      };
      window.frame = frame;
    }
    return this.build.windowSpecification(window);
  }

  private bound(bound: ClickHouseFrameBound): QueryWindowFrameBound {
    if ('preceding' in bound) {
      return { preceding: { offset: this.expressionOrRaw(bound.preceding.offset) } };
    }
    if ('following' in bound) {
      return { following: { offset: this.expressionOrRaw(bound.following.offset) } };
    }
    return bound;
  }

  // --- names ---

  private identifierPath(
    identifier: ClickHouseIdentifier,
    node: ClickHouseNode,
  ): string | string[] {
    const parts = identifier.parts;
    if (!isNamePath(parts)) {
      throw new Unrepresentable('parameter in a name', node);
    }
    return parts.length === 1 ? parts[0]! : parts;
  }

  private identifierText(identifier: ClickHouseIdentifier, node: ClickHouseNode): string {
    const name = identifierName(identifier);
    if (name === undefined) {
      throw new Unrepresentable('parameter in a name', node);
    }
    return name;
  }
}

/** Whether every part of an identifier is a name, without a parameter. */
function isNamePath(parts: ClickHouseIdentifierPart[]): parts is string[] {
  for (let index = 0; index < parts.length; index++) {
    if (typeof parts[index] !== 'string') {
      return false;
    }
  }
  return true;
}

function kindLabel(node: ClickHouseNode): string {
  for (const key in node) {
    if (key !== 'span') {
      return key;
    }
  }
  return 'node';
}
