import type { LevelScoping } from '../level_frames.ts';
import type { QueryLogicalType } from '../query_node.ts';
import type { SQLDialect } from '../sql_dialect.ts';
import type {
  InMemoryRefusal,
  InMemoryRuleSettings,
  InMemoryWindowOp,
} from '../plan/in_memory_type_rules.ts';
import type { PlanAggregate, PlanExpr, PlanLowered } from '../plan/untyped_plan.ts';
import type { Cursor } from './cursor.ts';

/** A query: a select, a chain of set operations, or a form the planner has no model for. */
export type QueryForm = 'select' | 'set_operation' | 'other';

/** A `FROM` relation. */
export type RelationForm = 'table' | 'query' | 'join' | 'table_function' | 'other';

/** A select list item: `*`, `t.*`, a plain or aliased expression, or a form the planner cannot read. */
export type ItemForm = 'star' | 'qualified_star' | 'expression' | 'other';

/**
 * What an expression record reads as:
 *
 * - `identifier`: a name; see {@link StatementReader.identifier}.
 * - `literal`: a number, string, boolean or `NULL` written in the statement.
 * - `parameter`: a position of the statement's parameter list.
 * - `aggregate`: an aggregate call without a window.
 * - `window`: a call with a window.
 * - `query`: a query in expression position.
 * - `operation`: any other expression the dialect may lower to operations.
 * - `hole`: a hole that no composition around the record binds.
 * - `other`: a form the planner has no reading for.
 */
export type ExpressionForm =
  | 'identifier'
  | 'literal'
  | 'parameter'
  | 'aggregate'
  | 'window'
  | 'query'
  | 'operation'
  | 'hole'
  | 'other';

/** The literal that a parameter value is written as in the statement text: number text, a string or a boolean. */
export type ParameterLiteral = { number: string } | { string: string } | { bool: boolean };

/**
 * The literals that a dialect's driver writes into the statement text in
 * place of the values of one parameter record. It reads the value only, so
 * a planning that keeps it reads another value of the record the same way.
 */
export interface ParameterLiterals {
  /**
   * The literal that the statement runs with for `value`, which then has
   * the type of that literal and not the declared type; `undefined` when
   * the database receives the value as a parameter of its declared type,
   * and for a value the type does not admit.
   */
  literal(value: unknown): ParameterLiteral | undefined;
}

/** How the window of a window call is written. */
export type WindowForm = 'specification' | 'named' | 'existing' | 'framed';

export type JoinKind = 'inner' | 'left' | 'right' | 'full' | 'cross';

/** Plans an operand of a lowered expression, or returns `undefined` when it does not plan. */
export type PlanOperand = (operand: Cursor) => PlanLowered | undefined;

/**
 * A statement AST as the in-memory planner reads it. The dialect implements
 * the interface over its fragments; the planner core holds no knowledge of
 * the dialect's record shapes or function names. Every record is addressed
 * by a {@link Cursor}. An accessor reads a record through holes and
 * references to other fragments, so the core sees neither, except through
 * {@link indirect}. An accessor that returns a cursor of an optional part
 * returns `NO_CURSOR` when the part is absent. Reads allocate nothing
 * except where a method returns an array.
 */
export interface StatementReader {
  /** The dialect whose type rules type the plan. */
  readonly dialect: SQLDialect;
  /** The query settings the type rules read. */
  readonly ruleSettings: InMemoryRuleSettings;
  /** The rules by which a select's aliases and `WITH` scalars answer names. */
  readonly scoping: LevelScoping;
  /** Scalar `WITH` binding visibility: not read, read in the declaring select, or read in nested selects too. */
  readonly scalarWith: 'disabled' | 'local' | 'nested';
  /** Required argument evaluation relative to an aggregate's `FILTER` predicate. */
  readonly aggregateArgumentEvaluation: 'before_filter' | 'after_filter';
  /** Whether `GROUP BY` and `count(DISTINCT …)` distinguish `-0` from `0`. */
  readonly signedZeros: 'equal' | 'distinct';
  /**
   * Which selects read the `WITH` entries of the first select of a chain of
   * set operations: that select alone, or every query the chain combines.
   * The planner plans each query of a chain on its own, so it refuses a
   * chain whose first select has entries that every query reads.
   */
  readonly setOperationWith: 'first_select' | 'every_query';
  /**
   * An object that two readers share exactly when {@link lower} lowers every
   * expression the same way under both. A kept fragment program is valid for
   * one such object.
   */
  readonly lowering: object;
  /**
   * The cursor of the statement's root query. Reading it throws when the
   * statement cannot be read: the error of a fragment whose chunk was freed
   * or of a region the statement does not list, or `CursorRangeError`,
   * which `planStatementAST` reports as a refusal.
   */
  readonly root: Cursor;

