import { AST_FALSE, AST_PARAMETER, AST_PARAMETER_FIELDS } from '@noemata/sql/ast/ast_words.ts';
import type { ASTCursors } from '@noemata/sql/engine/ast_cursors.ts';
import { NO_CURSOR, type Cursor } from '@noemata/sql/engine/cursor.ts';
import type {
  ExpressionForm,
  ParameterLiterals,
  QueryForm,
} from '@noemata/sql/engine/statement_reader.ts';
import { MAX_NESTING_DEPTH } from '@noemata/sql/plan/plan_nesting_depth.ts';
import type { QueryIntervalUnit, QueryLogicalType } from '@noemata/sql/query_node.ts';
import {
  ALIASED,
  AST_TAG,
  BETWEEN,
  CALL,
  CASE,
  CASE_BRANCH,
  CAST,
  CTE,
  IDENTIFIER,
  INTERVAL,
  NAME,
  NUMBER,
  PARAM,
  ROWS,
  SCALAR,
  SELECT,
  SELECT_DISTINCT,
  SET_OPERAND,
  SET_OPERATION,
  SORT,
  STAR,
  STRING,
  SUBQUERY,
  TUPLE,
  WITH_CLAUSE,
} from '../../../artifacts/ast_tags.ts';
import { isAggregateCall } from '../aggregate_functions.ts';
import {
  aggregateSpelling,
  aggregatesStar,
  binaryOperatorFunction,
  coalesceCall,
  conditionalCall,
  operatorCall,
  UNSHAPED_SELECT_CLAUSES,
  type AggregateSpelling,
} from '../call_reading.ts';
import { castLogicalType, CLICKHOUSE_INTERVAL_UNITS, logicalType } from '../logical_type_names.ts';
import { ClickHouseParameterLiterals } from '../placeholder_literal_value.ts';
import { stringTextValue } from '../text.ts';

/**
 * What a `call` record reads as. An operator is recognized by the function
 * name ClickHouse gives it, whether the statement spells the operator or the
 * function.
 */
export const CALL_SHAPE = {
  /** A call the planner has no reading for. */
  other: 0,
  coalesce: 1,
  /** A call that reads as a binary operator (`binaryOperatorFunction`). */
  binary: 2,
  not: 3,
  negate: 4,
  /** `in` or `notIn` with a tuple of values. */
  in_list: 5,
  /** `in` or `notIn` with a query. */
  in_query: 6,
  like: 7,
  is_null: 8,
  /** `arrayElement(a, i)`, which `a[i]` parses to. */
  subscript: 9,
  exists: 10,
  aggregate: 11,
  window: 12,
  /** Any other function call. */
  function: 13,
  /** `if(c, a, b)`. */
  if: 14,
  multi_if: 15,
  if_null: 16,
} as const;

export type CallShape = (typeof CALL_SHAPE)[keyof typeof CALL_SHAPE];

/** The label of each call shape in a refusal reason. */
const CALL_LABELS: readonly string[] = [
  'syntax',
  'coalesce',
  'binary',
  'unary',
  'unary',
  'in',
  'in',
  'like',
  'is_null',
  'subscript',
  'function_call',
  'aggregate_call',
  'over',
  'function_call',
  'case',
  'case',
  'coalesce',
];

/**
 * Reads the records of ClickHouse fragments as the forms the in-memory
 * planner plans: which queries it models, what an expression is, what a call
 * means, and the parts of an aggregate call. It follows the reading of
 * `to_query_node.ts`, which reduces the same trees to query nodes, without
 * building a node.
 */
export class ClickHouseSyntax {
  readonly cursors: ASTCursors;
  /** The call that {@link callShape} read last, and its shape. */
  #shapeOf: Cursor = NO_CURSOR;
  #shape: CallShape = CALL_SHAPE.other;
  /** The select that {@link queryForm} read last, and whether the planner models it. */
  #modeledSelect: Cursor = NO_CURSOR;
  #modeled = false;

