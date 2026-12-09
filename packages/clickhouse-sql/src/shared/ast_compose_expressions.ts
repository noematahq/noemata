import { astItemTag, astRecordField, astRecordMask } from '@noemata/sql/ast/ast_items.ts';
import { AST_TRUE, astPayload } from '@noemata/sql/ast/ast_words.ts';
import type { NodeContext } from '@noemata/sql/node_context.ts';
import { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import {
  isQueryNode,
  type QueryAggregateCallNode,
  type QueryBinaryNode,
  type QueryBinaryOperator,
  type QueryFunctionCallNode,
  type QueryInNode,
  type QueryLiteral,
  type QueryNode,
  type QuerySyntaxNode,
} from '@noemata/sql/query_node.ts';
import type { QueryNodeVisitor } from '@noemata/sql/query_node_visitor.ts';
import { QuerySlotNode } from '@noemata/sql/query_slot_node.ts';
import type { QueryTemplate } from '@noemata/sql/query_template.ts';
import type { SlotBinding, SlotTypes, TemplateValue } from '@noemata/sql/query_template_slot.ts';
import {
  ALIASED,
  AST_TAG,
  BETWEEN,
  BOOL,
  CALL,
  CASE,
  CASE_BRANCH,
  CAST,
  IDENTIFIER,
  INTERVAL,
  NAME,
  NUMBER,
  STAR,
  STRING,
  SUBQUERY,
  TUPLE,
} from '../../artifacts/ast_tags.ts';
import { FORM, HOLE, kindLabel, unbound, type ASTComposer } from './ast_compose.ts';
import {
  composeRenderedWindowSpec,
  composeStatement,
  composeWindowOf,
  HOLE_COMPOSERS,
} from './ast_compose_statements.ts';
import { callFlags } from './ast_encode.ts';
import {
  combinedAggregateName,
  functionOfBinaryOperator,
  isVariadicBinaryFunction,
  negatableOperatorFunction,
  omitsStarArgument,
  SUBSCRIPT_FUNCTION,
  type BinaryFunctionName,
} from './call_reading.ts';
import { AST_FLAG_SUBQUERY, AST_FLAG_WINDOW } from './ast_flags.ts';
import { macroExpansion } from './expand_macro.ts';
import { LoweringError } from './lowering_error.ts';
import { CLICKHOUSE_TYPE_NAMES } from './logical_type_names.ts';
import { quoteString } from './text.ts';

/**
 * The mapping from the query nodes of an expression position to ClickHouse
 * records. A parameter takes its position in the order the handlers compose
 * their children, which is not always the order of the text: an `IN` set is
 * composed before the tested expression. A handler throws `LoweringError`
 * for what ClickHouse cannot express. `FORM` in `ast_compose.ts` says what
 * each handler reports to its parent.
 *
 * @module
 */

/**
 * Composes the expression `node` read in `context`; an authored node
 * composes its expression, and a slot the value its invocation binds, or
 * the parameter record of a literal slot value
 * (`ASTComposer.literalSlotArgument`). A
 * closed interned node of a kind that {@link keptForm} names is a reference
 * to the fragment it keeps (`ASTComposer.keptNode`). An invocation whose
 * prepared body is of such a kind is a composition over the fragment of
 * that body (`ASTComposer.composition`), unless its template composes
 * inline.
 */
export function composeExpression(
  composer: ASTComposer,
  node: QueryNode,
  context: NodeContext,
): number {
  if (node.kind === 'authored') {
    return composeExpression(composer, node.body.expression, context);
  }
  if (QuerySlotNode.is(node)) {
    const literal = composer.literalSlotArgument(node, node, context);
    if (literal !== 0) {
      composer.form = FORM.other;
      return literal;
    }
    const value = composer.slotValue(node, context);
    // A slot that reads as no node goes to the visit, which refuses it or passes it to `unbound`.
    if (value !== node) {
      return composeExpression(composer, value, composer.valueContext);
    }
  } else if (QueryInvocationNode.is(node)) {
    const { template, prepared } = node;
    // A rewrite can give an invocation a body other than its template's, which has no fragment.
    if (prepared === template.prepared && isQueryNode(prepared)) {
      const word = composition(composer, template, prepared, node.arguments, context, false);
      if (word !== 0) {
        return word;
      }
    }
  }
  if (node.keepsAST && !composer.kept) {
    const form = keptForm(node);
    if (form !== undefined) {
      const word = composer.keptNode(node, context, composeExpressionElement);
      if (word !== 0) {
        composer.form = form;
        composer.chainName = form === FORM.logical ? logicalName(node) : '';
        return word;
      }
    }
  }
  return composer.visit(node, EXPRESSIONS, context);
}

/**
 * The form that the handler of an expression node reports whatever the
 * nodes below are, or `undefined` for a node that keeps no fragment in an
 * expression position:
 *
 * - a node whose form is that of a node below (a unary plus, `native`, a
 *   macro) or whose record a parent writes into (`over`, `window`);
 * - a node that composes differently in another position (a select, a set
 *   operation, the select item kinds, an identifier);
 * - a node that holds a value of one statement (a parameter, a placeholder);
 * - a literal, whose record is smaller than a reference.
 */
function keptForm(node: QueryNode): number | undefined {
  switch (node.kind) {
    case 'binary':
      return isVariadicBinaryFunction(binaryFunction(node.body.operator))
        ? FORM.logical
        : FORM.other;
    case 'unary':
      return 'plus' in node.body.operator ? undefined : FORM.other;
    case 'function_call':
    case 'aggregate_call':
    case 'coalesce':
      // `exists` over a subquery reports `FORM.other`; no parent tells the two apart.
      return FORM.call;
    case 'scalar_subquery':
      return FORM.subquery;
    case 'case':
    case 'cast':
    case 'subscript':
    case 'row':
    case 'like':
    case 'in':
    case 'between':
    case 'is_null':
      return FORM.other;
    default:
      return undefined;
  }
}

/** The function of the `and` or `or` binary node `node`. */
function logicalName(node: QueryNode): string {
  return node.kind === 'binary' ? binaryFunction(node.body.operator) : '';
}

/**
 * A composition over the prepared body `body` of `template` with the slot
 * values `args`, read in `context` (`ASTComposer.composition`), with the
 * form of the body's root; `0` when the body composes where it is read: its
 * root is of no kind that {@link keptForm} names, or the template composes
 * inline. `module` says that the template is a constant of this dialect.
 */
function composition(
  composer: ASTComposer,
  template: QueryTemplate<SlotTypes, TemplateValue>,
  body: QueryNode,
  args: readonly SlotBinding[],
  context: NodeContext,
  module: boolean,
): number {
  const form = keptForm(body);
  if (form === undefined) {
    return 0;
  }
  const word = composer.composition(
    template,
    body,
    args,
    context,
    composeExpressionElement,
    HOLE.expression,
    HOLE_COMPOSERS,
    module,
  );
  if (word !== 0) {
    composer.form = form;
    composer.chainName = form === FORM.logical ? logicalName(body) : '';
  }
  return word;
}

/** {@link composeExpression} as an `ElementComposer`. */
function composeExpressionElement(
  node: QueryNode,
  composer: ASTComposer,
  context: NodeContext,
): number {
  return composeExpression(composer, node, context);
}

/**
 * Composes the call that `node` is under an `OVER`: a `call` record in
 * function form whose `over` field is reserved and not written. The caller
 * writes the field after it composed the window. A node that is no call is
 * refused after it was composed, so its parameters take their positions
 * first.
 */
function composeWindowed(composer: ASTComposer, node: QueryNode, context: NodeContext): number {
  if (node.kind === 'authored') {
    return composeWindowed(composer, node.body.expression, context);
  }
  return composer.visit(node, WINDOWED_CALLS, context);
}

function composeWindowedElement(
  node: QueryNode,
  composer: ASTComposer,
  context: NodeContext,
): number {
  return composeWindowed(composer, node, context);
}

/**
 * Composes a select item. In a prepared body a slot of the body is a hole
 * for one select item. An invocation whose prepared body is a select item is
 * a composition over the fragment of that body (`ASTComposer.composition`),
 * unless its template composes inline.
 */
function composeSelectItem(composer: ASTComposer, item: QueryNode, context: NodeContext): number {
  if (QuerySlotNode.is(item)) {
    // A slot of an expression kind holds an expression, whose literal value is a parameter record.
    if (composer.holds(item) && slotHoldsSelectItem(item)) {
      const hole = composer.hole(item, HOLE.select_item);
      composer.form = FORM.other;
      return hole;
    }
    return composeExpression(composer, item, context);
  }
  if (QueryInvocationNode.is(item)) {
    const { template, prepared } = item;
    if (prepared === template.prepared && isQueryNode(prepared) && isSelectItemKind(prepared)) {
      const word = composer.composition(
        template,
        prepared,
        item.arguments,
        context,
        composeSelectItemElement,
        HOLE.select_item,
        HOLE_COMPOSERS,
        false,
      );
      if (word !== 0) {
        composer.form = FORM.other;
        return word;
      }
    }
    return composeExpression(composer, item, context);
  }
  if (item.kind === 'syntax' && item.body.syntax.position === 'select_item') {
    const leaf = item as QuerySyntaxNode<'select_item'>;
    return composer.readLeaf(leaf)
      ? leafExpression(composer, leaf, context)
      : composer.rawLeaf(leaf, context);
  }
  if (item.kind === 'select_item') {
    return composeExpression(composer, item.body.expression, context);
  }
  if (item.kind === 'aliased_select_item') {
    const expression = composer.composeRead(item.body.item, context, composeItemExpression);
    const alias = composer.nameWord(item.body.alias, context);
    composer.form = FORM.other;
    return composer.record(AST_TAG.aliased, ALIASED.expression, expression, ALIASED.alias, alias);
  }
  if (item.kind === 'select_star') {
    const { qualifier } = item.body;
    const name =
      qualifier === undefined
        ? 0
        : composer.record(
            AST_TAG.name,
            NAME.parts,
            composer.strings(pathOf(composer.identifier(qualifier, context))),
          );
    composer.form = FORM.other;
    return composer.record(AST_TAG.star, STAR.qualifier, name);
  }
  return composeExpression(composer, item, context);
}

/** Whether the slot `slot` takes a select item. */
function slotHoldsSelectItem(slot: QuerySlotNode): boolean {
  const { types } = slot.body;
  return types === 'select_item' || (Array.isArray(types) && types.includes('select_item'));
}

/** Whether `node` is of a kind that only a select item position composes. */
function isSelectItemKind(node: QueryNode): boolean {
  return (
    node.kind === 'select_item' ||
    node.kind === 'aliased_select_item' ||
    node.kind === 'select_star' ||
    (node.kind === 'syntax' && node.body.syntax.position === 'select_item')
  );
}

/** {@link composeSelectItem} as an `ElementComposer`. */
export function composeSelectItemElement(
  node: QueryNode,
  composer: ASTComposer,
  context: NodeContext,
): number {
  return composeSelectItem(composer, node, context);
}

/** The expression of the select item an aliased item names. */
function composeItemExpression(
  item: QueryNode,
  composer: ASTComposer,
  context: NodeContext,
): number {
  if (item.kind !== 'select_item') {
    throw new LoweringError(`a ${kindLabel(item)} node is not a select item`);
  }
  return composeExpression(composer, item.body.expression, context);
}

/** The parts of an identifier name or path. */
function pathOf(body: string | string[]): string[] {
  return typeof body === 'string' ? [body] : body;
}

/** The ClickHouse function of a binary operator, which the key of its one field names. */
function binaryFunction(operator: QueryBinaryOperator): BinaryFunctionName {
  for (const name in operator) {
    const spelled = functionOfBinaryOperator(name);
    if (spelled !== undefined) {
      return spelled;
    }
  }
  throw new LoweringError('a binary operator has no name');
}

/** The dotted name of a function. */
function functionName(name: string | readonly string[]): string {
  return typeof name === 'string' ? name : name.join('.');
}

/** A `call` record that the printer spells as an operator. The caller sets the form. */
function operatorCall(composer: ASTComposer, name: string, args: readonly number[]): number {
  const writer = composer.writer;
  writer.flag(callFlags(name, false, false, false));
  return composer.record(
    AST_TAG.call,
    CALL.name,
    writer.string(name),
    CALL.args,
    composer.listOf(args),
    CALL.operator,
    AST_TRUE,
  );
}

/**
 * A `call` record in function form over the list word `args`, with the list
 * word `parameters` when it is not `0`. A windowed call reserves its `over`
 * field. `chain` is the name a parent `and` or `or` reads: the name of an
 * operator that is written in function form because it has a window.
 */
function functionCall(
  composer: ASTComposer,
  name: string,
  args: number,
  parameters: number,
  windowed: boolean,
  chain: string,
): number {
  const writer = composer.writer;
  writer.flag(callFlags(name, false, false, windowed));
  composer.form = FORM.call;
  composer.chainName = chain;
  if (!windowed) {
    return composer.record(
      AST_TAG.call,
      CALL.name,
      writer.string(name),
      CALL.args,
      args,
      CALL.parameters,
      parameters,
    );
  }
  const record = writer.record(
    AST_TAG.call,
    (1 << CALL.name) |
      (1 << CALL.args) |
      (parameters === 0 ? 0 : 1 << CALL.parameters) |
      (1 << CALL.over),
  );
  writer.put(record, CALL.name, writer.string(name));
  writer.put(record, CALL.args, args);
  if (parameters !== 0) {
    writer.put(record, CALL.parameters, parameters);
  }
  return record;
}

/** The function form of the operator call `name` over `args`, for an `OVER`. */
function windowedCall(composer: ASTComposer, name: string, args: readonly number[]): number {
  return functionCall(composer, name, composer.listOf(args), 0, true, name);
}

/** A `subquery` record of the statement `node`. */
function subquery(composer: ASTComposer, node: QueryNode, context: NodeContext): number {
  const query = composeStatement(composer, node, context);
  composer.writer.flag(AST_FLAG_SUBQUERY);
  composer.form = FORM.subquery;
  return composer.record(AST_TAG.subquery, SUBQUERY.query, query);
}

/** The record of a literal; a string is quoted from its value. */
function literal(composer: ASTComposer, body: QueryLiteral): number {
  const writer = composer.writer;
  if ('number' in body) {
    return composer.record(AST_TAG.number, NUMBER.text, writer.string(body.number.text));
  }
  if ('string' in body) {
    return composer.record(
      AST_TAG.string,
      STRING.text,
      writer.string(quoteString(body.string.value)),
    );
  }
  if ('bool' in body) {
    return composer.record(AST_TAG.bool, BOOL.value, writer.boolean(body.bool.value));
  }
  return composer.record(AST_TAG.null);
}

/**
 * The parse of an expression or select item leaf, which `composer` read
 * (`ASTComposer.readLeaf`), with the form its root gives it.
 */
function leafExpression(
  composer: ASTComposer,
  leaf: QuerySyntaxNode,
  context: NodeContext,
): number {
  const region = composer.leafRegion;
  const root = astPayload(composer.leafRoot);
  const tag = astItemTag(region, root);
  let form: number = FORM.other;
  let chainName = composer.chainName;
  if (tag === AST_TAG.subquery) {
    form = FORM.subquery;
  } else if (tag === AST_TAG.raw) {
    form = FORM.raw;
  } else if (tag === AST_TAG.call) {
    if (astRecordField(region, root, CALL.operator) !== AST_TRUE) {
      form = FORM.call;
      chainName = '';
    } else {
      const name = region.text(astPayload(astRecordField(region, root, CALL.name)));
      if (isVariadicBinaryFunction(name)) {
        form =
          (astRecordMask(region, root) & WINDOW_FILTER_OR_PARAMETERS) !== 0
            ? FORM.call
            : FORM.logical;
        chainName = name;
      }
    }
  }
  const word = composer.leafWhole(leaf, context);
  composer.form = form;
  composer.chainName = chainName;
  return word;
}

/** The fields of a call read from text that a windowed call keeps; `OVER` comes from the node. */
const WINDOWED_CALL_FIELDS =
  (1 << CALL.name) |
  (1 << CALL.args) |
  (1 << CALL.distinct) |
  (1 << CALL.parameters) |
  (1 << CALL.filter) |
  (1 << CALL.nulls);

/** The fields of a call that keep it out of a chain of `and` or `or`. */
const WINDOW_FILTER_OR_PARAMETERS = (1 << CALL.over) | (1 << CALL.filter) | (1 << CALL.parameters);

/**
 * The `and` or `or` call of the binary node `node`, of the function `name`:
 * a call over its two operands that is chained to the first. The printer
 * writes a first operand that is a call of the same name without a window, a
 * filter or parameters as part of this call, so a left-nested chain prints
 * as the parser reads it: one call. A right operand that is itself a chain
 * stays nested.
 */
function logicalChain(
  composer: ASTComposer,
  node: QueryBinaryNode,
  name: string,
  context: NodeContext,
): number {
  const left = composeExpression(composer, node.body.left, context);
  const leftForm = composer.form;
  const leftName = composer.chainName;
  const right = composeExpression(composer, node.body.right, context);
  // The first operand is judged after the operand beside it is composed.
  if (leftForm === FORM.hole) {
    composer.slotValueNeeded();
  }
  if (leftForm === FORM.call && leftName === name) {
    throw new LoweringError(`a windowed or filtered ${name} call cannot be folded into a chain`);
  }
  const writer = composer.writer;
  writer.flag(callFlags(name, false, false, false));
  const call = composer.record(
    AST_TAG.call,
    CALL.name,
    writer.string(name),
    CALL.args,
    composer.listOf([left, right]),
    CALL.operator,
    AST_TRUE,
    CALL.chained,
    AST_TRUE,
  );
  composer.form = FORM.logical;
  composer.chainName = name;
  return call;
}

/** The set of an `IN`: a `subquery` record, or a `tuple` record of the values. */
function inSet(composer: ASTComposer, node: QueryInNode, context: NodeContext): number {
  const { source } = node.body;
  if (!('values' in source)) {
    return subquery(composer, source.subquery, context);
  }
  return composer.record(
    AST_TAG.tuple,
    TUPLE.items,
    composer.list(source.values.expressions, context, composeExpressionElement, HOLE.expressions),
  );
}

/**
 * A function call. In an expression position, `exists` over a subquery is
 * the operator; under an `OVER` every call is in function form.
 */
function composeFunctionCall(
  composer: ASTComposer,
  node: QueryFunctionCallNode,
  context: NodeContext,
  windowed: boolean,
): number {
  const name = functionName(node.body.name);
  const args = composer.words(
    node.body.arguments,
    context,
    composeExpressionElement,
    HOLE.expressions,
  );
  // With one argument, the form is the argument's.
  if (!windowed && name === 'exists' && args.length === 1) {
    if (composer.form === FORM.hole) {
      composer.slotValueNeeded();
    }
    if (composer.form === FORM.subquery) {
      composer.form = FORM.other;
      return operatorCall(composer, name, args);
    }
  }
  return functionCall(composer, name, composer.listOf(args), 0, windowed, '');
}

function composeAggregateCall(
  composer: ASTComposer,
  node: QueryAggregateCallNode,
  context: NodeContext,
  windowed: boolean,
): number {
  const { name, parameters, arguments: args, within_group: withinGroup, filter } = node.body;
  if (composer.count(withinGroup, context) > 0) {
    throw new LoweringError('ClickHouse has no WITHIN GROUP');
  }
  const callName = functionName(name);
  const star = 'star' in args;
  let argumentWords: number[];
  if ('star' in args) {
    argumentWords = omitsStarArgument(callName) ? [] : [composer.record(AST_TAG.star)];
  } else {
    argumentWords = composer.words(
      args.expressions,
      context,
      composeExpressionElement,
      HOLE.expressions,
    );
  }
  const parameterList = composer.listWord(
    parameters,
    context,
    composeExpressionElement,
    HOLE.expressions,
  );
  const distinct =
    'expressions' in args && args.quantifier !== undefined && 'distinct' in args.quantifier;
  const filtered = composer.present(filter, context);
  if (filtered) {
    // The condition of the `If` combinator is the last argument.
    const condition = composeExpression(composer, filter, context);
    if (star || argumentWords.length === 0) {
      argumentWords = [condition];
    } else {
      argumentWords.push(condition);
    }
  }
  return functionCall(
    composer,
    combinedAggregateName(callName, distinct, filtered),
    composer.listOf(argumentWords),
    parameterList,
    windowed,
    '',
  );
}

function notExpression(node: QueryNode): never {
  throw new LoweringError(`a ${kindLabel(node)} node is not an expression`);
}

function notCall(): never {
  throw new LoweringError('only a function call can take an OVER clause');
}

/** A node that composes as no call: composed as an expression, then refused an `OVER`. */
function composedNotCall(node: QueryNode, composer: ASTComposer, context: NodeContext): never {
  composer.visit(node, EXPRESSIONS, context);
  return notCall();
}

/** The handlers of an expression position. Each sets `form`. */
const EXPRESSIONS: QueryNodeVisitor<number, ASTComposer> = {
  unbound: (slot, composer) => {
    const hole = composer.hole(slot);
    if (hole !== 0) {
      return hole;
    }
    throw unbound();
  },
  syntax: (node, composer, context) => {
    const { position } = node.body.syntax;
    if (position === 'name') {
      const leaf = node as QuerySyntaxNode<'name'>;
      if (!composer.readLeaf(leaf)) {
        return composer.rawLeaf(leaf, context);
      }
      // A name and an identifier hold the same list of parts.
      const parts = composer.leafPart(
        leaf,
        context,
        astRecordField(composer.leafRegion, astPayload(composer.leafRoot), NAME.parts),
      );
      composer.form = FORM.other;
      return composer.record(AST_TAG.identifier, IDENTIFIER.parts, parts);
    }
    if (position === 'select_item') {
      // A select item a slot binds composes here, as the other select item kinds do.
      return composeSelectItem(composer, node, context);
    }
    if (position !== 'expression') {
      return notExpression(node);
    }
    const leaf = node as QuerySyntaxNode<'expression'>;
    return composer.readLeaf(leaf)
      ? leafExpression(composer, leaf, context)
      : composer.rawLeaf(leaf, context);
  },
  placeholder: (node, composer, context) => {
    composer.form = FORM.other;
    return composer.placeholder(
      context.lookupParameter(node.body.name),
      CLICKHOUSE_TYPE_NAMES[node.body.type],
    );
  },
  native: (node, composer, context) => composeExpression(composer, node.body.node, context),
  param: (node, composer) => {
    composer.form = FORM.other;
    return composer.parameter(node.body.value, CLICKHOUSE_TYPE_NAMES[node.body.type]);
  },
  identifier: (node, composer) => {
    composer.form = FORM.other;
    return composer.record(
      AST_TAG.identifier,
      IDENTIFIER.parts,
      composer.strings(pathOf(node.body)),
    );
  },
  literal: (node, composer) => {
    composer.form = FORM.other;
    return literal(composer, node.body);
  },
  macro: (node, composer, context) => {
    const expansion = macroExpansion(node.body);
    const word = composition(
      composer,
      expansion.template,
      expansion.body,
      expansion.arguments(node.body),
      context,
      true,
    );
    return word !== 0 ? word : composer.macro(node, context, composeExpressionElement);
  },
  binary: (node, composer, context) => {
    const name = binaryFunction(node.body.operator);
    if (isVariadicBinaryFunction(name)) {
      return logicalChain(composer, node, name, context);
    }
    const left = composeExpression(composer, node.body.left, context);
    const right = composeExpression(composer, node.body.right, context);
    composer.form = FORM.other;
    return operatorCall(composer, name, [left, right]);
  },
  unary: (node, composer, context) => {
    const operand = composeExpression(composer, node.body.expression, context);
    if ('plus' in node.body.operator) {
      // Unary plus is its operand, and so has its operand's form.
      return operand;
    }
    composer.form = FORM.other;
    return operatorCall(composer, 'not' in node.body.operator ? 'not' : 'negate', [operand]);
  },
  coalesce: (node, composer, context) =>
    functionCall(
      composer,
      'coalesce',
      composer.list(node.body.expressions, context, composeExpressionElement, HOLE.expressions),
      0,
      false,
      '',
    ),
  case: (node, composer, context) => {
    const operand = composer.writesField(node.body.operand, context)
      ? composeExpression(composer, node.body.operand, context)
      : 0;
    const branches: number[] = [];
    for (const branch of node.body.branches) {
      const when = composeExpression(composer, branch.when, context);
      const then = composeExpression(composer, branch.then, context);
      branches.push(
        composer.record(AST_TAG.case_branch, CASE_BRANCH.when, when, CASE_BRANCH.then, then),
      );
    }
    const otherwise = composer.writesField(node.body.else, context)
      ? composeExpression(composer, node.body.else, context)
      : 0;
    composer.form = FORM.other;
    return composer.record(
      AST_TAG.case,
      CASE.operand,
      operand,
      CASE.branches,
      composer.listOf(branches),
      CASE.else,
      otherwise,
    );
  },
  cast: (node, composer, context) => {
    const expression = composeExpression(composer, node.body.expression, context);
    composer.form = FORM.other;
    return composer.record(
      AST_TAG.cast,
      CAST.expression,
      expression,
      CAST.type,
      composer.writer.string(CLICKHOUSE_TYPE_NAMES[node.body.type]),
    );
  },
  interval_literal: (node, composer, context) => {
    const { body } = node;
    const writer = composer.writer;
    const value =
      'placeholder' in body
        ? composer.placeholder(
            context.lookupParameter(body.placeholder),
            CLICKHOUSE_TYPE_NAMES.uint32,
          )
        : composer.record(AST_TAG.number, NUMBER.text, writer.string(String(body.value)));
    composer.form = FORM.other;
    return composer.record(
      AST_TAG.interval,
      INTERVAL.value,
      value,
      INTERVAL.unit,
      writer.string(body.unit.toUpperCase()),
    );
  },
  subscript: (node, composer, context) => {
    const expression = composeExpression(composer, node.body.expression, context);
    const index = composeExpression(composer, node.body.index, context);
    composer.form = FORM.other;
    return operatorCall(composer, SUBSCRIPT_FUNCTION, [expression, index]);
  },
  row: (node, composer, context) => {
    const items = composer.list(
      node.body.expressions,
      context,
      composeExpressionElement,
      HOLE.expressions,
    );
    composer.form = FORM.other;
    return composer.record(AST_TAG.tuple, TUPLE.items, items);
  },
  scalar_subquery: (node, composer, context) => subquery(composer, node.body.query, context),
  function_call: (node, composer, context) => composeFunctionCall(composer, node, context, false),
  aggregate_call: (node, composer, context) => composeAggregateCall(composer, node, context, false),
  like: (node, composer, context) => {
    if (composer.present(node.body.escape, context)) {
      throw new LoweringError('ClickHouse has no LIKE … ESCAPE');
    }
    const expression = composeExpression(composer, node.body.expression, context);
    const pattern = composeExpression(composer, node.body.pattern, context);
    composer.form = FORM.other;
    return operatorCall(composer, negatableOperatorFunction('like', node.body.negated), [
      expression,
      pattern,
    ]);
  },
  in: (node, composer, context) => {
    // The set is composed before the tested expression, so its parameters take their positions first.
    const set = inSet(composer, node, context);
    const expression = composeExpression(composer, node.body.expression, context);
    composer.form = FORM.other;
    return operatorCall(composer, negatableOperatorFunction('in', node.body.negated), [
      expression,
      set,
    ]);
  },
  between: (node, composer, context) => {
    if (node.body.symmetry !== undefined && 'symmetric' in node.body.symmetry) {
      throw new LoweringError('ClickHouse has no BETWEEN SYMMETRIC');
    }
    const expression = composeExpression(composer, node.body.expression, context);
    const lower = composeExpression(composer, node.body.lower, context);
    const upper = composeExpression(composer, node.body.upper, context);
    composer.form = FORM.other;
    return composer.record(
      AST_TAG.between,
      BETWEEN.expression,
      expression,
      BETWEEN.lower,
      lower,
      BETWEEN.upper,
      upper,
      BETWEEN.negated,
      node.body.negated ? AST_TRUE : 0,
    );
  },
  is_null: (node, composer, context) => {
    const expression = composeExpression(composer, node.body.expression, context);
    composer.form = FORM.other;
    return operatorCall(composer, negatableOperatorFunction('is_null', node.body.negated), [
      expression,
    ]);
  },
  over: (node, composer, context) => {
    const call = composeWindowed(composer, node.body.expression, context);
    const form = composer.form;
    const chainName = composer.chainName;
    const window = composer.composeAs(node.body.window, context, composeWindowOf);
    composer.writer.put(call, CALL.over, window);
    composer.form = form;
    composer.chainName = chainName;
    return call;
  },
  window: (node, composer, context) => {
    const spec = composeRenderedWindowSpec(composer, node, context);
    const call = composeWindowed(composer, node.body.expression, context);
    composer.writer.put(call, CALL.over, spec);
    return call;
  },
  select_item: (node, composer, context) => composeSelectItem(composer, node, context),
  aliased_select_item: (node, composer, context) => composeSelectItem(composer, node, context),
  select_star: (node, composer, context) => composeSelectItem(composer, node, context),
  select: (node, composer, context) => subquery(composer, node, context),
  set_operation: (node, composer, context) => subquery(composer, node, context),
  cte: notExpression,
  cse: notExpression,
  window_specification: notExpression,
  window_reference: notExpression,
  named_window: notExpression,
  sort: notExpression,
  expressions: notExpression,
  grouping_sets: notExpression,
  group_by_clause: notExpression,
  node_list: notExpression,
  rollup: notExpression,
  cube: notExpression,
  aliased_relation: notExpression,
  table_function: notExpression,
  join: notExpression,
  values: notExpression,
};

/**
 * The handlers of an expression that takes an `OVER`: each composes its
 * call in function form, since an operator such as `a + b` cannot carry the
 * clause, with the `over` field reserved.
 */
const WINDOWED_CALLS: QueryNodeVisitor<number, ASTComposer> = {
  unbound: (slot, composer, context) => {
    EXPRESSIONS.unbound!(slot, composer, context);
    return notCall();
  },
  syntax: (node, composer, context) => {
    const { position } = node.body.syntax;
    if (position !== 'expression' && position !== 'select_item') {
      EXPRESSIONS.syntax(node, composer, context);
      return notCall();
    }
    const leaf = node as QuerySyntaxNode<'expression' | 'select_item'>;
    if (!composer.readLeaf(leaf)) {
      return notCall();
    }
    const region = composer.leafRegion;
    const root = astPayload(composer.leafRoot);
    if (astItemTag(region, root) !== AST_TAG.call) {
      return notCall();
    }
    const name = region.text(astPayload(astRecordField(region, root, CALL.name)));
    const operator = astRecordField(region, root, CALL.operator) === AST_TRUE;
    // The call is written again without its operator spelling, with the
    // `over` field reserved for the caller to write.
    const { writer } = composer;
    writer.flag(AST_FLAG_WINDOW);
    const held = astRecordMask(region, root) & WINDOWED_CALL_FIELDS;
    const record = writer.record(AST_TAG.call, held | (1 << CALL.over));
    composer.leafFields(leaf, context, record, held);
    composer.form = FORM.call;
    // A windowed `and` or `or` keeps its window, so a parent of that name does not fold it.
    composer.chainName = operator && isVariadicBinaryFunction(name) ? name : '';
    return record;
  },
  native: (node, composer, context) => composeWindowed(composer, node.body.node, context),
  macro: (node, composer, context) => composer.macro(node, context, composeWindowedElement),
  binary: (node, composer, context) => {
    const name = binaryFunction(node.body.operator);
    const left = composeExpression(composer, node.body.left, context);
    if (isVariadicBinaryFunction(name) && composer.form === FORM.hole) {
      composer.slotValueNeeded();
    }
    if (isVariadicBinaryFunction(name) && composer.chainName === name) {
      if (composer.form === FORM.call) {
        throw new LoweringError(
          `a windowed or filtered ${name} call cannot be folded into a chain`,
        );
      }
      if (composer.form === FORM.logical) {
        throw new LoweringError(`a windowed ${name} chain has no function form`);
      }
    }
    const right = composeExpression(composer, node.body.right, context);
    return windowedCall(composer, name, [left, right]);
  },
  unary: (node, composer, context) => {
    if ('plus' in node.body.operator) {
      return composeWindowed(composer, node.body.expression, context);
    }
    const operand = composeExpression(composer, node.body.expression, context);
    return windowedCall(composer, 'not' in node.body.operator ? 'not' : 'negate', [operand]);
  },
  coalesce: (node, composer, context) =>
    functionCall(
      composer,
      'coalesce',
      composer.list(node.body.expressions, context, composeExpressionElement, HOLE.expressions),
      0,
      true,
      '',
    ),
  subscript: (node, composer, context) => {
    const expression = composeExpression(composer, node.body.expression, context);
    const index = composeExpression(composer, node.body.index, context);
    return windowedCall(composer, SUBSCRIPT_FUNCTION, [expression, index]);
  },
  // `EXISTS (…)` with a window is in function form, as every windowed call is.
  function_call: (node, composer, context) => composeFunctionCall(composer, node, context, true),
  aggregate_call: (node, composer, context) => composeAggregateCall(composer, node, context, true),
  like: (node, composer, context) => {
    if (composer.present(node.body.escape, context)) {
      throw new LoweringError('ClickHouse has no LIKE … ESCAPE');
    }
    const expression = composeExpression(composer, node.body.expression, context);
    const pattern = composeExpression(composer, node.body.pattern, context);
    return windowedCall(composer, negatableOperatorFunction('like', node.body.negated), [
      expression,
      pattern,
    ]);
  },
  in: (node, composer, context) => {
    const set = inSet(composer, node, context);
    const expression = composeExpression(composer, node.body.expression, context);
    return windowedCall(composer, negatableOperatorFunction('in', node.body.negated), [
      expression,
      set,
    ]);
  },
  is_null: (node, composer, context) => {
    const expression = composeExpression(composer, node.body.expression, context);
    return windowedCall(composer, negatableOperatorFunction('is_null', node.body.negated), [
      expression,
    ]);
  },
  over: (node, composer, context) => {
    // The inner window is composed for its parameters and replaced by the outer one.
    const call = composeWindowed(composer, node.body.expression, context);
    const form = composer.form;
    const chainName = composer.chainName;
    composer.composeAs(node.body.window, context, composeWindowOf);
    composer.form = form;
    composer.chainName = chainName;
    return call;
  },
  window: (node, composer, context) => {
    composeRenderedWindowSpec(composer, node, context);
    return composeWindowed(composer, node.body.expression, context);
  },
  select_item: (node, composer, context) =>
    composeWindowed(composer, node.body.expression, context),
  placeholder: composedNotCall,
  param: composedNotCall,
  identifier: composedNotCall,
  literal: composedNotCall,
  case: composedNotCall,
  cast: composedNotCall,
  interval_literal: composedNotCall,
  row: composedNotCall,
  scalar_subquery: composedNotCall,
  between: composedNotCall,
  aliased_select_item: composedNotCall,
  select_star: composedNotCall,
  select: composedNotCall,
  set_operation: composedNotCall,
  cte: composedNotCall,
  cse: composedNotCall,
  window_specification: composedNotCall,
  window_reference: composedNotCall,
  named_window: composedNotCall,
  sort: composedNotCall,
  expressions: composedNotCall,
  grouping_sets: composedNotCall,
  group_by_clause: composedNotCall,
  node_list: composedNotCall,
  rollup: composedNotCall,
  cube: composedNotCall,
  aliased_relation: composedNotCall,
  table_function: composedNotCall,
  join: composedNotCall,
  values: composedNotCall,
};