  /** The number of elements of the list at `list`; 0 for `NO_CURSOR`. */
  length(list: Cursor): number;
  /** The element at `index` of the list at `list`. */
  element(list: Cursor, index: number): Cursor;

  queryForm(query: Cursor): QueryForm;
  /** The number of queries a set operation chain combines. */
  armCount(query: Cursor): number;
  /** The query at `index` of a set operation chain, in written order. */
  arm(query: Cursor, index: number): Cursor;
  /** Whether the arm at `index`, from 1, is combined with `UNION ALL`. */
  armIsUnionAll(query: Cursor, index: number): boolean;

  /** The `WITH` entries of a select. */
  withEntries(select: Cursor): Cursor;
  withRecursive(select: Cursor): boolean;
  /** The name a `WITH` entry binds to a scalar, or `undefined` for a table binding. */
  withScalarName(entry: Cursor): string | undefined;
  /** The expression a scalar `WITH` entry binds. */
  withScalarBody(entry: Cursor): Cursor;
  distinct(select: Cursor): boolean;
  /** Whether the select declares named windows. */
  namedWindows(select: Cursor): boolean;
  items(select: Cursor): Cursor;
  from(select: Cursor): Cursor;
  where(select: Cursor): Cursor;
  /** The `GROUP BY` expressions, or `NO_CURSOR` without the clause. */
  groupBy(select: Cursor): Cursor;
  /** Whether the `GROUP BY` holds `GROUPING SETS`, `ROLLUP` or `CUBE`. */
  groupingSets(select: Cursor): boolean;
  having(select: Cursor): Cursor;
  orderBy(select: Cursor): Cursor;
  /** The `LIMIT` count expression. */
  limit(select: Cursor): Cursor;
  /** The `OFFSET` count expression. */
  offset(select: Cursor): Cursor;

  itemForm(item: Cursor): ItemForm;
  /** The alias of an aliased select item, or `undefined` for a plain one. */
  itemAlias(item: Cursor): string | undefined;
  /** The expression a plain or aliased select item selects. */
  itemExpression(item: Cursor): Cursor;

  sortExpression(sort: Cursor): Cursor;
  sortDescending(sort: Cursor): boolean;
  /** Whether a sort item spells `NULLS FIRST` or `NULLS LAST`. */
  sortNulls(sort: Cursor): boolean;

  relationForm(relation: Cursor): RelationForm;
  relationAlias(relation: Cursor): string | undefined;
  /** Whether a relation renames its columns (`AS t (a, b)`). */
  relationColumns(relation: Cursor): boolean;
  /** The name of an unqualified table, or `undefined` for a qualified one. */
  tableName(relation: Cursor): string | undefined;
  /** The query of a `query` relation. */
  relationQuery(relation: Cursor): Cursor;
  /**
   * The kind of a join whose semantics the executor reproduces under the
   * statement's settings, or `undefined` for any other join. A kind other
   * than `cross` has an `ON` condition or a `USING` list.
   */
  joinKind(relation: Cursor): JoinKind | undefined;
  joinLeft(relation: Cursor): Cursor;
  joinRight(relation: Cursor): Cursor;
  /** The `ON` condition of a join, or `NO_CURSOR` for a join with a `USING` list. */
  joinOn(relation: Cursor): Cursor;

  expressionForm(expression: Cursor): ExpressionForm;
  /**
   * The kind of an expression as a refusal reason names it, and the name of
   * a function call, or `null` for another expression.
   */
  expressionLabel(expression: Cursor): string;
  callName(expression: Cursor): string | null;
  /** The name of an `identifier`: one part as a string, several as their list. */
  identifier(expression: Cursor): string | readonly string[];
  /** What a `literal` holds. */
  literalKind(expression: Cursor): 'null' | 'string' | 'bool' | 'number';
  /** The value of a string literal, or the text of a number literal as written. */
  literalText(expression: Cursor): string;
  literalBool(expression: Cursor): boolean;
  /** The position of a `parameter` in the statement's parameter list. */
  parameterPosition(expression: Cursor): number;
  /** The name the statement has for a `parameter`, or `undefined` for a position without a name. */
  parameterName(expression: Cursor): string | undefined;
  /**
   * The type a `parameter` declares; `null` when the hole types from the
   * execution's value, and `undefined` for a declared type without a logical
   * counterpart.
   */
  parameterType(expression: Cursor): QueryLogicalType | null | undefined;
  /**
   * The literals that the dialect's driver writes into the statement text
   * in place of the values of a `parameter`; `null` when the database
   * receives every value as a parameter of its declared type.
   */
  parameterLiterals(expression: Cursor): ParameterLiterals | null;
  /**
   * Whether a `parameter` is one that the statement declares with a type,
   * which the database receives as a parameter. Otherwise it is a literal
   * value of a template's slot, which reads as the literal.
   */
  parameterDeclared(expression: Cursor): boolean;

