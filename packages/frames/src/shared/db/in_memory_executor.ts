import type { InMemoryLiteral } from '@noemata/sql/plan/query_plan.ts';
import type { SharedInMemoryPlan } from '@noemata/sql/plan/shared_in_memory_plan.ts';
import type { Table } from '@noemata/table/table.ts';
import { InMemoryBoundProgram, type InMemoryRunResult } from './in_memory_statement_program.ts';

/** Where an in-memory plan runs, and the call that runs it there. */
export interface InMemoryExecution {
  /** The calling thread (`inline`) or a worker (`worker`), as `noemata.worker.mode` names them. */
  mode: 'inline' | 'worker';
  /** The result table, or the refusal of the engine's planner or typer, which runs the statement in the database. */
  run(): InMemoryRunResult | Promise<InMemoryRunResult>;
}

/**
 * Chooses where a plan its builder bound (`publishBoundInMemoryPlan`) runs
 * over `tables`. A statement is planned and run by an `InMemoryEngine`.
 */
export type InMemoryExecutor = (
  plan: SharedInMemoryPlan,
  tables: ReadonlyMap<string, Table>,
  options: {
    signal: AbortSignal;
    /** The values of the plan's execution parameters, by index. */
    parameters: readonly InMemoryLiteral[];
    /**
     * The execution registers memory it retains for later executions here,
     * such as arena blocks for input tables. Disposing the stack releases that
     * memory. `null` keeps the memory until the executor evicts it.
     */
    lifetime: DisposableStack | null;
  },
) => InMemoryExecution;

/** An executor that runs every bound plan on the calling thread. */
export function createInlineExecutor(): InMemoryExecutor {
  return (plan, tables, { parameters }) => ({
    mode: 'inline',
    run: () => runBoundInMemoryPlan(plan, tables, parameters),
  });
}

/**
 * Runs a plan its builder bound on the calling thread, with the program
 * kept on the plan for its later executions. The executor types no bound
 * plan, so it refuses none.
 */
export function runBoundInMemoryPlan(
  plan: SharedInMemoryPlan,
  tables: ReadonlyMap<string, Table>,
  parameters: readonly InMemoryLiteral[],
): Table {
  return (plan.inline ??= new InMemoryBoundProgram(plan.read())).run(tables, parameters);
}

declare module '@noemata/sql/plan/shared_in_memory_plan.ts' {
  /** The calling thread runs a bound plan with an {@link InMemoryBoundProgram}. */
  interface InMemoryInlinePrograms {
    bound: InMemoryBoundProgram;
  }
}
