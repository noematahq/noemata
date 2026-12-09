import type { StatementAST } from '@noemata/sql/ast/statement_ast.ts';
import { ASTCursors } from '@noemata/sql/engine/ast_cursors.ts';
import { NO_CURSOR, type Cursor } from '@noemata/sql/engine/cursor.ts';
import type {
  ExpressionForm,
  ItemForm,
  JoinKind,
  ParameterLiterals,
  PlanOperand,
  QueryForm,
  RelationForm,
  StatementReader,
  WindowForm,
} from '@noemata/sql/engine/statement_reader.ts';
import type { LevelScoping } from '@noemata/sql/level_frames.ts';
import type {
  InMemoryRefusal,
  InMemoryRuleSettings,
  InMemoryWindowOp,
} from '@noemata/sql/plan/in_memory_type_rules.ts';
import type { PlanAggregate, PlanLowered } from '@noemata/sql/plan/untyped_plan.ts';
import type { QueryLogicalType } from '@noemata/sql/query_node.ts';
import {
  ALIASED,
  AST_TAG,
  BOOL,
  CALL,
  DERIVED,
  ITEMS,
  JOIN,
  NAME,
  ROWS,
  SCALAR,
  SELECT,
  SET_OPERAND,
  SET_OPERATION,
  SORT,
  STAR,
  TABLE,
  TABLE_FUNCTION,
  WINDOW_SPEC,
  WITH_CLAUSE,
} from '../../../artifacts/ast_tags.ts';
import { AST_FLAG_AGGREGATE } from '../ast_flags.ts';
import {
  CLICKHOUSE_EXPRESSION_LOWERINGS,
  CLICKHOUSE_SCOPING,
  type ClickHouseEngineSettings,
} from './clickhouse_engine_settings.ts';
import { lowerClickHouseAggregate, lowerClickHouseExpression } from './clickhouse_lowering.ts';
import { CALL_SHAPE, ClickHouseSyntax } from './clickhouse_syntax.ts';

const ROW_NUMBER: InMemoryWindowOp = { row_number: {} };
const COUNT: InMemoryWindowOp = { count: {} };
const SUM: InMemoryWindowOp = { sum: {} };

/**
 * A ClickHouse statement AST as the in-memory planner reads it, under the
 * query settings of one statement. The object serves one planning: it keeps
 * what {@link ASTCursors} keeps for one read of the statement.
 */
export class ClickHouseStatementReader implements StatementReader {
  readonly dialect = 'clickhouse';
  readonly ruleSettings: InMemoryRuleSettings;
  readonly scoping: LevelScoping = CLICKHOUSE_SCOPING;
  readonly scalarWith: 'disabled' | 'local' | 'nested';
  readonly aggregateArgumentEvaluation = 'before_filter';
  /** ClickHouse compares Float64 keys by bit pattern, so `-0` and `0` form separate groups. */
  readonly signedZeros = 'distinct';
  /**
   * ClickHouse reads the `WITH` entries of the first select of a set
   * operation chain in every query of the chain
   * (`enable_global_with_statement`).
   */
  readonly setOperationWith = 'every_query';
  readonly lowering: object;
  readonly #statement: StatementAST;
  readonly #cursors: ASTCursors;
  readonly #syntax: ClickHouseSyntax;
  readonly #settings: ClickHouseEngineSettings;
  /** Whether a record of the statement's fragments is an aggregate call, by the root fragment's flags. */
  readonly #aggregates: boolean;

  /** @throws ASTRegionDisposedError when a region of `statement` is disposed. */
  constructor(statement: StatementAST, settings: ClickHouseEngineSettings) {
    const cursors = new ASTCursors(statement.regions);
    this.#statement = statement;
    this.#cursors = cursors;
    this.#syntax = new ClickHouseSyntax(cursors);
    this.#settings = settings;
    this.#aggregates = (statement.root.flags & AST_FLAG_AGGREGATE) !== 0;
    this.ruleSettings = settings.rules;
    this.scalarWith = settings.scalar_with;
    this.lowering = CLICKHOUSE_EXPRESSION_LOWERINGS[settings.nulls_in_list ?? 'refused'];
  }

