import type { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import type { CompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import type { ComposedStatement, StatementHole } from '@noemata/sql/composed_statement.ts';
import type { SQLPlaceholder } from '@noemata/sql/placeholders.ts';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import type { TableOrderKey } from '@noemata/table/table_ordering.ts';
import type { DBDriver } from './db_driver.ts';
import type { ExecutionRegions } from './execution_regions.ts';
import type { PlanExecution } from './plan_execution.ts';
import type { QueryPlan } from './query_plan.ts';

/** Driver methods used to compose, render and bind a plan's statement. */
export type PlanDriver = Pick<DBDriver, 'queryDialect' | 'render' | 'bind'>;

/**
 * The SQL text of a plan's statement and the position of the value that each
 * of its placeholders reads. The text holds a placeholder for every value of
 * the plan's value vector that it reads, literal slot values included
 * (`QueryRenderer.print`), so it does not depend on the values.
 */
export interface PlanText {
  /** The statement with a placeholder for each value it reads. */
  readonly sql: string;
  /** The placeholders of `sql` its print recorded; absent when it recorded none (see `RenderedQuery.placeholders`). */
  readonly placeholders: readonly SQLPlaceholder[] | undefined;
  /** The position in the plan's value vector (`QueryPlan.values`) of each name that `sql` binds a value by. */
  readonly positions: Readonly<Record<string, number>>;
}

/**
 * A plan that an engine made, which the engine's executions read: the
 * statement's holes, the tables it reads, the order of its result rows, its
 * SQL text, and its statement AST for one execution. A prepared statement
 * (`PreparedStatement`) and the plan of a compile for one run
 * (`CompiledPlan`) are the two kinds.
 */
export abstract class EnginePlan implements QueryPlan {
  abstract readonly holes: readonly StatementHole[];
  abstract readonly values: readonly unknown[];
  abstract readonly statementKey: string;
  abstract readonly key: string;
  abstract readonly id: string;
  /**
   * The tables that the statement reads, without the CTE names in scope,
   * which its composition recorded (`ComposedStatement.tables`), so an
   * execution compares them with its inline tables without a walk of a tree.
   */
  abstract readonly tables: ReadonlySet<string>;
  /** The order of the result rows (`resultOrdering`). */
  abstract readonly ordering: readonly TableOrderKey[];

  abstract semantic(
    query: QueryNode,
    values: Readonly<Record<string, unknown>>,
    options?: { levels: boolean },
  ): ReturnType<QueryPlan['semantic']>;

  /**
   * The SQL text of the statement, printed on the first read and held
   * afterwards: by the kept statement for a prepared statement, and by the
   * plan for the plan of a compile. A reader that needs the values binds
   * them when it reads ({@link textParameters}).
   */
  abstract text(): PlanText;

  /**
   * The statement AST for one execution, which the execution disposes when
   * it has its result. A plan whose statement no owner holds composes it in
   * a region of `regions`.
   */
  abstract open(regions: ExecutionRegions): PlanExecution;

  /**
   * The `noemata.db.resources` value of the compile that the plan was made
   * from, which a database request sets on its span; `null` for a plan whose
   * compile reported no resource uses. A prepared statement returns the value
   * recorded by the compile that created its shape.
   */
  get resourceUses(): string | null {
    return null;
  }

  /**
   * `plan` as a plan of an engine.
   * @throws {Error} for a plan that no engine made.
   */
  static of(plan: QueryPlan): EnginePlan {
    if (!(plan instanceof EnginePlan)) {
      throw new Error('A plan can only be executed by an engine that planned it.');
    }
    return plan;
  }
}

/**
 * Composes the statement AST of `compiled` in `region`, against its live
 * interning table, for an execution (`QueryRenderer.ast`). Each placeholder
 * that the tree leaves free takes a hole, with the compiled parameter of its
 * name when the compile bound one.
 */
export function composeIn(
  driver: PlanDriver,
  compiled: CompiledQuery,
  region: ASTRegion,
): ComposedStatement {
  return driver.queryDialect.ast(compiled.node, {
    region,
    levels: false,
    parameters: compiled.parameters,
    interning: liveInterning(compiled.interning),
  });
}

/**
 * The interning table that a composition or rendering against `interning`
 * references: `interning`, or the process table once the owner of `interning`
 * disposed it. Against the process table the composition writes the
 * fragments of the nodes that the disposed table stored, so a reader of the
 * SQL text is served after the store that planned the statement is gone.
 */
export function liveInterning(interning: CompiledQuery['interning']): CompiledQuery['interning'] {
  return interning.disposed ? q.process : interning;
}

/**
 * The readable and parameterized forms of `query` with `values`, rendered
 * against `interning` (`QueryPlan.semantic`).
 */
export function semanticStatement(
  driver: PlanDriver,
  interning: CompiledQuery['interning'],
  query: QueryNode,
  values: Readonly<Record<string, unknown>>,
  options: { levels: boolean } | undefined,
): ReturnType<QueryPlan['semantic']> {
  const semantic = driver.render(query, {
    levels: options?.levels === true,
    interning: liveInterning(interning),
  });
  return {
    inlined: driver.bind({
      sql: semantic.sql,
      parameters: { ...values, ...semantic.parameters },
      placeholders: semantic.placeholders,
    }).readable,
    parameterized: semantic.sql,
    ...(semantic.levels !== undefined && semantic.levels.length > 0 && { levels: semantic.levels }),
  };
}

/** The SQL text of a composition of a plan's statement (`QueryRenderer.print`). */
export function printPlanText(driver: PlanDriver, composed: ComposedStatement): PlanText {
  const printed = driver.queryDialect.print(composed);
  return { sql: printed.sql, placeholders: printed.placeholders, positions: printed.positions };
}

/** The values that a database request binds for `text`, by name, taken from the value vector `values`. */
export function textParameters(
  text: PlanText,
  values: readonly unknown[],
): Record<string, unknown> {
  const parameters: Record<string, unknown> = {};
  for (const name in text.positions) {
    parameters[name] = values[text.positions[name]!];
  }
  return parameters;
}

/**
 * The SQL text of the statement of `plan`, with a placeholder for each value
 * the plan binds beside it. The first read prints it.
 */
export function planSQL(plan: QueryPlan): string {
  return EnginePlan.of(plan).text().sql;
}