  /** The parts of the aggregate call that {@link readAggregate} read last. */
  aggregateName = '';
  /** Whether the call is over `*`, or is `count()`. */
  aggregateStar = false;
  aggregateDistinct = false;
  /** The `FILTER` condition, or the last argument of an `-If` combinator; `NO_CURSOR` without one. */
  aggregateFilter: Cursor = NO_CURSOR;
  /** The argument list, and the number of its elements that are arguments of the function. */
  aggregateArguments: Cursor = NO_CURSOR;
  aggregateCount = 0;
  aggregateParametric = false;
  /** The spelling that {@link readAggregate} reads each call into. */
  readonly #spelling: AggregateSpelling = { name: '', filtered: false, distinct: false, count: 0 };

  constructor(cursors: ASTCursors) {
    this.cursors = cursors;
  }

  /**
   * Drops the call shape and the select that the object remembers, so the
   * next read of either reads its records again (see
   * `StatementReader.watchIndirectReads`).
   */
  forget(): void {
    this.#shapeOf = NO_CURSOR;
    this.#shape = CALL_SHAPE.other;
    this.#modeledSelect = NO_CURSOR;
    this.#modeled = false;
  }

  /**
   * The form of the query at `query`. A chain of set operations that
   * combines a query the planner does not read is itself one it does not
   * read.
   */
  queryForm(query: Cursor): QueryForm {
    const tag = this.cursors.tag(query);
    if (tag === AST_TAG.set_operation) {
      return this.#queryModeled(query) ? 'set_operation' : 'other';
    }
    return tag === AST_TAG.select && this.#selectModeled(query) ? 'select' : 'other';
  }