  /**
   * Whether an aggregate call is in the expression, outside nested queries
   * and window calls. `name` is called for each identifier in the same
   * range, and a true result counts as an aggregate call.
   */
  holdsAggregate(expression: Cursor, name: ((identifier: Cursor) => boolean) | null): boolean;
  /**
   * The kernel of a complete `aggregate` call, with the arguments and the
   * `FILTER` condition planned by `plan`. `undefined` for an unsupported
   * call, or a refusal whose keyword the planner reports.
   */
  aggregate(expression: Cursor, plan: PlanOperand): PlanAggregate | InMemoryRefusal | undefined;
  /** The output name of an unaliased aggregate over `*`, such as `count()`; `undefined` for another expression. */
  aggregateOutput(expression: Cursor): string | undefined;

  windowForm(expression: Cursor): WindowForm;
  /**
   * The executor's operation of a `window` call, or `undefined` when the
   * executor has none for the function, its arguments or its modifiers.
   */
  windowOperation(expression: Cursor): InMemoryWindowOp | undefined;
  /**
   * The operand of the {@link windowOperation} of a `window` call, or
   * `NO_CURSOR` for an operation without one, such as a count of rows.
   */
  windowOperand(expression: Cursor): Cursor;
  windowPartition(expression: Cursor): Cursor;
  /** The sort items of the window's `ORDER BY`. */
  windowOrder(expression: Cursor): Cursor;

  /**
   * The operations an `operation` reads as, with every operand planned by
   * `plan`. `undefined` for unsupported semantics, or a refusal whose
   * keyword the planner reports.
   */
  lower(expression: Cursor, plan: PlanOperand): PlanLowered | InMemoryRefusal | undefined;
  /**
   * The array operand when the expression is a call that expands each input
   * row once per array element; `NO_CURSOR` for another expression.
   */
  arrayJoinArray(expression: Cursor): Cursor;

  /**
   * The cursor that addresses the value of `expression` directly, behind
   * every hole and reference: `expression` itself when it does so already.
   */
  direct(expression: Cursor): Cursor;
  /**
   * Starts and stops the record of indirect reads. While `into` is a list,
   * every read of a word that holds a hole, a reference to another fragment
   * or a composition appends the cursor of that word to it, however the
   * reader came to read the word. A call with a list also drops what the
   * reader remembers of earlier reads, so that an answer it gives afterwards
   * is read, and recorded, again. `null` stops the record.
   */
  watchIndirectReads(into: Cursor[] | null): void;
  /**
   * The ID of the region that holds the record of a {@link direct} cursor,
   * when the region's fragments outlive the statement; -1 for a record of a
   * run's region.
   */
  keptRegion(expression: Cursor): number;
  /** The chunk of its region that holds the record, and that chunk's generation. */
  chunk(expression: Cursor): number;
  /**
   * The generation that the statement names for the record's chunk, which
   * the chunk had when this reading entered it.
   */
  chunkGeneration(expression: Cursor): number;
  /** The generation that the record's chunk has now; it differs from {@link chunkGeneration} after the region freed the chunk. */
  chunkGenerationNow(expression: Cursor): number;
  /** Whether the cursor addresses a hole or a reference to another fragment, before either is read through. */
  indirect(expression: Cursor): boolean;
  /** The record of `expression` read without any composition environment. */
  detached(expression: Cursor): Cursor;
  /**
   * A number that identifies `expression` within the fragment of `head`,
   * which {@link at} turns back into a cursor for any use of the fragment;
   * -1 when `expression` lies outside it.
   */
  local(head: Cursor, expression: Cursor): number;
  /** The cursor of the record that `local` identifies in the fragment of `head`, in the environment of `head`. */
  at(head: Cursor, local: number): Cursor;
  /**
   * Whether an indirect operand reads as one expression that is a value on
   * its own. A list, an absent value and a form that changes the operation
   * around it, such as an interval literal, are not.
   */
  isValue(expression: Cursor): boolean;
}

/** Plans an expression before the expression planner reads it as a name or an operation. */
export type PlanExpressionRead = (expression: Cursor) => PlanExpr | undefined;