  /**
   * The cursor of the statement's root query.
   *
   * @throws ASTStaleFragmentError when the region freed the root's chunk.
   * @throws UnknownASTRegionError when the statement does not list the root's region.
   * @throws CursorRangeError when the statement has more regions than a
   * cursor addresses, which the planner reports as a refusal.
   */
  get root(): Cursor {
    return this.#cursors.root(this.#statement.root);
  }

  length(list: Cursor): number {
    return this.#cursors.length(list);
  }

  element(list: Cursor, index: number): Cursor {
    return this.#cursors.element(list, index);
  }

  queryForm(query: Cursor): QueryForm {
    return this.#syntax.queryForm(query);
  }

  armCount(query: Cursor): number {
    const cursors = this.#cursors;
    return 1 + cursors.length(cursors.child(query, SET_OPERATION.rest));
  }

  arm(query: Cursor, index: number): Cursor {
    const cursors = this.#cursors;
    return index === 0
      ? cursors.child(query, SET_OPERATION.first)
      : cursors.child(this.#operand(query, index), SET_OPERAND.query);
  }

  armIsUnionAll(query: Cursor, index: number): boolean {
    const cursors = this.#cursors;
    const operand = this.#operand(query, index);
    return (
      cursors.text(operand, SET_OPERAND.operator) === 'union' &&
      cursors.text(operand, SET_OPERAND.quantifier) === 'all'
    );
  }

  /** The operand that combines the arm at `index`, from 1, with the arms before it. */
  #operand(query: Cursor, index: number): Cursor {
    const cursors = this.#cursors;
    return cursors.element(cursors.child(query, SET_OPERATION.rest), index - 1);
  }

  withEntries(select: Cursor): Cursor {
    const cursors = this.#cursors;
    const clause = cursors.optional(select, SELECT.with);
    return clause === NO_CURSOR ? NO_CURSOR : cursors.child(clause, WITH_CLAUSE.items);
  }

  withRecursive(select: Cursor): boolean {
    const cursors = this.#cursors;
    const clause = cursors.optional(select, SELECT.with);
    return clause !== NO_CURSOR && cursors.flag(clause, WITH_CLAUSE.recursive);
  }

  withScalarName(entry: Cursor): string | undefined {
    const cursors = this.#cursors;
    return cursors.tag(entry) === AST_TAG.scalar ? cursors.text(entry, SCALAR.alias) : undefined;
  }

  withScalarBody(entry: Cursor): Cursor {
    return this.#cursors.child(entry, SCALAR.expression);
  }

  distinct(select: Cursor): boolean {
    return this.#cursors.optional(select, SELECT.distinct) !== NO_CURSOR;
  }

  namedWindows(select: Cursor): boolean {
    return this.#cursors.optional(select, SELECT.windows) !== NO_CURSOR;
  }

  items(select: Cursor): Cursor {
    return this.#cursors.child(select, SELECT.items);
  }

  from(select: Cursor): Cursor {
    return this.#cursors.optional(select, SELECT.from);
  }

  where(select: Cursor): Cursor {
    return this.#cursors.optional(select, SELECT.where);
  }

  groupBy(select: Cursor): Cursor {
    const cursors = this.#cursors;
    const groupBy = cursors.optional(select, SELECT.group_by);
    // An `items` record and a `grouping_sets` record hold their list in the same field.
    return groupBy === NO_CURSOR ? NO_CURSOR : cursors.child(groupBy, ITEMS.value);
  }

  groupingSets(select: Cursor): boolean {
    const cursors = this.#cursors;
    return (
      cursors.flag(select, SELECT.with_rollup) ||
      cursors.tag(cursors.optional(select, SELECT.group_by)) === AST_TAG.grouping_sets
    );
  }

  having(select: Cursor): Cursor {
    return this.#cursors.optional(select, SELECT.having);
  }

  orderBy(select: Cursor): Cursor {
    return this.#cursors.optional(select, SELECT.order_by);
  }

  /** A `LIMIT` whose count is a hole that reads no value is no limit. */
  limit(select: Cursor): Cursor {
    const cursors = this.#cursors;
    const limit = cursors.optional(select, SELECT.limit);
    return limit === NO_CURSOR ? NO_CURSOR : cursors.optional(limit, ROWS.count);
  }

  offset(select: Cursor): Cursor {
    return this.#cursors.optional(select, SELECT.offset);
  }