  /** Whether the query at `query` and every query a set operation combines in it is one the planner reads. */
  #queryModeled(query: Cursor): boolean {
    const { cursors } = this;
    const tag = cursors.tag(query);
    if (tag === AST_TAG.select) {
      return this.#selectModeled(query);
    }
    if (tag !== AST_TAG.set_operation) {
      return false;
    }
    if (!this.#queryModeled(cursors.child(query, SET_OPERATION.first))) {
      return false;
    }
    const rest = cursors.child(query, SET_OPERATION.rest);
    for (let index = 0, length = cursors.length(rest); index < length; index++) {
      if (!this.#queryModeled(cursors.child(cursors.element(rest, index), SET_OPERAND.query))) {
        return false;
      }
    }
    return true;
  }

  /**
   * Whether the select at `select` holds only clauses the planner models. A
   * sort item with `COLLATE` or `WITH FILL`, a scalar `WITH` body or a CTE
   * query the planner cannot read, and a star qualified by a parameter also
   * make the select one the planner does not read.
   */
  #selectModeled(select: Cursor): boolean {
    if (select === this.#modeledSelect) {
      return this.#modeled;
    }
    const modeled = this.#readSelectModeled(select);
    this.#modeledSelect = select;
    this.#modeled = modeled;
    return modeled;
  }

  #readSelectModeled(select: Cursor): boolean {
    const { cursors } = this;
    for (const { field, part } of UNSHAPED_SELECT_CLAUSES) {
      let clause = cursors.optional(select, SELECT[field]);
      if (clause !== NO_CURSOR && part !== null) {
        clause = cursors.optional(clause, SELECT_DISTINCT[part]);
      }
      // A flag that is `false` holds no clause.
      if (clause !== NO_CURSOR && cursors.open(clause) !== AST_FALSE) {
        return false;
      }
    }
    const limit = cursors.optional(select, SELECT.limit);
    if (
      limit !== NO_CURSOR &&
      (cursors.tag(limit) !== AST_TAG.rows || cursors.flag(limit, ROWS.with_ties))
    ) {
      return false;
    }
    const groupBy = cursors.optional(select, SELECT.group_by);
    if (groupBy !== NO_CURSOR && cursors.tag(groupBy) === AST_TAG.all) {
      return false;
    }
    const sorts = cursors.optional(select, SELECT.order_by);
    for (let index = 0, length = cursors.length(sorts); index < length; index++) {
      if (!this.sortModeled(cursors.element(sorts, index))) {
        return false;
      }
    }
    const withClause = cursors.optional(select, SELECT.with);
    if (withClause !== NO_CURSOR) {
      const entries = cursors.child(withClause, WITH_CLAUSE.items);
      for (let index = 0, length = cursors.length(entries); index < length; index++) {
        const entry = cursors.element(entries, index);
        if (
          cursors.tag(entry) === AST_TAG.scalar
            ? this.expressionForm(cursors.child(entry, SCALAR.expression)) === 'other'
            : !this.#queryModeled(cursors.child(entry, CTE.query))
        ) {
          return false;
        }
      }
    }
    const items = cursors.child(select, SELECT.items);
    for (let index = 0, length = cursors.length(items); index < length; index++) {
      const item = cursors.element(items, index);
      if (cursors.tag(item) === AST_TAG.star) {
        const qualifier = cursors.optional(item, STAR.qualifier);
        if (qualifier !== NO_CURSOR && !this.isNamePath(cursors.child(qualifier, NAME.parts))) {
          return false;
        }
      }
    }
    return true;
  }

  /** Whether the sort item at `sort` has neither `COLLATE` nor `WITH FILL`. */
  sortModeled(sort: Cursor): boolean {
    const { cursors } = this;
    return (
      cursors.optional(sort, SORT.collate) === NO_CURSOR &&
      cursors.optional(sort, SORT.fill) === NO_CURSOR
    );
  }

  /** Whether every part of the name whose part list is at `parts` is a name, without a parameter. */
  isNamePath(parts: Cursor): boolean {
    const { cursors } = this;
    for (let index = 0, length = cursors.length(parts); index < length; index++) {
      if (cursors.string(cursors.element(parts, index)) === undefined) {
        return false;
      }
    }
    return true;
  }

  expressionForm(expression: Cursor): ExpressionForm {
    const { cursors } = this;
    const tag = cursors.tag(expression);
    switch (tag) {
      case AST_TAG.identifier:
        return this.isNamePath(cursors.child(expression, IDENTIFIER.parts))
          ? 'identifier'
          : 'other';
      case AST_TAG.number:
      case AST_TAG.string:
      case AST_TAG.null:
      case AST_TAG.bool:
        return 'literal';
      case AST_TAG.param:
      case AST_PARAMETER:
        return 'parameter';
      case AST_TAG.call: {
        const shape = this.callShape(expression);
        return shape === CALL_SHAPE.other
          ? 'other'
          : shape === CALL_SHAPE.aggregate
            ? 'aggregate'
            : shape === CALL_SHAPE.window
              ? 'window'
              : 'operation';
      }
      case AST_TAG.case:
      case AST_TAG.between:
      case AST_TAG.tuple:
        return 'operation';
      case AST_TAG.cast:
        return this.castType(expression) === undefined ? 'other' : 'operation';
      case AST_TAG.subquery:
        return this.#queryModeled(cursors.child(expression, SUBQUERY.query)) ? 'query' : 'other';
      default:
        return tag === -1 && cursors.unbound(expression) ? 'hole' : 'other';
    }
  }

  /** The kind of the expression at `expression` as a refusal reason names it. */
  expressionLabel(expression: Cursor): string {
    const { cursors } = this;
    switch (cursors.tag(expression)) {
      case AST_TAG.identifier:
        return this.expressionForm(expression) === 'identifier' ? 'identifier' : 'syntax';
      case AST_TAG.number:
      case AST_TAG.string:
      case AST_TAG.null:
      case AST_TAG.bool:
        return 'literal';
      case AST_TAG.param:
      case AST_PARAMETER:
        return this.parameterType(expression) === undefined ? 'syntax' : 'param';
      case AST_TAG.call:
        return CALL_LABELS[this.callShape(expression)]!;
      case AST_TAG.case:
        return 'case';
      case AST_TAG.between:
        return 'between';
      case AST_TAG.tuple:
        return 'row';
      case AST_TAG.cast:
        return this.castType(expression) === undefined ? 'syntax' : 'cast';
      case AST_TAG.subquery:
        return this.expressionForm(expression) === 'query' ? 'scalar_subquery' : 'syntax';
      case AST_TAG.interval:
        return 'interval_literal';
      default:
        return 'syntax';
    }
  }

  /** The name of the function call at `expression`, or `null` for any other expression. */
  callName(expression: Cursor): string | null {
    if (this.cursors.tag(expression) !== AST_TAG.call) {
      return null;
    }
    const shape = this.callShape(expression);
    return shape === CALL_SHAPE.function || shape === CALL_SHAPE.exists
      ? this.cursors.text(expression, CALL.name)!
      : null;
  }

  /** The logical type that the cast at `cast` casts to, or `undefined` for a type without one. */
  castType(cast: Cursor): QueryLogicalType | undefined {
    const type = this.cursors.text(cast, CAST.type);
    return type === undefined ? undefined : castLogicalType(type);
  }

  /** The shape of the call at `call`. */
  callShape(call: Cursor): CallShape {
    if (call !== this.#shapeOf) {
      this.#shape = this.#readCallShape(call);
      this.#shapeOf = call;
    }
    return this.#shape;
  }

  #readCallShape(call: Cursor): CallShape {
    const { cursors } = this;
    const name = cursors.text(call, CALL.name);
    // The name of a call in a template body can be a hole that no composition binds.
    if (name === undefined) {
      return CALL_SHAPE.other;
    }
    const args = cursors.child(call, CALL.args);
    const count = cursors.length(args);
    const nulls = cursors.optional(call, CALL.nulls) !== NO_CURSOR;
    const parametric = cursors.optional(call, CALL.parameters) !== NO_CURSOR;
    const distinct = cursors.flag(call, CALL.distinct);
    const filtered = cursors.optional(call, CALL.filter) !== NO_CURSOR;
    const windowed = cursors.optional(call, CALL.over) !== NO_CURSOR;
    const coalesce = coalesceCall(name, parametric || nulls || distinct || filtered, windowed);
    if (coalesce !== undefined) {
      return coalesce === 'coalesce' ? CALL_SHAPE.coalesce : CALL_SHAPE.other;
    }
    if (!nulls && !parametric) {
      if (binaryOperatorFunction(name, count) !== undefined) {
        return CALL_SHAPE.binary;
      }
      switch (operatorCall(name, count)) {
        case 'not':
          return CALL_SHAPE.not;
        case 'negate':
          return CALL_SHAPE.negate;
        case 'in': {
          const right = cursors.element(args, 1);
          const tag = cursors.tag(right);
          if (tag === AST_TAG.tuple) {
            return CALL_SHAPE.in_list;
          }
          return tag === AST_TAG.subquery && this.expressionForm(right) === 'query'
            ? CALL_SHAPE.in_query
            : CALL_SHAPE.other;
        }
        case 'like':
          return CALL_SHAPE.like;
        case 'is_null':
          return CALL_SHAPE.is_null;
        case 'subscript':
          return CALL_SHAPE.subscript;
        case 'exists': {
          const argument = cursors.element(args, 0);
          if (cursors.tag(argument) === AST_TAG.subquery) {
            return this.expressionForm(argument) === 'query' ? CALL_SHAPE.exists : CALL_SHAPE.other;
          }
          break;
        }
        default:
          break;
      }
    }
    if (nulls) {
      return CALL_SHAPE.other;
    }
    if (isAggregateCall(name, distinct, filtered)) {
      this.readAggregate(call);
      // A star argument holds no quantifier.
      if (this.aggregateStar && this.aggregateDistinct && this.aggregateCount === 1) {
        return CALL_SHAPE.other;
      }
      return windowed ? CALL_SHAPE.window : CALL_SHAPE.aggregate;
    }
    if (parametric) {
      return CALL_SHAPE.other;
    }
    if (windowed) {
      return CALL_SHAPE.window;
    }
    switch (conditionalCall(name, count)) {
      case 'if':
        return CALL_SHAPE.if;
      case 'multi_if':
        return CALL_SHAPE.multi_if;
      case 'if_null':
        return CALL_SHAPE.if_null;
      default:
        return CALL_SHAPE.function;
    }
  }

  /** Whether the `call` record at `call` calls an aggregate function or has `DISTINCT` or `FILTER`. */
  isAggregateCall(call: Cursor): boolean {
    const { cursors } = this;
    return isAggregateCall(
      cursors.text(call, CALL.name)!,
      cursors.flag(call, CALL.distinct),
      cursors.optional(call, CALL.filter) !== NO_CURSOR,
    );
  }

  /**
   * Reads the parts of the aggregate call at `call` into the `aggregate*`
   * fields. The `If` and `Distinct` combinators of its name read as a
   * `FILTER` condition and `DISTINCT` (`aggregateSpelling`), and `count()`
   * and `count(*)` are one reading (`aggregatesStar`).
   */
  readAggregate(call: Cursor): void {
    const { cursors } = this;
    const args = cursors.child(call, CALL.args);
    const total = cursors.length(args);
    const { name, filtered, distinct, count } = aggregateSpelling(
      cursors.text(call, CALL.name)!,
      total,
      this.#spelling,
    );
    this.aggregateName = name;
    this.aggregateDistinct = cursors.flag(call, CALL.distinct) || distinct;
    this.aggregateFilter = filtered
      ? cursors.element(args, total - 1)
      : cursors.optional(call, CALL.filter);
    this.aggregateArguments = args;
    this.aggregateCount = count;
    this.aggregateStar = aggregatesStar(
      name,
      count,
      count === 1 && cursors.tag(cursors.element(args, 0)) === AST_TAG.star,
    );
    this.aggregateParametric = cursors.optional(call, CALL.parameters) !== NO_CURSOR;
  }

  /** The name of the identifier at `expression`: one part as a string, several as their list. */
  identifier(expression: Cursor): string | readonly string[] {
    const { cursors } = this;
    const parts = cursors.child(expression, IDENTIFIER.parts);
    const length = cursors.length(parts);
    if (length === 1) {
      return cursors.string(cursors.element(parts, 0))!;
    }
    const path = new Array<string>(length);
    for (let index = 0; index < length; index++) {
      path[index] = cursors.string(cursors.element(parts, index))!;
    }
    return path;
  }

  literalKind(expression: Cursor): 'null' | 'string' | 'bool' | 'number' {
    switch (this.cursors.tag(expression)) {
      case AST_TAG.number:
        return 'number';
      case AST_TAG.string:
        return 'string';
      case AST_TAG.bool:
        return 'bool';
      default:
        return 'null';
    }
  }

  literalText(expression: Cursor): string {
    const { cursors } = this;
    return cursors.tag(expression) === AST_TAG.string
      ? stringTextValue(cursors.text(expression, STRING.text)!)
      : cursors.text(expression, NUMBER.text)!;
  }

  /**
   * The position of the parameter at `expression` in the statement's
   * parameter list; -1 for a name that no composition binds.
   */
  parameterPosition(expression: Cursor): number {
    const { cursors } = this;
    if (cursors.tag(expression) === AST_PARAMETER) {
      return cursors.integer(expression, AST_PARAMETER_FIELDS.position)!;
    }
    return cursors.boundPosition(expression, cursors.text(expression, PARAM.name)!);
  }

  /** The name that a `{name:Type}` record at `expression` is written with; `undefined` for a parameter record. */
  parameterName(expression: Cursor): string | undefined {
    const { cursors } = this;
    return cursors.tag(expression) === AST_PARAMETER
      ? undefined
      : cursors.text(expression, PARAM.name);
  }

  parameterType(expression: Cursor): QueryLogicalType | null | undefined {
    const { cursors } = this;
    if (cursors.tag(expression) !== AST_PARAMETER) {
      return logicalType(cursors.text(expression, PARAM.type)!);
    }
    const type = cursors.text(expression, AST_PARAMETER_FIELDS.type);
    if (type !== undefined) {
      return logicalType(type);
    }
    return cursors.flag(expression, AST_PARAMETER_FIELDS.float) ? 'float64' : null;
  }

  /**
   * The literals that the driver writes into the statement text for the
   * values of the parameter at `expression` (`ClickHouseParameterLiterals`);
   * `null` for a parameter record without a type.
   */
  parameterLiterals(expression: Cursor): ParameterLiterals | null {
    const { cursors } = this;
    const type =
      cursors.tag(expression) === AST_PARAMETER
        ? cursors.text(expression, AST_PARAMETER_FIELDS.type)
        : cursors.text(expression, PARAM.type);
    return type === undefined ? null : new ClickHouseParameterLiterals(type);
  }

  /**
   * Whether the parameter at `expression` is one the statement declares
   * with a type: a `{name:Type}` record, or a parameter record with a type.
   * A parameter record without a type holds a literal value of a template's
   * slot.
   */
  parameterDeclared(expression: Cursor): boolean {
    const { cursors } = this;
    return (
      cursors.tag(expression) !== AST_PARAMETER ||
      cursors.text(expression, AST_PARAMETER_FIELDS.type) !== undefined
    );
  }

  /**
   * The interval that the record at `expression` reads as: its unit, and its
   * count in {@link intervalCount}. `undefined` for any other record, for an
   * interval without a unit the planner reads, and for a count that is no
   * integer text: digits, or digits after a minus sign.
   */
  intervalUnit(expression: Cursor): QueryIntervalUnit | undefined {
    const { cursors } = this;
    if (cursors.tag(expression) !== AST_TAG.interval) {
      return undefined;
    }
    const unit = cursors.text(expression, INTERVAL.unit);
    const logical = unit === undefined ? undefined : CLICKHOUSE_INTERVAL_UNITS[unit.toUpperCase()];
    if (logical === undefined || cursors.optional(expression, INTERVAL.to_unit) !== NO_CURSOR) {
      return undefined;
    }
    const value = cursors.child(expression, INTERVAL.value);
    const text = cursors.tag(value) === AST_TAG.number ? cursors.text(value, NUMBER.text)! : '';
    if (!/^-?\d+$/.test(text)) {
      return undefined;
    }
    this.intervalCount = Number(text);
    return logical;
  }

  /** The count of the interval that {@link intervalUnit} read last. */
  intervalCount = 0;

  /**
   * Whether an aggregate call is in the expression at `expression`, outside
   * nested queries and window calls. `name` is called for each identifier
   * in the same range, and a true result counts as an aggregate call. An
   * expression nested deeper than the planning limit counts as one.
   */
  holdsAggregate(
    expression: Cursor,
    name: ((identifier: Cursor) => boolean) | null,
    depth = 0,
  ): boolean {
    if (depth > MAX_NESTING_DEPTH) {
      return true;
    }
    const { cursors } = this;
    const form = this.expressionForm(expression);
    if (form === 'aggregate') {
      return true;
    }
    if (form === 'identifier') {
      return name !== null && name(expression);
    }
    if (form !== 'operation') {
      return false;
    }
    switch (cursors.tag(expression)) {
      case AST_TAG.call:
        return this.#someHoldsAggregate(cursors.child(expression, CALL.args), name, depth);
      case AST_TAG.tuple:
        return this.#someHoldsAggregate(cursors.child(expression, TUPLE.items), name, depth);
      case AST_TAG.cast:
        return this.holdsAggregate(cursors.child(expression, CAST.expression), name, depth + 1);
      case AST_TAG.between:
        return (
          this.holdsAggregate(cursors.child(expression, BETWEEN.expression), name, depth + 1) ||
          this.holdsAggregate(cursors.child(expression, BETWEEN.lower), name, depth + 1) ||
          this.holdsAggregate(cursors.child(expression, BETWEEN.upper), name, depth + 1)
        );
      default: {
        const operand = cursors.optional(expression, CASE.operand);
        if (operand !== NO_CURSOR && this.holdsAggregate(operand, name, depth + 1)) {
          return true;
        }
        const branches = cursors.child(expression, CASE.branches);
        for (let index = 0, length = cursors.length(branches); index < length; index++) {
          const branch = cursors.element(branches, index);
          if (
            this.holdsAggregate(cursors.child(branch, CASE_BRANCH.when), name, depth + 1) ||
            this.holdsAggregate(cursors.child(branch, CASE_BRANCH.then), name, depth + 1)
          ) {
            return true;
          }
        }
        const otherwise = cursors.optional(expression, CASE.else);
        return otherwise !== NO_CURSOR && this.holdsAggregate(otherwise, name, depth + 1);
      }
    }
  }

  #someHoldsAggregate(
    list: Cursor,
    name: ((identifier: Cursor) => boolean) | null,
    depth: number,
  ): boolean {
    const { cursors } = this;
    for (let index = 0, length = cursors.length(list); index < length; index++) {
      if (this.holdsAggregate(cursors.element(list, index), name, depth + 1)) {
        return true;
      }
    }
    return false;
  }

  /** The expression that the select item at `item` selects. */
  itemExpression(item: Cursor): Cursor {
    return this.cursors.tag(item) === AST_TAG.aliased
      ? this.cursors.child(item, ALIASED.expression)
      : item;
  }
}
