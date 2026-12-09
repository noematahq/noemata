import type { SQLDialect } from '../sql_dialect.ts';
import type { InMemoryFragmentProgram } from './in_memory_fragment_program.ts';
import type { PlanCode } from './plan_code.ts';
import type {
  InMemoryAggregateOp,
  InMemoryOp,
  InMemoryRuleSettings,
  InMemoryWindowOp,
} from './in_memory_type_rules.ts';
import type { InMemoryRowCount } from './query_plan.ts';

/**
 * A scalar expression as the planner recognizes it from the statement's
 * nodes, before `typeInMemoryPlan` types it against the inputs: the offset
 * of its record in the statement's {@link PlanCode}. A record is one of:
 *
 * - a name: an identifier, resolved by the typer against the select's
 *   source columns as its {@link NameReads} say.
 * - a constant: a literal written in the statement text, typed as the text
 *   types it, with the id the planner gave it.
 * - a parameter: a value hole, which reads the execution parameter at its
 *   index. The plan holds no value for it: the typer types it from the
 *   execution's value, or as the type the statement declares.
 * - an aggregate: an aggregate call read over the grouped rows.
 * - an output: the typed value of the select item at its index of an
 *   aggregating select, read by its output name.
 * - a window: the window function at its index that the planner lifted out
 *   of the computed select item holding the expression.
 * - an array join element: the element of the select's
 *   {@link UntypedRowSelect.array_join} on each row it outputs.
 * - a fragment use: the expression of one position, as a fragment of
 *   {@link UntypedStatementPlan.fragments} applied to its arguments. The
 *   fragment body holds the operations of the expression; each name,
 *   constant, value hole, window or output reference, and aggregate call of
 *   the expression is an argument, which the body reads through an
 *   `argument` node. A slot bound to an expression that applies an
 *   operation, or a text leaf parsed as one, is an argument too, whose value
 *   is that expression's own fragment use. An aggregate argument's own
 *   arguments and filter are positions in turn.
 *
 * Over the grouped rows of an aggregating select, the typer reads a node
 * whose value over the source rows equals a grouping key as that key.
 */
export type PlanExpr = number;

/**
 * A node of a fragment body: an operation over its operands in call order,
 * or the argument at `index` of the use that applies the fragment.
 */
export type PlanBody =
  { apply: { op: InMemoryOp; arguments: readonly PlanBody[] } } | { argument: { index: number } };

/**
 * What a dialect lowers an expression to: operations over the operands that
 * the planner planned, each a statement expression ({@link PlanExpr}) or, in
 * the body of a kept fragment, an `argument` node.
 */
export type PlanLowered =
  | { apply: { op: InMemoryOp; arguments: readonly PlanLowered[] } }
  | { argument: { index: number } }
  | PlanExpr;

/**
 * What the node lookup answers for a name without the inputs:
 *
 * - `column`: the source column the identifier names.
 * - `shadowed`: the source column the identifier names, which must be the
 *   column that the select alias answering the name first projects;
 *   `projects` is the identifier the alias selects, or `null` when the alias
 *   selects another value.
 * - `binding`: the scalar WITH binding whose planned body is at index `body`
 *   of {@link UntypedStatementPlan.bindings}, or `null` when the body does
 *   not plan. With `column_first`, a binding of an enclosing level, a source
 *   column with the name is read instead.
 */
export type NameReads =
  | { column: null }
  | { shadowed: { projects: string | readonly string[] | null } }
  | { binding: { body: number | null; column_first: boolean } };

/** The name of a one-part identifier; only these can name a binding or an alias. */
export function unqualifiedName(identifier: string | readonly string[]): string | undefined {
  return typeof identifier === 'string'
    ? identifier
    : identifier.length === 1
      ? identifier[0]
      : undefined;
}

/** The last part of an identifier, the column name it reads. */
export function lastPart(identifier: string | readonly string[]): string {
  return typeof identifier === 'string' ? identifier : identifier[identifier.length - 1]!;
}

/** The {@link NameReads} of a name that no alias or binding answers. */
export const COLUMN_READS: NameReads = { column: null };

/**
 * A recognized aggregate call as a dialect lowers it: its kernel, its
 * argument, and its `FILTER` condition, each planned by the operand planner.
 */
export interface PlanAggregate {
  readonly op: InMemoryAggregateOp;
  /** The argument, or nothing for `count_rows`. */
  readonly arguments: readonly PlanLowered[];
  readonly filter: PlanLowered | null;
}

/**
 * The planner's plan of a statement, with expressions untyped and names
 * unresolved. The typer resolves and types it against the inputs' schemas
 * and the dialect's type rules.
 */
export interface UntypedStatementPlan {
  /** The dialect whose type rules the executor types the plan with. */
  readonly dialect: SQLDialect;
  /** The records of every expression of the plan. */
  readonly code: PlanCode;
  readonly query: UntypedQuery;
  /** The body of each scalar WITH binding a {@link NameReads} `binding` reads, by index. */
  readonly bindings: readonly PlanExpr[];
  /**
   * The program of each fragment a `fragment` use applies, by index: the
   * program the planning thread keeps for a record of a kept region (see
   * `FragmentPrograms`), once however many positions use it, and a
   * program of each body planned for this planning from a record that
   * keeps none, where equal bodies are one fragment.
   */
  readonly fragments: readonly InMemoryFragmentProgram[];
  /** The query settings the type rules read. */
  readonly settings: InMemoryRuleSettings;
  /** The dialect's refusal keywords recorded while planning, reported with a typing refusal. */
  readonly refusals: readonly string[];
}