  itemForm(item: Cursor): ItemForm {
    const cursors = this.#cursors;
    if (
      cursors.tag(item) !== AST_TAG.star ||
      cursors.optional(item, STAR.like) !== NO_CURSOR ||
      cursors.optional(item, STAR.transformers) !== NO_CURSOR
    ) {
      return 'expression';
    }
    return cursors.optional(item, STAR.qualifier) === NO_CURSOR ? 'star' : 'qualified_star';
  }

  itemAlias(item: Cursor): string | undefined {
    const cursors = this.#cursors;
    return cursors.tag(item) === AST_TAG.aliased ? cursors.text(item, ALIASED.alias) : undefined;
  }

  itemExpression(item: Cursor): Cursor {
    return this.#syntax.itemExpression(item);
  }

  sortExpression(sort: Cursor): Cursor {
    return this.#cursors.child(sort, SORT.expression);
  }

  sortDescending(sort: Cursor): boolean {
    return this.#cursors.text(sort, SORT.direction) === 'desc';
  }

  sortNulls(sort: Cursor): boolean {
    return this.#cursors.optional(sort, SORT.nulls) !== NO_CURSOR;
  }

  /**
   * A relation with `FINAL` or `SAMPLE`, a table whose name holds a
   * parameter, a query the planner does not read, an `ARRAY JOIN` and
   * relation text the parser cannot read are relations the planner has no
   * model for.
   */
  relationForm(relation: Cursor): RelationForm {
    const cursors = this.#cursors;
    switch (cursors.tag(relation)) {
      case AST_TAG.table:
        return this.#plain(relation, TABLE.final, TABLE.sample) &&
          this.#syntax.isNamePath(cursors.child(cursors.child(relation, TABLE.name), NAME.parts))
          ? 'table'
          : 'other';
      case AST_TAG.table_function:
        return this.#plain(relation, TABLE_FUNCTION.final, TABLE_FUNCTION.sample)
          ? 'table_function'
          : 'other';
      case AST_TAG.derived:
        return this.#plain(relation, DERIVED.final, DERIVED.sample) &&
          this.#syntax.queryForm(cursors.child(relation, DERIVED.query)) !== 'other'
          ? 'query'
          : 'other';
      case AST_TAG.join:
        return 'join';
      default:
        return 'other';
    }
  }

