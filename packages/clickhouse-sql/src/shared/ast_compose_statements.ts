import { astItemTag, astRecordField, astRecordMask } from '@noemata/sql/ast/ast_items.ts';
import { AST_TRUE, astPayload } from '@noemata/sql/ast/ast_words.ts';
import type { NodeContext } from '@noemata/sql/node_context.ts';
import { isOrderByAllExpression } from '@noemata/sql/order_by_all.ts';
import { invocationRootKind, QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import {
  isLevelNode,
  isQueryNode,
  levelContextIn,
  type QueryGroupByClauseNode,
  type QueryJoinCondition,
  type QueryJoinNode,
  type QueryMacroNode,
  type QueryNode,
  type QueryRelationNode,
  type QueryRenderContext,
  type QueryRenderedWindowNode,
  type QueryRowCount,
  type QuerySelectNode,
  type QuerySetOperationNode,
  type QuerySortNode,
  type QuerySyntaxNode,
  type QueryWindowFrameBound,
} from '@noemata/sql/query_node.ts';
import type { QueryNodeVisitor } from '@noemata/sql/query_node_visitor.ts';
import { QuerySlotNode } from '@noemata/sql/query_slot_node.ts';
import { cteNamesOf } from '@noemata/sql/table_references.ts';
import { tableFunctionParts } from '@noemata/sql/table_function_table.ts';
import { isContextSlotValue, type SlotBinding } from '@noemata/sql/query_template_slot.ts';
import { QueryListNode } from '@noemata/sql/query_list_node.ts';
import {
  AST_TAG,
  CTE,
  DERIVED,
  EXPRESSION,
  FOLLOWING,
  GROUPING_SETS,
  IDENTIFIER,
  ITEMS,
  JOIN,
  NAME,
  NAMED_WINDOW,
  NUMBER,
  ORDER_BY_ALL,
  PRECEDING,
  ROWS,
  SCALAR,
  SELECT,
  SET_OPERAND,
  SET_OPERATION,
  SORT,
  TABLE,
  TABLE_FUNCTION,
  WINDOW_FRAME,
  WINDOW_SPEC,
  WITH_CLAUSE,
} from '../../artifacts/ast_tags.ts';
import {
  FORM,
  HOLE,
  kindLabel,
  NO_HOLE,
  SOLE,
  unbound,
  type ASTComposer,
  type HoleComposers,
} from './ast_compose.ts';
import { composeExpression, composeSelectItemElement } from './ast_compose_expressions.ts';
import { AST_FLAG_WINDOW } from './ast_flags.ts';
import { macroExpansion } from './expand_macro.ts';
import { LoweringError } from './lowering_error.ts';
import { tableFunctionTable } from './catalog.ts';

/**
 * The mapping from statement, relation, window, sort, `WITH` and grouping
 * node kinds to fragment records. Each function composes its children in
 * the order the statement's parameters take their positions: the select
 * items before the `WITH` entries, and the row count before the offset.
 *
 * The exports are function declarations, so the expression mapping, which
 * imports this module and is imported by it, can name them in its handler
 * tables while either module loads.
 *
 * @module
 */

const NO_NAMES: ReadonlySet<string> = new Set();

/** The catalog that names the table a table function call reads. */
const CATALOGS = { tableFunctionTable };

/** {@link composeExpression} as an element composer that reads the import when it is called. */
function expressionElement(node: QueryNode, composer: ASTComposer, context: NodeContext): number {
  return composeExpression(composer, node, context);
}

function selectItemElement(node: QueryNode, composer: ASTComposer, context: NodeContext): number {
  return composeSelectItemElement(node, composer, context);
}

/**
 * The composers of the arguments of a composition by the position of their
 * holes. The functions read the imports when they are called, so the
 * expression mapping can read this constant while either module loads.
 */
export const HOLE_COMPOSERS: HoleComposers = {
  expression: expressionElement,
  select_item: selectItemElement,
  relation: relationElement,
  statement: composeStatementElement,
  group_by: groupByElement,
  sort: composeSort,
  group_item: groupItem,
  inline: composesInlineValue,
};

/** The `group_by` of a `GROUP BY` clause node, read as itself. */
function groupByElement(node: QueryNode, composer: ASTComposer, context: NodeContext): number {
  return composer.composeRead(node, context, groupBy);
}

/**
 * Whether the value of `slot` composes into a record of its body other than
 * its hole's argument (`HoleComposers.inline`): a `GROUP BY` clause or list
 * whose sole element is the whole `GROUP BY` or adds `WITH ROLLUP` or
 * `WITH CUBE` to its select, or
 * a list of sorts whose sole sort is `ALL`, which a select holds in its
 * `order_by_all` field.
 */
function composesInlineValue(
  slot: QuerySlotNode,
  value: SlotBinding,
  composer: ASTComposer,
  context: NodeContext,
): boolean {
  const { types } = slot.body;
  const type = typeof types === 'object' && 'optional' in types ? types.optional : types;
  if (typeof type === 'object' && 'list' in type) {
    if (type.list === 'sort') {
      return sortsAll(composer, value, context);
    }
    return type.list === 'grouping_element' && addsGrouping(composer, value, context);
  }
  if (type !== 'group_by_clause' || !isQueryNode(value) || QueryListNode.is(value)) {
    return false;
  }
  const read = composer.slotValue(value, context);
  return (
    read.kind === 'group_by_clause' && addsGrouping(composer, read.body, composer.valueContext)
  );
}

/** Whether the sole sort of the list `list` is a sort over `ALL`. */
function sortsAll(composer: ASTComposer, list: unknown, context: NodeContext): boolean {
  const only = composer.soleElement(list, context);
  if (only === undefined) {
    return false;
  }
  const read = composer.slotValue(only, composer.valueContext);
  const readContext = composer.valueContext;
  return (
    read.kind === 'sort' &&
    composer.bodySlot(read.body.expression, readContext) === null &&
    isOrderByAll(read.body.expression, readContext)
  );
}

/**
 * Whether the sole element of the `GROUP BY` list `list` composes as the
 * whole `GROUP BY` or adds a flag to its select: grouping sets, a rollup, a
 * cube, or text of a grouping element.
 */
function addsGrouping(composer: ASTComposer, list: unknown, context: NodeContext): boolean {
  const only = composer.soleElement(list, context);
  if (only === undefined) {
    return false;
  }
  const read = composer.slotValue(only, composer.valueContext);
  return (
    read.kind === 'grouping_sets' ||
    read.kind === 'rollup' ||
    read.kind === 'cube' ||
    (read.kind === 'syntax' && read.body.syntax.position === 'grouping_element')
  );
}

/**
 * Composes a statement read in `context`. Sets the composer's form to
 * `FORM.select`, `FORM.set_operation` or `FORM.raw`. With level marks, a
 * nested level that carries its own context is a mark record around the
 * statement. A closed interned select or set operation is a reference to
 * the fragment it keeps (`ASTComposer.keptNode`). An invocation whose
 * prepared body is a select or a set operation is a composition over the
 * fragment of that body (`ASTComposer.composition`), unless its template or
 * the use composes inline.
 */
export function composeStatement(
  composer: ASTComposer,
  node: QueryNode,
  context: NodeContext,
): number {
  if (QueryInvocationNode.is(node)) {
    const word = statementComposition(composer, node, context);
    if (word !== 0) {
      return word;
    }
  }
  if ((node.kind === 'select' || node.kind === 'set_operation') && node.keepsAST) {
    const kept = composer.keptNode(node, context, composeStatementElement);
    if (kept !== 0) {
      composer.form = node.kind === 'select' ? FORM.select : FORM.set_operation;
      return kept;
    }
  }
  return composer.visit(node, STATEMENTS, context);
}

/**
 * The composition of the invocation `node` in a statement position, with the
 * form of its body; `0` when its body is no select or set operation of its
 * template, or when the template or this use composes inline.
 */
function statementComposition(
  composer: ASTComposer,
  node: QueryInvocationNode,
  context: NodeContext,
): number {
  const { template, prepared } = node;
  if (
    prepared !== template.prepared ||
    !isQueryNode(prepared) ||
    (prepared.kind !== 'select' && prepared.kind !== 'set_operation')
  ) {
    return 0;
  }
  const word = composer.composition(
    template,
    prepared,
    node.arguments,
    context,
    composeStatementElement,
    HOLE.statement,
    HOLE_COMPOSERS,
    false,
  );
  if (word !== 0) {
    composer.form = prepared.kind === 'select' ? FORM.select : FORM.set_operation;
  }
  return word;
}

/** {@link composeStatement} as an element composer. */
function composeStatementElement(
  node: QueryNode,
  composer: ASTComposer,
  context: NodeContext,
): number {
  return composeStatement(composer, node, context);
}

/**
 * Composes `node` with `compose` as a level whose context is `scope`. With
 * level marks, a nested level with its own context is reserved an index
 * before its body composes, so an enclosing level precedes the levels inside
 * it, and its word is a mark record with that index. A level whose context
 * declares parameters composes in its own level frame, where its
 * placeholders take its names (`NodeContext.lookupParameter`); the level is
 * reported without them, since its records already hold those names.
 */
function level(
  composer: ASTComposer,
  scope: QueryRenderContext | undefined,
  node: QueryNode,
  context: NodeContext,
  compose: (node: QueryNode, composer: ASTComposer, context: NodeContext) => number,
): number {
  const index =
    composer.options.levels && scope !== undefined && composer.statementDepth > 0
      ? (composer.levels ??= []).push({ context: reportedContext(scope) }) - 1
      : -1;
  composer.statementDepth += 1;
  try {
    const word = compose(
      node,
      composer,
      scope?.parameters !== undefined && isLevelNode(node)
        ? context.enterLevel(node, 'clauses')
        : context,
    );
    // Text printed as written has no mark, so the printer reports no level for its index.
    if (index === -1 || composer.form === FORM.raw) {
      return word;
    }
    return composer.writer.mark(composer.writer.integer(index), word);
  } finally {
    composer.statementDepth -= 1;
  }
}

/**
 * The level context of `node` in `context`, reading a context slot's value.
 * In a prepared body a context slot of the body has no value and no hole: the
 * level is written without a context, and a use whose context would mark or
 * rename composes inline (`ASTComposer.composition`).
 */
function levelContext(
  composer: ASTComposer,
  node: QueryNode,
  context: NodeContext,
): QueryRenderContext | undefined {
  const scope = levelContextIn(node, context);
  if (QuerySlotNode.is(scope)) {
    if (composer.holds(scope)) {
      return undefined;
    }
    throw unbound();
  }
  if (!isContextSlotValue(scope)) {
    throw new LoweringError('a context slot is bound to syntax');
  }
  return scope;
}

/**
 * The context a level report carries for a level whose context is
 * `context`: the context without its parameter scope, whose names the
 * composed records already hold.
 */
function reportedContext(context: QueryRenderContext): QueryRenderContext {
  if (context.parameters === undefined) {
    return context;
  }
  const { parameters: _parameters, ...reported } = context;
  return reported;
}

function macroStatement(node: QueryNode, composer: ASTComposer, context: NodeContext): number {
  return composer.macro(node as QueryMacroNode, context, composeStatementElement);
}

function textStatement(node: QueryNode, composer: ASTComposer, context: NodeContext): number {
  const leaf = node as QuerySyntaxNode;
  if (leaf.body.syntax.position !== 'statement') {
    return notStatement(node);
  }
  composer.readsText(leaf, true);
  if (!composer.readLeaf(leaf)) {
    return composer.rawLeaf(leaf, context);
  }
  const tag = astItemTag(composer.leafRegion, astPayload(composer.leafRoot));
  const word = composer.leafWhole(leaf, context);
  composer.form =
    tag === AST_TAG.select
      ? FORM.select
      : tag === AST_TAG.set_operation
        ? FORM.set_operation
        : FORM.raw;
  return word;
}

function selectStatement(node: QueryNode, composer: ASTComposer, context: NodeContext): number {
  const word = select(composer, node as QuerySelectNode, context);
  composer.form = FORM.select;
  return word;
}

function setOperationStatement(
  node: QueryNode,
  composer: ASTComposer,
  context: NodeContext,
): number {
  const { body: op } = node as QuerySetOperationNode;
  if (
    (op.with !== undefined && composer.count(op.with.entries, context) > 0) ||
    composer.count(op.order_by, context) > 0 ||
    composer.present(op.offset, context) ||
    (op.fetch !== undefined && composer.present(op.fetch.count, context))
  ) {
    throw new LoweringError(
      'ClickHouse attaches WITH, ORDER BY and LIMIT to a select, not to a set operation',
    );
  }
  const { writer } = composer;
  const operator =
    'union' in op.operator ? 'union' : 'intersect' in op.operator ? 'intersect' : 'except';
  // The set operation is chained to its left operand: the printer writes a
  // left operand that a composer chained too as part of this list, as it
  // would read without parentheses, and prints no level mark for it. A left
  // operand read from text and a right operand stay nested.
  const left = composeStatement(composer, op.left, context);
  const right = composeStatement(composer, op.right, context);
  const operand = composer.record(
    AST_TAG.set_operand,
    SET_OPERAND.operator,
    writer.string(operator),
    SET_OPERAND.quantifier,
    op.quantifier === undefined ? 0 : writer.string('all' in op.quantifier ? 'all' : 'distinct'),
    SET_OPERAND.query,
    right,
  );
  const word = composer.record(
    AST_TAG.set_operation,
    SET_OPERATION.first,
    left,
    SET_OPERATION.rest,
    composer.listOf([operand]),
    SET_OPERATION.chained,
    AST_TRUE,
  );
  composer.form = FORM.set_operation;
  return word;
}

/** The handlers of a statement position. Each sets the composer's form to a statement form. */
const STATEMENTS: QueryNodeVisitor<number, ASTComposer> = {
  unbound: (slot, composer) => {
    const hole = composer.hole(slot, HOLE.statement);
    if (hole === 0) {
      throw unbound();
    }
    // The printer chains a set operation to its left operand, and a hole's argument is not known.
    composer.form = FORM.hole;
    return hole;
  },
  macro: (node, composer, context) => level(composer, undefined, node, context, macroStatement),
  // Statement text keeps its level context on the leaf until it is parsed.
  syntax: (node, composer, context) =>
    level(composer, node.body.context, node, context, textStatement),
  select: (node, composer, context) =>
    level(composer, levelContext(composer, node, context), node, context, selectStatement),
  set_operation: (node, composer, context) =>
    level(composer, levelContext(composer, node, context), node, context, setOperationStatement),
  values: () => {
    throw new LoweringError('ClickHouse has no VALUES query');
  },
  param: notStatement,
  placeholder: notStatement,
  native: notStatement,
  identifier: notStatement,
  literal: notStatement,
  cte: notStatement,
  cse: notStatement,
  window: notStatement,
  window_specification: notStatement,
  window_reference: notStatement,
  named_window: notStatement,
  over: notStatement,
  binary: notStatement,
  unary: notStatement,
  coalesce: notStatement,
  case: notStatement,
  cast: notStatement,
  interval_literal: notStatement,
  subscript: notStatement,
  row: notStatement,
  scalar_subquery: notStatement,
  function_call: notStatement,
  aggregate_call: notStatement,
  like: notStatement,
  in: notStatement,
  between: notStatement,
  is_null: notStatement,
  select_item: notStatement,
  aliased_select_item: notStatement,
  select_star: notStatement,
  sort: notStatement,
  expressions: notStatement,
  grouping_sets: notStatement,
  group_by_clause: notStatement,
  node_list: notStatement,
  rollup: notStatement,
  cube: notStatement,
  aliased_relation: notStatement,
  table_function: notStatement,
  join: notStatement,
};

/**
 * The `select` record of `node`. The names that its CTEs bind are in scope
 * throughout the select, so a table of that name is not a table it reads.
 */
function select(composer: ASTComposer, node: QuerySelectNode, context: NodeContext): number {
  return composer.withCTEs(
    node.body.with === undefined ? NO_NAMES : cteNamesOf(node.body.with.entries, context),
    () => selectRecord(composer, node, context),
  );
}

function selectRecord(composer: ASTComposer, node: QuerySelectNode, context: NodeContext): number {
  const { body } = node;
  const items = composer.items(body.items, context, selectItemElement);
  let withClause = 0;
  if (body.with !== undefined && composer.count(body.with.entries, context) > 0) {
    withClause = composer.record(
      AST_TAG.with_clause,
      WITH_CLAUSE.recursive,
      body.with.recursive ? AST_TRUE : 0,
      WITH_CLAUSE.items,
      composer.list(body.with.entries, context, composeWithEntry, NO_HOLE),
    );
  }
  const distinct =
    body.quantifier !== undefined && 'distinct' in body.quantifier
      ? composer.record(AST_TAG.select_distinct)
      : 0;
  const from = composer.writesField(body.from, context)
    ? composeRelation(composer, body.from, context)
    : 0;
  const where = composer.writesField(body.where, context)
    ? composeExpression(composer, body.where, context)
    : 0;
  let grouped = 0;
  let grouping: number = SOLE.plain;
  const groupSlot = composer.bodySlot(body.group_by, context);
  if (groupSlot !== null) {
    // A use whose clause adds a flag to the select composes inline (`HoleComposers.inline`).
    grouped = composer.hole(groupSlot, HOLE.group_by);
  } else if (composer.present(body.group_by, context)) {
    grouped = composer.composeRead(body.group_by, context, groupBy);
    grouping = composer.sole;
  }
  const having = composer.writesField(body.having, context)
    ? composeExpression(composer, body.having, context)
    : 0;
  const windows =
    composer.count(body.named_windows, context) > 0
      ? composer.list(body.named_windows, context, composeNamedWindow, NO_HOLE)
      : 0;
  let orderBy = 0;
  let orderByAll = 0;
  if (composer.holdsList(body.order_by, context)) {
    // A use whose sole sort is `ALL` composes inline (`HoleComposers.inline`).
    orderBy = composer.listWord(body.order_by, context, composeSort, HOLE.sorts);
  } else {
    const sorts = composer.count(body.order_by, context);
    if (sorts === 1) {
      const only = composer.words(body.order_by, context, soleOrderBy, NO_HOLE)[0]!;
      if (composer.sole === SOLE.order_by_all) {
        orderByAll = only;
      } else {
        orderBy = composer.listOf([only]);
      }
    } else if (sorts > 0) {
      orderBy = composer.list(body.order_by, context, composeSort, NO_HOLE);
    }
  }
  // The count takes its positions before the offset, which prints first.
  const countSlot = body.fetch === undefined ? null : composer.bodySlot(body.fetch.count, context);
  const limit =
    countSlot !== null
      ? composer.hole(countSlot, HOLE.rows)
      : body.fetch !== undefined && composer.present(body.fetch.count, context)
        ? composer.record(AST_TAG.rows, ROWS.count, rowCount(composer, body.fetch.count, context))
        : 0;
  const offset = composer.writesField(body.offset, context)
    ? rowCount(composer, body.offset, context)
    : 0;
  return composer.record(
    AST_TAG.select,
    SELECT.with,
    withClause,
    SELECT.distinct,
    distinct,
    SELECT.items,
    items,
    SELECT.from,
    from,
    SELECT.where,
    where,
    SELECT.group_by,
    grouped,
    SELECT.with_rollup,
    grouping === SOLE.rollup ? AST_TRUE : 0,
    SELECT.with_cube,
    grouping === SOLE.cube ? AST_TRUE : 0,
    SELECT.having,
    having,
    SELECT.windows,
    windows,
    SELECT.order_by,
    orderBy,
    SELECT.order_by_all,
    orderByAll,
    SELECT.limit,
    limit,
    SELECT.offset,
    offset,
  );
}

function rowCount(composer: ASTComposer, count: QueryRowCount, context: NodeContext): number {
  return typeof count === 'number'
    ? composer.record(AST_TAG.number, NUMBER.text, composer.writer.string(String(count)))
    : composeExpression(composer, count, context);
}

/** An `items` record: a `GROUP BY` over the expression words `items`. */
function groupItems(composer: ASTComposer, items: readonly number[]): number {
  return composer.record(AST_TAG.items, ITEMS.value, composer.listOf(items));
}

/**
 * The `group_by` of a clause node, read as itself: one grouping element, or
 * a list of items. Sets `composer.sole` to the rollup or the cube that a sole
 * element adds to the select.
 */
function groupBy(clause: QueryNode, composer: ASTComposer, context: NodeContext): number {
  const list = (clause as QueryGroupByClauseNode).body;
  if (composer.holdsList(list, context)) {
    // A use whose sole element adds a flag to the select composes inline (`HoleComposers.inline`).
    const word = groupItems(composer, composer.words(list, context, groupItem, HOLE.group_items));
    composer.sole = SOLE.plain;
    return word;
  }
  if (composer.count(list, context) === 1) {
    return composer.words(list, context, soleGroupBy, NO_HOLE)[0]!;
  }
  const word = groupItems(composer, composer.words(list, context, groupItem, NO_HOLE));
  composer.sole = SOLE.plain;
  return word;
}

/** The `group_by` of a sole grouping element: grouping sets, a rollup, a cube, or one item. */
function soleGroupBy(only: QueryNode, composer: ASTComposer, context: NodeContext): number {
  return composer.composeAs(only, context, soleGroupByOf);
}

function soleGroupByOf(only: QueryNode, composer: ASTComposer, context: NodeContext): number {
  if (only.kind === 'syntax' && only.body.syntax.position === 'grouping_element') {
    const leaf = only as QuerySyntaxNode<'grouping_element'>;
    let word: number;
    let kind: number = SOLE.plain;
    if (!composer.readLeaf(leaf)) {
      word = groupItems(composer, [composer.rawLeaf(leaf, context)]);
    } else {
      const region = composer.leafRegion;
      const root = astPayload(composer.leafRoot);
      const tag = astItemTag(region, root);
      // Each form of a grouping element holds its value in its one field.
      const value = astRecordField(region, root, 0);
      if (tag === AST_TAG.grouping_sets) {
        word = composer.leafPart(leaf, context, composer.leafRoot);
      } else if (tag === AST_TAG.rollup || tag === AST_TAG.cube) {
        word = composer.record(AST_TAG.items, ITEMS.value, composer.leafPart(leaf, context, value));
        kind = tag === AST_TAG.rollup ? SOLE.rollup : SOLE.cube;
      } else {
        word = groupItems(composer, [composer.leafPart(leaf, context, value)]);
      }
    }
    composer.sole = kind;
    return word;
  }
  if (only.kind === 'grouping_sets') {
    const sets: number[] = [];
    for (const set of only.body.sets) {
      sets.push(composer.composeRead(set, context, groupingSet));
    }
    const word = composer.record(AST_TAG.grouping_sets, GROUPING_SETS.value, composer.listOf(sets));
    composer.sole = SOLE.plain;
    return word;
  }
  if (only.kind === 'rollup' || only.kind === 'cube') {
    const items: number[] = [];
    for (const group of only.body.elements) {
      composer.composeRead(group, context, (read, _composer, readContext) => {
        if (read.kind !== 'expressions') {
          throw new LoweringError(`a ${kindLabel(read)} node is not a grouping set`);
        }
        composer.each(read.body, readContext, expressionElement, items, NO_HOLE);
        return 0;
      });
    }
    const word = groupItems(composer, items);
    composer.sole = only.kind === 'rollup' ? SOLE.rollup : SOLE.cube;
    return word;
  }
  const word = groupItems(composer, [groupItem(only, composer, context)]);
  composer.sole = SOLE.plain;
  return word;
}

/** One set of `GROUPING SETS`, read as itself: the list of its expressions. */
function groupingSet(set: QueryNode, composer: ASTComposer, context: NodeContext): number {
  if (set.kind !== 'expressions') {
    throw new LoweringError('ClickHouse does not nest ROLLUP or CUBE inside GROUPING SETS');
  }
  return composer.list(set.body, context, expressionElement, NO_HOLE);
}

/** A grouping element that is an expression. */
function groupItem(element: QueryNode, composer: ASTComposer, context: NodeContext): number {
  return composer.composeRead(element, context, groupItemOf);
}

function groupItemOf(read: QueryNode, composer: ASTComposer, context: NodeContext): number {
  if (read.kind === 'grouping_sets' || read.kind === 'rollup' || read.kind === 'cube') {
    throw new LoweringError('ClickHouse takes GROUPING SETS, ROLLUP or CUBE as the whole GROUP BY');
  }
  if (read.kind === 'syntax' && read.body.syntax.position === 'grouping_element') {
    const leaf = read as QuerySyntaxNode<'grouping_element'>;
    if (!composer.readLeaf(leaf)) {
      return composer.rawLeaf(leaf, context);
    }
    const root = astPayload(composer.leafRoot);
    if (astItemTag(composer.leafRegion, root) !== AST_TAG.expression) {
      throw new LoweringError(
        'ClickHouse takes GROUPING SETS, ROLLUP or CUBE as the whole GROUP BY',
      );
    }
    return composer.leafPart(
      leaf,
      context,
      astRecordField(composer.leafRegion, root, EXPRESSION.value),
    );
  }
  return composeExpression(composer, read, context);
}

/** A `WITH` entry, read as itself when it reads through another node: a `scalar` or a `cte` record. */
function composeWithEntry(node: QueryNode, composer: ASTComposer, context: NodeContext): number {
  return composer.composeAs(node, context, withEntryOf);
}

function withEntryOf(node: QueryNode, composer: ASTComposer, context: NodeContext): number {
  const { writer } = composer;
  if (node.kind === 'cse') {
    const expression = composeExpression(composer, node.body.body, context);
    return composer.record(
      AST_TAG.scalar,
      SCALAR.expression,
      expression,
      SCALAR.alias,
      writer.string(composer.name(node.body.name, context)),
    );
  }
  if (node.kind !== 'cte') {
    throw new LoweringError(`a ${kindLabel(node)} node is not a WITH entry`);
  }
  const name = composer.name(node.body.name, context);
  const { columns, materialized } = node.body;
  const query = composeStatement(composer, node.body.body, context);
  return composer.record(
    AST_TAG.cte,
    CTE.name,
    writer.string(name),
    CTE.columns,
    columns === undefined ? 0 : composer.strings(columns),
    CTE.materialized,
    materialized === true ? AST_TRUE : 0,
    CTE.query,
    query,
  );
}

/** A sort, read as itself when it reads through another node: a `sort` record. */
function composeSort(node: QueryNode, composer: ASTComposer, context: NodeContext): number {
  return composer.composeAs(node, context, sortOf);
}

/** The `sort` record of `node`, read as itself; sort text composes from its tree. */
function sortOf(node: QueryNode, composer: ASTComposer, context: NodeContext): number {
  if (node.kind === 'syntax' && node.body.syntax.position === 'sort_item') {
    const leaf = node as QuerySyntaxNode<'sort_item'>;
    return composer.readLeaf(leaf)
      ? composer.leafWhole(leaf, context)
      : // Text that does not parse is the expression of a sort without a direction.
        composer.record(AST_TAG.sort, SORT.expression, composer.rawLeaf(leaf, context));
  }
  if (node.kind !== 'sort') {
    throw new LoweringError(`a ${kindLabel(node)} node is not a sort`);
  }
  const expression = composeExpression(composer, node.body.expression, context);
  return composer.record(
    AST_TAG.sort,
    SORT.expression,
    expression,
    SORT.direction,
    directionWord(composer, node.body.direction),
    SORT.nulls,
    nullsWord(composer, node.body.nulls),
  );
}

function directionWord(composer: ASTComposer, direction: QuerySortNode['body']['direction']) {
  return direction === undefined ? 0 : composer.writer.string('desc' in direction ? 'desc' : 'asc');
}

function nullsWord(composer: ASTComposer, nulls: QuerySortNode['body']['nulls']): number {
  return nulls === undefined ? 0 : composer.writer.string('first' in nulls ? 'first' : 'last');
}

/**
 * The sole sort of an `ORDER BY`: an `order_by_all` record for a sort over
 * the word `ALL`, with `composer.sole` set to say so, else its `sort` record.
 */
function soleOrderBy(only: QueryNode, composer: ASTComposer, context: NodeContext): number {
  return composer.composeAs(only, context, soleOrderByOf);
}

function soleOrderByOf(only: QueryNode, composer: ASTComposer, context: NodeContext): number {
  if (only.kind === 'sort' && isOrderByAll(only.body.expression, context)) {
    const word = composer.record(
      AST_TAG.order_by_all,
      ORDER_BY_ALL.direction,
      directionWord(composer, only.body.direction),
      ORDER_BY_ALL.nulls,
      nullsWord(composer, only.body.nulls),
    );
    composer.sole = SOLE.order_by_all;
    return word;
  }
  const word = sortOf(only, composer, context);
  composer.sole = SOLE.plain;
  return word;
}

/** Whether `expression`, a slot's value or an invocation's body read first, is the text `ALL`. */
function isOrderByAll(expression: QueryNode, context: NodeContext): boolean {
  if (!QuerySlotNode.is(expression) && !QueryInvocationNode.is(expression)) {
    return isOrderByAllExpression(expression);
  }
  const read = context.read(expression);
  if (QuerySlotNode.is(read.node)) {
    throw unbound();
  }
  return isOrderByAllExpression(read.node);
}

/** A named window, read as itself when it reads through another node: a `named_window` record. */
function composeNamedWindow(node: QueryNode, composer: ASTComposer, context: NodeContext): number {
  return composer.composeAs(node, context, namedWindowOf);
}

function namedWindowOf(node: QueryNode, composer: ASTComposer, context: NodeContext): number {
  if (node.kind !== 'named_window') {
    throw new LoweringError(`a ${kindLabel(node)} node is not a named window`);
  }
  const name = composer.writer.string(composer.name(node.body.name, context));
  const spec = composer.composeAs(node.body.window, context, composeWindowSpecOf);
  composer.writer.flag(AST_FLAG_WINDOW);
  return composer.record(AST_TAG.named_window, NAMED_WINDOW.name, name, NAMED_WINDOW.spec, spec);
}

/**
 * What `window`, read as itself, is in the `over` field of a call: the
 * string of a window reference's name, or a `window_spec` record.
 */
export function composeWindowOf(
  window: QueryNode,
  composer: ASTComposer,
  context: NodeContext,
): number {
  return window.kind === 'window_reference'
    ? composer.writer.string(composer.name(window.body.name, context))
    : composer.composeAs(window, context, composeWindowSpecOf);
}

/** The `window_spec` record of a `window` node: its partition, when not empty, and its order. */
export function composeRenderedWindowSpec(
  composer: ASTComposer,
  node: QueryRenderedWindowNode,
  context: NodeContext,
): number {
  const partitionBy = composer.listWord(
    node.body.partition_by,
    context,
    expressionElement,
    HOLE.expressions,
  );
  const orderBy = composer.listWord(node.body.order_by, context, composeSort, HOLE.sorts);
  return composer.record(
    AST_TAG.window_spec,
    WINDOW_SPEC.partition_by,
    partitionBy,
    WINDOW_SPEC.order_by,
    orderBy,
  );
}

/** The `window_spec` record of the window specification `window`, read as itself. */
function composeWindowSpecOf(
  window: QueryNode,
  composer: ASTComposer,
  context: NodeContext,
): number {
  if (window.kind !== 'window_specification') {
    throw new LoweringError(`a ${kindLabel(window)} node is not a window specification`);
  }
  const { body: source } = window;
  const { writer } = composer;
  const parent = composer.present(source.existing_window, context)
    ? composer.composeRead(source.existing_window, context, windowReferenceName)
    : 0;
  const partitionBy = composer.listWord(
    source.partition_by,
    context,
    expressionElement,
    HOLE.expressions,
  );
  const orderBy = composer.listWord(source.order_by, context, composeSort, HOLE.sorts);
  let frame = 0;
  if (source.frame !== undefined) {
    const unit =
      'rows' in source.frame.unit ? 'rows' : 'range' in source.frame.unit ? 'range' : 'groups';
    const { extent } = source.frame;
    const start = frameBound(
      composer,
      'single' in extent ? extent.single : extent.between.start,
      context,
    );
    const end = 'single' in extent ? 0 : frameBound(composer, extent.between.end, context);
    if (source.frame.exclusion !== undefined) {
      throw new LoweringError('ClickHouse has no frame EXCLUDE');
    }
    frame = composer.record(
      AST_TAG.window_frame,
      WINDOW_FRAME.unit,
      writer.string(unit),
      WINDOW_FRAME.start,
      start,
      WINDOW_FRAME.end,
      end,
    );
  }
  return composer.record(
    AST_TAG.window_spec,
    WINDOW_SPEC.parent,
    parent,
    WINDOW_SPEC.partition_by,
    partitionBy,
    WINDOW_SPEC.order_by,
    orderBy,
    WINDOW_SPEC.frame,
    frame,
  );
}

/** The string of the name of the window reference `existing`, read as itself. */
function windowReferenceName(
  existing: QueryNode,
  composer: ASTComposer,
  context: NodeContext,
): number {
  if (existing.kind !== 'window_reference') {
    throw new LoweringError(`a ${kindLabel(existing)} node is not a window reference`);
  }
  return composer.writer.string(composer.name(existing.body.name, context));
}

function frameBound(
  composer: ASTComposer,
  bound: QueryWindowFrameBound,
  context: NodeContext,
): number {
  if ('preceding' in bound) {
    return composer.record(
      AST_TAG.preceding,
      PRECEDING.offset,
      composeExpression(composer, bound.preceding.offset, context),
    );
  }
  if ('following' in bound) {
    return composer.record(
      AST_TAG.following,
      FOLLOWING.offset,
      composeExpression(composer, bound.following.offset, context),
    );
  }
  if ('unbounded_preceding' in bound) {
    return composer.record(AST_TAG.unbounded_preceding);
  }
  if ('unbounded_following' in bound) {
    return composer.record(AST_TAG.unbounded_following);
  }
  return composer.record(AST_TAG.current_row);
}

/**
 * Composes a relation read in `context`. Each handler sets the composer's
 * form.
 *
 * `FORM.derived` with `composer.derived` set to `0` is a derived table
 * without an alias that was read from text with `FINAL` or `SAMPLE`: a join
 * cannot name it.
 */
function composeRelation(composer: ASTComposer, node: QueryNode, context: NodeContext): number {
  // A statement that an invocation stands for is a derived table, which composes the invocation.
  if (QueryInvocationNode.is(node)) {
    const kind = invocationRootKind(node);
    if (kind === 'select' || kind === 'set_operation') {
      return derived(composer, node, context);
    }
  }
  return composer.visit(node, RELATIONS, context);
}

function relationElement(node: QueryNode, composer: ASTComposer, context: NodeContext): number {
  return composeRelation(composer, node, context);
}

/**
 * Takes the alias an aliased relation passes to the relation it names: the
 * alias, or `null` when none is pending.
 * The pending columns go with it, so a caller reads them first.
 */
function takeAlias(composer: ASTComposer): string | null {
  const alias = composer.pendingAlias;
  if (alias === null) {
    return null;
  }
  composer.pendingAlias = null;
  composer.pendingColumns = undefined;
  return alias;
}

function aliasWord(composer: ASTComposer, alias: string | null): number {
  return alias === null ? 0 : composer.writer.string(alias);
}

function columnsWord(
  composer: ASTComposer,
  alias: string | null,
  columns: readonly string[] | undefined,
): number {
  return alias === null || columns === undefined ? 0 : composer.strings(columns);
}

/** A table: the name word `name` with the pending alias. */
function table(composer: ASTComposer, name: number): number {
  const columns = composer.pendingColumns;
  const alias = takeAlias(composer);
  composer.form = FORM.other;
  return composer.record(
    AST_TAG.table,
    TABLE.name,
    name,
    TABLE.alias,
    aliasWord(composer, alias),
    TABLE.columns,
    columnsWord(composer, alias, columns),
  );
}

/** A query as a derived table, with the pending alias. */
function derived(composer: ASTComposer, node: QueryNode, context: NodeContext): number {
  const columns = composer.pendingColumns;
  const alias = takeAlias(composer);
  const query = composeStatement(composer, node, context);
  if (alias === null) {
    return unaliasedDerived(composer, query);
  }
  composer.form = FORM.other;
  return composer.record(
    AST_TAG.derived,
    DERIVED.query,
    query,
    DERIVED.alias,
    aliasWord(composer, alias),
    DERIVED.columns,
    columnsWord(composer, alias, columns),
  );
}

/** A `derived` record over the query word `query` without an alias, which a join lets the printer name. */
function unaliasedDerived(composer: ASTComposer, query: number): number {
  const record = composer.record(AST_TAG.derived, DERIVED.query, query);
  composer.form = FORM.derived;
  composer.derived = record;
  return record;
}

/**
 * A relation read from the parse of the text leaf `leaf`, which `composer`
 * read (`ASTComposer.readLeaf`). A table, a table function or a derived
 * table takes the pending alias in place of its own, written from the
 * root's fields with the alias.
 */
function leafRelation(composer: ASTComposer, leaf: QuerySyntaxNode, context: NodeContext): number {
  const region = composer.leafRegion;
  const root = astPayload(composer.leafRoot);
  const tag = astItemTag(region, root);
  const alias = composer.pendingAlias;
  if (
    alias !== null &&
    (tag === AST_TAG.table || tag === AST_TAG.table_function || tag === AST_TAG.derived)
  ) {
    const columns = composer.pendingColumns;
    composer.pendingAlias = null;
    composer.pendingColumns = undefined;
    const word = aliasedLeafRelation(composer, leaf, context, tag, alias, columns);
    composer.form = FORM.other;
    return word;
  }
  if (tag === AST_TAG.derived && astRecordField(region, root, DERIVED.alias) === 0) {
    if (
      astRecordField(region, root, DERIVED.final) === AST_TRUE ||
      astRecordField(region, root, DERIVED.sample) !== 0
    ) {
      // The name goes before these modifiers, so a join refuses to name this table.
      const word = composer.leafWhole(leaf, context);
      composer.form = FORM.derived;
      composer.derived = 0;
      return word;
    }
    return unaliasedDerived(
      composer,
      composer.leafPart(leaf, context, astRecordField(region, root, DERIVED.query)),
    );
  }
  const word = composer.leafWhole(leaf, context);
  composer.form =
    tag === AST_TAG.join || tag === AST_TAG.array_join
      ? FORM.join
      : tag === AST_TAG.raw
        ? FORM.raw
        : FORM.other;
  return word;
}

/** The field index of the alias and of the column aliases of each relation shape that takes an alias, by tag. */
const ALIASED_FIELDS: Readonly<Record<number, { alias: number; columns: number }>> = {
  [AST_TAG.table]: { alias: TABLE.alias, columns: TABLE.columns },
  [AST_TAG.table_function]: { alias: TABLE_FUNCTION.alias, columns: TABLE_FUNCTION.columns },
  [AST_TAG.derived]: { alias: DERIVED.alias, columns: DERIVED.columns },
};

/**
 * The record of the table, table function or derived table at the root of
 * the leaf's parse, a record of `tag`, with `alias` in place of its own.
 * `columns` replaces the leaf's column aliases when it is defined. Every
 * other field is copied from the leaf.
 */
function aliasedLeafRelation(
  composer: ASTComposer,
  leaf: QuerySyntaxNode,
  context: NodeContext,
  tag: number,
  alias: string,
  columns: readonly string[] | undefined,
): number {
  const { writer } = composer;
  const region = composer.leafRegion;
  const root = astPayload(composer.leafRoot);
  const fields = ALIASED_FIELDS[tag]!;
  const held = astRecordMask(region, root);
  const mask =
    columns === undefined
      ? held | (1 << fields.alias)
      : held | (1 << fields.alias) | (1 << fields.columns);
  const record = writer.record(tag, mask);
  for (let field = 0, bits = mask; bits !== 0; field++, bits >>>= 1) {
    if ((bits & 1) === 0) {
      continue;
    }
    writer.put(
      record,
      field,
      field === fields.alias
        ? writer.string(alias)
        : field === fields.columns && columns !== undefined
          ? composer.strings(columns)
          : composer.leafPart(leaf, context, astRecordField(region, root, field)),
    );
  }
  return record;
}

/**
 * A join. ClickHouse requires a joined subquery to have an alias, so the
 * record tells the printer to name each derived operand without one
 * (`names_subqueries`). The fragment holds no alias for such an operand: a
 * generated name depends on the correlation names around it, which the
 * printer sees when it prints.
 */
function join(composer: ASTComposer, node: QueryJoinNode, context: NodeContext): number {
  const { body } = node;
  const { writer } = composer;
  let kind: string;
  let operands: { readonly left: QueryRelationNode; readonly right: QueryRelationNode };
  let condition: QueryJoinCondition | undefined;
  if ('cross' in body) {
    kind = 'cross';
    operands = body.cross;
  } else if ('inner' in body) {
    kind = 'inner';
    operands = body.inner;
    condition = body.inner.condition;
  } else if ('left' in body) {
    kind = 'left';
    operands = body.left;
    condition = body.left.condition;
  } else if ('right' in body) {
    kind = 'right';
    operands = body.right;
    condition = body.right.condition;
  } else {
    kind = 'full';
    operands = body.full;
    condition = body.full.condition;
  }
  const left = composeRelation(composer, operands.left, context);
  const leftForm = composer.form;
  const leftUnnamable = leftForm === FORM.derived && composer.derived === 0;
  const right = composeRelation(composer, operands.right, context);
  if (leftForm === FORM.hole || composer.form === FORM.hole) {
    // Whether a join can name a derived operand depends on the operand.
    composer.slotValueNeeded();
  }
  if (leftUnnamable || (composer.form === FORM.derived && composer.derived === 0)) {
    throw new LoweringError('a joined derived table with FINAL or SAMPLE needs an alias');
  }
  let on = 0;
  let using = 0;
  if (condition !== undefined && 'on' in condition) {
    on = composeExpression(composer, condition.on, context);
  } else if (condition !== undefined) {
    const columns: number[] = [];
    for (const column of condition.using.columns) {
      columns.push(
        composer.record(AST_TAG.identifier, IDENTIFIER.parts, composer.strings([column])),
      );
    }
    using = composer.listOf(columns);
  }
  const word = composer.record(
    AST_TAG.join,
    JOIN.left,
    left,
    JOIN.right,
    right,
    JOIN.kind,
    writer.string(kind),
    JOIN.on,
    on,
    JOIN.using,
    using,
    JOIN.names_subqueries,
    writer.boolean(true),
  );
  composer.form = FORM.join;
  return word;
}

/** The handlers of a relation position. */
const RELATIONS: QueryNodeVisitor<number, ASTComposer> = {
  unbound: (slot, composer) => {
    // An alias that an aliased relation passes needs the relation it names.
    if (composer.pendingAlias !== null && composer.holds(slot)) {
      composer.slotValueNeeded();
    }
    const hole = composer.hole(slot, HOLE.relation);
    if (hole === 0) {
      throw unbound();
    }
    return hole;
  },
  macro: (node, composer, context) => composer.macro(node, context, relationElement),
  identifier: (node, composer) => {
    composer.readsTable(typeof node.body === 'string' ? node.body : node.body.at(-1)!);
    return table(
      composer,
      composer.record(
        AST_TAG.name,
        NAME.parts,
        composer.strings(typeof node.body === 'string' ? [node.body] : node.body),
      ),
    );
  },
  syntax: (node, composer, context) => {
    composer.readsText(node, true);
    const { position } = node.body.syntax;
    if (position === 'statement') {
      return derived(composer, node, context);
    }
    if (position === 'name') {
      const leaf = node as QuerySyntaxNode<'name'>;
      if (!composer.readLeaf(leaf)) {
        return composer.rawLeaf(leaf, context);
      }
      return table(composer, composer.leafPart(leaf, context, composer.leafRoot));
    }
    if (position !== 'relation' && position !== 'from_clause') {
      return notRelation(node);
    }
    const leaf = node as QuerySyntaxNode<'relation' | 'from_clause'>;
    return composer.readLeaf(leaf)
      ? leafRelation(composer, leaf, context)
      : composer.rawLeaf(leaf, context);
  },
  table_function: (node, composer, context) => {
    const { path } = tableFunctionParts(node.body.name, node.body.arguments, CATALOGS);
    if (path !== undefined) {
      composer.readsTable(typeof path === 'string' ? path : path.at(-1)!);
    }
    const columns = composer.pendingColumns;
    const alias = takeAlias(composer);
    const args = composer.list(node.body.arguments, context, expressionElement, NO_HOLE);
    composer.form = FORM.other;
    return composer.record(
      AST_TAG.table_function,
      TABLE_FUNCTION.name,
      composer.writer.string(node.body.name),
      TABLE_FUNCTION.args,
      args,
      TABLE_FUNCTION.alias,
      aliasWord(composer, alias),
      TABLE_FUNCTION.columns,
      columnsWord(composer, alias, columns),
    );
  },
  select: (node, composer, context) => derived(composer, node, context),
  values: (node, composer, context) => derived(composer, node, context),
  set_operation: (node, composer, context) => derived(composer, node, context),
  aliased_relation: (node, composer, context) => {
    const { relation, alias, columns } = node.body;
    const own = composer.name(alias, context);
    // An enclosing alias replaces this one; its columns replace these when it has some.
    if (composer.pendingAlias === null) {
      composer.pendingAlias = own;
      composer.pendingColumns = columns;
    } else if (composer.pendingColumns === undefined) {
      composer.pendingColumns = columns;
    }
    const inner = composeRelation(composer, relation, context);
    if (composer.pendingAlias === null) {
      composer.form = FORM.other;
      return inner;
    }
    // ClickHouse cannot alias a join, and text may hold its own alias; select from either.
    const pendingColumns = composer.pendingColumns;
    const taken = takeAlias(composer);
    const query = composer.record(
      AST_TAG.select,
      SELECT.items,
      composer.listOf([composer.record(AST_TAG.star)]),
      SELECT.from,
      inner,
    );
    composer.form = FORM.other;
    return composer.record(
      AST_TAG.derived,
      DERIVED.query,
      query,
      DERIVED.alias,
      aliasWord(composer, taken),
      DERIVED.columns,
      columnsWord(composer, taken, pendingColumns),
    );
  },
  join: (node, composer, context) => {
    // A join takes no alias; the pending one waits for the aliased relation around it.
    const { pendingAlias, pendingColumns } = composer;
    composer.pendingAlias = null;
    composer.pendingColumns = undefined;
    const word = join(composer, node, context);
    composer.pendingAlias = pendingAlias;
    composer.pendingColumns = pendingColumns;
    return word;
  },
  param: notRelation,
  placeholder: notRelation,
  native: notRelation,
  literal: notRelation,
  cte: notRelation,
  cse: notRelation,
  window: notRelation,
  window_specification: notRelation,
  window_reference: notRelation,
  named_window: notRelation,
  over: notRelation,
  binary: notRelation,
  unary: notRelation,
  coalesce: notRelation,
  case: notRelation,
  cast: notRelation,
  interval_literal: notRelation,
  subscript: notRelation,
  row: notRelation,
  scalar_subquery: notRelation,
  function_call: notRelation,
  aggregate_call: notRelation,
  like: notRelation,
  in: notRelation,
  between: notRelation,
  is_null: notRelation,
  select_item: notRelation,
  aliased_select_item: notRelation,
  select_star: notRelation,
  sort: notRelation,
  expressions: notRelation,
  grouping_sets: notRelation,
  group_by_clause: notRelation,
  node_list: notRelation,
  rollup: notRelation,
  cube: notRelation,
};

/**
 * Composes any node that is not a statement in its own position: a
 * relation, an expression, a `WITH` entry, a sort or a named window. A text
 * leaf is a `raw` record of its text.
 *
 * An invocation or a macro whose body is an expression composes as it does
 * inside a statement (`composeExpression`): a composition over the fragment
 * of the body when its template has one. Its values then take the same
 * positions at a root as below a parent.
 */
export function composeAny(composer: ASTComposer, node: QueryNode, context: NodeContext): number {
  const body = QueryInvocationNode.is(node)
    ? invocationRootKind(node)
    : node.kind === 'macro'
      ? macroExpansion(node.body).body.kind
      : undefined;
  if (body !== undefined && ANY_HANDLERS[body] === expressionElement) {
    return composeExpression(composer, node, context);
  }
  return composer.visit(node, ANY, context);
}

function anyElement(node: QueryNode, composer: ASTComposer, context: NodeContext): number {
  return composeAny(composer, node, context);
}

/** A text leaf at a root that is not a statement, which prints as written whether or not it parses. */
function anyText(node: QuerySyntaxNode, composer: ASTComposer, context: NodeContext): number {
  return composer.writtenLeaf(node, context);
}

/** The handlers of a root that is not a statement. */
const ANY: QueryNodeVisitor<number, ASTComposer> = {
  unbound: () => {
    throw unbound();
  },
  syntax: anyText,
  placeholder: expressionElement,
  group_by_clause: notSpliced,
  node_list: notSpliced,
  macro: (node, composer, context) => composer.macro(node, context, anyElement),
  select: composeStatementElement,
  values: composeStatementElement,
  set_operation: composeStatementElement,
  cte: withEntryOf,
  cse: withEntryOf,
  sort: sortOf,
  named_window: namedWindowOf,
  aliased_relation: relationElement,
  table_function: relationElement,
  join: relationElement,
  param: expressionElement,
  native: expressionElement,
  identifier: expressionElement,
  literal: expressionElement,
  window: expressionElement,
  window_specification: expressionElement,
  window_reference: expressionElement,
  over: expressionElement,
  binary: expressionElement,
  unary: expressionElement,
  coalesce: expressionElement,
  case: expressionElement,
  cast: expressionElement,
  interval_literal: expressionElement,
  subscript: expressionElement,
  row: expressionElement,
  scalar_subquery: expressionElement,
  function_call: expressionElement,
  aggregate_call: expressionElement,
  like: expressionElement,
  in: expressionElement,
  between: expressionElement,
  is_null: expressionElement,
  select_item: expressionElement,
  aliased_select_item: expressionElement,
  select_star: expressionElement,
  expressions: expressionElement,
  grouping_sets: expressionElement,
  rollup: expressionElement,
  cube: expressionElement,
};

/** {@link ANY} by node kind, for a kind that is read from a node. */
const ANY_HANDLERS: Readonly<Record<string, unknown>> = ANY;

function notStatement(node: QueryNode): never {
  throw new LoweringError(`a ${kindLabel(node)} node is not a statement`);
}

function notRelation(node: QueryNode): never {
  throw new LoweringError(`a ${kindLabel(node)} node is not a relation`);
}

/** A clause that a select composes in place, which no position splices on its own. */
function notSpliced(node: QueryNode): never {
  throw new LoweringError(
    `a ${kindLabel(node)} node is lowered by its select, not spliced as text`,
  );
}