/** A select at any depth: one over rows, or one that aggregates them. */
export type UntypedQuery = { rows: UntypedRowSelect } | { grouped: UntypedGroupedSelect };

/** The select of `query`, whose `source` and `slice` every select has. */
export function untypedSelect(query: UntypedQuery): UntypedRowSelect | UntypedGroupedSelect {
  return 'rows' in query ? query.rows : query.grouped;
}

/** A `LIMIT`/`OFFSET` slice. */
export interface UntypedSlice {
  readonly offset: InMemoryRowCount;
  readonly limit: InMemoryRowCount | null;
}

/**
 * The scalar WITH names one select's clauses can read, which decide with the
 * source's columns whether an expression of the select reads a binding.
 */
export interface UntypedWithNames {
  /** The names of the select's own scalar WITH bindings. */
  readonly declared: readonly string[];
  /**
   * The names of enclosing-level bindings that the select's clauses read
   * unless a source column has the name.
   */
  readonly enclosing: readonly string[];
}

/** The {@link UntypedWithNames} of a select without scalar WITH names. */
export const NO_WITH_NAMES: UntypedWithNames = { declared: [], enclosing: [] };

/** A select without aggregation. */
export interface UntypedRowSelect {
  readonly source: UntypedSource;
  readonly with: UntypedWithNames;
  /**
   * The shared array operand for the SELECT's `arrayJoin` calls, evaluated
   * on source rows, or `null` when the SELECT has no such calls. The clauses
   * read one row per element of each source row's array.
   */
  readonly array_join: PlanExpr | null;
  readonly where: PlanExpr | null;
  /** The projection items, or `null` for a bare `*`. */
  readonly items: readonly UntypedProjectionItem[] | null;
  /**
   * The ORDER BY names, each a name record, read as output names first and
   * then in the select's scope.
   */
  readonly sorts: readonly { name: PlanExpr; desc: boolean }[];
  readonly slice: UntypedSlice | null;
}

/**
 * A projection item of a select without aggregation:
 *
 * - `star`: every source column, in source order, as itself.
 * - `name`: an identifier, a name record, which projects a source column or
 *   a binding's value; `aliased` says whether `output` is an explicit alias.
 * - `computed`: an expression under an output name.
 * - `window`: a window function under an output name.
 */
export type UntypedProjectionItem =
  | { star: null }
  | { name: { expression: PlanExpr; output: string; aliased: boolean } }
  | {
      computed: {
        output: string;
        expression: PlanExpr;
        /** The window functions nested in the expression, read by `window` nodes. */
        windows: readonly UntypedWindowColumn[];
        /**
         * The expression's node kind, and the name of a function call,
         * which name the refusal when the expression does not type and the
         * type rules refused nothing.
         */
        kind: string;
        call: string | readonly string[] | null;
      };
    }
  | { window: { output: string; column: UntypedWindowColumn } };

/** A `<function> OVER (...)` column. */
export interface UntypedWindowColumn {
  readonly op: InMemoryWindowOp;
  /** The function's argument, or `null` for a function without one. */
  readonly argument: PlanExpr | null;
  readonly partition_by: readonly PlanExpr[];
  readonly order_by: readonly { expression: PlanExpr; desc: boolean }[];
}

/** A select that groups its rows or aggregates them. */
export interface UntypedGroupedSelect {
  readonly source: UntypedSource;
  readonly with: UntypedWithNames;
  /** The shared array operand for `arrayJoin` calls on the source rows. */
  readonly array_join: PlanExpr | null;
  /** The GROUP BY expressions, read over the source rows. */
  readonly keys: readonly PlanExpr[];
  /**
   * The select items by output name, read over the grouped rows. With
   * `unaliased_name`, the item is an identifier without an alias, whose
   * output name must name one source column.
   */
  readonly items: readonly { output: string; expression: PlanExpr; unaliased_name: boolean }[];
  readonly where: PlanExpr | null;
  readonly having: PlanExpr | null;
  readonly order_by: readonly { expression: PlanExpr; desc: boolean }[];
  readonly slice: UntypedSlice | null;
  readonly argument_evaluation: 'before_filter' | 'after_filter';
  readonly signed_zeros: 'equal' | 'distinct';
}

/**
 * A supplied table, a nested query, a binary join, or the arms of a `UNION
 * ALL`, which a select over every column of the union reads.
 */
export type UntypedSource =
  | { external_table: { name: string; alias: string | null } }
  | { subquery: { query: UntypedQuery; alias: string | null } }
  | { join: UntypedJoin }
  | { union_all: { arms: readonly UntypedQuery[] } };

/**
 * A binary join. Its output columns are the left and then the right columns
 * of its sides by SQL name and qualifier, the column at index `i` read by
 * the ref `__join_<i>`.
 */
export interface UntypedJoin {
  readonly kind: 'inner' | 'left' | 'right' | 'full' | 'cross';
  readonly left: UntypedSource;
  readonly right: UntypedSource;
  /** The ON condition over the join's output columns, or `null` without one. */
  readonly on: PlanExpr | null;
  /** The scalar WITH names of the select whose FROM holds the join, which the ON condition reads. */
  readonly with: UntypedWithNames;
}