  /** Whether the relation has neither `FINAL`, in the field `final`, nor `SAMPLE`, in the field `sample`. */
  #plain(relation: Cursor, final: number, sample: number): boolean {
    const cursors = this.#cursors;
    return !cursors.flag(relation, final) && cursors.optional(relation, sample) === NO_CURSOR;
  }

  /**
   * The alias of a table, a table function or a query in `FROM` position.
   * A relation with `FINAL` or `SAMPLE` and a table whose name holds a
   * parameter are read as a whole, alias included, so they have none.
   */
  relationAlias(relation: Cursor): string | undefined {
    const cursors = this.#cursors;
    switch (cursors.tag(relation)) {
      case AST_TAG.table:
        return this.relationForm(relation) === 'table'
          ? cursors.text(relation, TABLE.alias)
          : undefined;
      case AST_TAG.table_function:
        return this.#plain(relation, TABLE_FUNCTION.final, TABLE_FUNCTION.sample)
          ? cursors.text(relation, TABLE_FUNCTION.alias)
          : undefined;
      case AST_TAG.derived:
        return this.#plain(relation, DERIVED.final, DERIVED.sample)
          ? cursors.text(relation, DERIVED.alias)
          : undefined;
      default:
        return undefined;
    }
  }

  relationColumns(relation: Cursor): boolean {
    const cursors = this.#cursors;
    // The three aliased relation shapes hold `columns` in different fields.
    const field =
      cursors.tag(relation) === AST_TAG.table
        ? TABLE.columns
        : cursors.tag(relation) === AST_TAG.derived
          ? DERIVED.columns
          : TABLE_FUNCTION.columns;
    return cursors.optional(relation, field) !== NO_CURSOR;
  }

  tableName(relation: Cursor): string | undefined {
    const cursors = this.#cursors;
    const parts = cursors.child(cursors.child(relation, TABLE.name), NAME.parts);
    return cursors.length(parts) === 1 ? cursors.string(cursors.element(parts, 0)) : undefined;
  }

  relationQuery(relation: Cursor): Cursor {
    return this.#cursors.child(relation, DERIVED.query);
  }

  /**
   * The executor reproduces an `ALL` join: one with the `ALL` strictness, or
   * one without a strictness when `join_default_strictness` is `ALL`. A
   * cross join and a comma join have no strictness. A join with `GLOBAL` or
   * `LOCAL`, a `NATURAL` join and a `PASTE` join are not reproduced.
   */
  joinKind(relation: Cursor): JoinKind | undefined {
    const cursors = this.#cursors;
    const kind = cursors.text(relation, JOIN.kind);
    if (
      kind === undefined ||
      kind === 'paste' ||
      cursors.optional(relation, JOIN.locality) !== NO_CURSOR ||
      cursors.flag(relation, JOIN.natural)
    ) {
      return undefined;
    }
    const cross = kind === 'cross' || kind === 'comma';
    const strictness = cursors.text(relation, JOIN.strictness);
    if (strictness !== undefined ? strictness !== 'all' : !cross && !this.#settings.join_all) {
      return undefined;
    }
    if (cross) {
      return 'cross';
    }
    return cursors.optional(relation, JOIN.on) === NO_CURSOR &&
      cursors.optional(relation, JOIN.using) === NO_CURSOR
      ? undefined
      : (kind as JoinKind);
  }

  joinLeft(relation: Cursor): Cursor {
    return this.#cursors.child(relation, JOIN.left);
  }

  joinRight(relation: Cursor): Cursor {
    return this.#cursors.child(relation, JOIN.right);
  }

  joinOn(relation: Cursor): Cursor {
    return this.#cursors.optional(relation, JOIN.on);
  }

  expressionForm(expression: Cursor): ExpressionForm {
    return this.#syntax.expressionForm(expression);
  }

  expressionLabel(expression: Cursor): string {
    return this.#syntax.expressionLabel(expression);
  }

  callName(expression: Cursor): string | null {
    return this.#syntax.callName(expression);
  }

  identifier(expression: Cursor): string | readonly string[] {
    return this.#syntax.identifier(expression);
  }

  literalKind(expression: Cursor): 'null' | 'string' | 'bool' | 'number' {
    return this.#syntax.literalKind(expression);
  }

  literalText(expression: Cursor): string {
    return this.#syntax.literalText(expression);
  }

  literalBool(expression: Cursor): boolean {
    return this.#cursors.flag(expression, BOOL.value);
  }

  parameterPosition(expression: Cursor): number {
    return this.#syntax.parameterPosition(expression);
  }

  parameterType(expression: Cursor): QueryLogicalType | null | undefined {
    return this.#syntax.parameterType(expression);
  }

  parameterName(expression: Cursor): string | undefined {
    return this.#syntax.parameterName(expression);
  }

  parameterLiterals(expression: Cursor): ParameterLiterals | null {
    return this.#syntax.parameterLiterals(expression);
  }

  parameterDeclared(expression: Cursor): boolean {
    return this.#syntax.parameterDeclared(expression);
  }

  holdsAggregate(expression: Cursor, name: ((identifier: Cursor) => boolean) | null): boolean {
    // The flags answer for the calls. With `name`, the walk also reports a
    // scalar `WITH` binding that reads itself, which the planner refuses as
    // an aggregate.
    return (this.#aggregates || name !== null) && this.#syntax.holdsAggregate(expression, name);
  }

  aggregate(expression: Cursor, plan: PlanOperand): PlanAggregate | InMemoryRefusal | undefined {
    return lowerClickHouseAggregate(this.#syntax, this.#settings, expression, plan);
  }

  aggregateOutput(expression: Cursor): string | undefined {
    const syntax = this.#syntax;
    if (syntax.expressionForm(expression) !== 'aggregate') {
      return undefined;
    }
    syntax.readAggregate(expression);
    return syntax.aggregateStar ? `${syntax.aggregateName}()` : undefined;
  }

  windowForm(expression: Cursor): WindowForm {
    const cursors = this.#cursors;
    const over = cursors.child(expression, CALL.over);
    if (cursors.string(over) !== undefined) {
      return 'named';
    }
    if (cursors.optional(over, WINDOW_SPEC.parent) !== NO_CURSOR) {
      return 'existing';
    }
    return cursors.optional(over, WINDOW_SPEC.frame) === NO_CURSOR ? 'specification' : 'framed';
  }

  /**
   * The executor has `row_number()`, `count(*)`, `count(<expr>)` and
   * `sum(<expr>)`. A window call with `DISTINCT`, a `FILTER` condition or
   * parameters has no operation, and neither has one whose window sorts with
   * `COLLATE` or `WITH FILL`.
   */
  windowOperation(expression: Cursor): InMemoryWindowOp | undefined {
    const cursors = this.#cursors;
    const syntax = this.#syntax;
    const sorts = this.windowOrder(expression);
    for (let index = 0, length = cursors.length(sorts); index < length; index++) {
      if (!syntax.sortModeled(cursors.element(sorts, index))) {
        return undefined;
      }
    }
    const count = cursors.length(cursors.child(expression, CALL.args));
    if (!syntax.isAggregateCall(expression)) {
      return cursors.text(expression, CALL.name) === 'row_number' && count === 0
        ? ROW_NUMBER
        : undefined;
    }
    syntax.readAggregate(expression);
    if (
      syntax.aggregateDistinct ||
      syntax.aggregateFilter !== NO_CURSOR ||
      syntax.aggregateParametric
    ) {
      return undefined;
    }
    const star = syntax.aggregateStar;
    switch (syntax.aggregateName) {
      case 'row_number':
        return count === 0 && !star ? ROW_NUMBER : undefined;
      case 'count':
        return star || count === 1 ? COUNT : undefined;
      case 'sum':
        return count === 1 && !star ? SUM : undefined;
      default:
        return undefined;
    }
  }

  windowOperand(expression: Cursor): Cursor {
    const cursors = this.#cursors;
    const syntax = this.#syntax;
    if (!syntax.isAggregateCall(expression)) {
      return NO_CURSOR;
    }
    syntax.readAggregate(expression);
    const args = cursors.child(expression, CALL.args);
    return syntax.aggregateStar || cursors.length(args) !== 1
      ? NO_CURSOR
      : cursors.element(args, 0);
  }

  windowPartition(expression: Cursor): Cursor {
    const cursors = this.#cursors;
    return cursors.optional(cursors.child(expression, CALL.over), WINDOW_SPEC.partition_by);
  }

  windowOrder(expression: Cursor): Cursor {
    const cursors = this.#cursors;
    return cursors.optional(cursors.child(expression, CALL.over), WINDOW_SPEC.order_by);
  }

  lower(expression: Cursor, plan: PlanOperand): PlanLowered | InMemoryRefusal | undefined {
    return lowerClickHouseExpression(this.#syntax, this.#settings, expression, plan);
  }

  /** `arrayJoin(array)` returns one row for each element of `array`. */
  arrayJoinArray(expression: Cursor): Cursor {
    const cursors = this.#cursors;
    if (
      cursors.tag(expression) !== AST_TAG.call ||
      this.#syntax.callShape(expression) !== CALL_SHAPE.function ||
      cursors.text(expression, CALL.name) !== 'arrayJoin'
    ) {
      return NO_CURSOR;
    }
    const args = cursors.child(expression, CALL.args);
    return cursors.length(args) === 1 ? cursors.element(args, 0) : NO_CURSOR;
  }

  direct(expression: Cursor): Cursor {
    return this.#cursors.direct(expression);
  }

  watchIndirectReads(into: Cursor[] | null): void {
    this.#cursors.watch(into);
    if (into !== null) {
      this.#syntax.forget();
    }
  }

  keptRegion(expression: Cursor): number {
    const region = this.#cursors.region(expression);
    return region.kept ? region.id : -1;
  }

  chunk(expression: Cursor): number {
    return this.#cursors.chunk(expression);
  }

  chunkGeneration(expression: Cursor): number {
    return this.#cursors.enteredGeneration(expression);
  }

  chunkGenerationNow(expression: Cursor): number {
    const cursors = this.#cursors;
    return cursors.region(expression).generation(cursors.chunk(expression));
  }

  indirect(expression: Cursor): boolean {
    return this.#cursors.indirect(expression);
  }

  detached(expression: Cursor): Cursor {
    return this.#cursors.detached(expression);
  }

  local(head: Cursor, expression: Cursor): number {
    return this.#cursors.local(head, expression);
  }

  at(head: Cursor, local: number): Cursor {
    return this.#cursors.at(head, local);
  }

  isValue(expression: Cursor): boolean {
    const cursors = this.#cursors;
    return cursors.readsRecord(expression) && cursors.tag(expression) !== AST_TAG.interval;
  }
}
