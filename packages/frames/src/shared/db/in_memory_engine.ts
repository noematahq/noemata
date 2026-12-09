import type { ArenaResultSize } from '@noemata/table/arena_result_size.ts';
import type { ASTFragment } from '@noemata/sql/ast/ast_fragment.ts';
import type { StatementAST } from '@noemata/sql/ast/statement_ast.ts';
import type {
  PrintedStatement,
  StatementASTDialect,
} from '@noemata/sql/ast/statement_ast_dialect.ts';
import { FragmentPrograms } from '@noemata/sql/engine/fragment_programs.ts';
import { planStatementAST } from '@noemata/sql/engine/plan_statement.ts';
import { InMemoryStatement } from '@noemata/sql/plan/in_memory_statement.ts';
import { nodeAccounting } from '@noemata/sql/node_accounting.ts';
import type { InMemoryLiteral, StatementPlan } from '@noemata/sql/plan/query_plan.ts';
import type { Table } from '@noemata/table/table.ts';
import type { InMemoryTypeRulesByDialect } from '@noemata/sql/plan/in_memory_type_rules.ts';
import type { InMemoryExecution, InMemoryExecutor } from './in_memory_executor.ts';
import {
  KeptPlanning,
  KeptStatementPlans,
  notExternalTable,
  runInMemoryStatement,
  type InMemoryRunResult,
} from './in_memory_statement_program.ts';

/**
 * A statement as the in-memory engine receives it: its AST and the query
 * settings the dialect resolved for it. The dialect keeps one settings
 * object for each distinct combination of settings, so statements with the
 * same settings carry the same object.
 */
export interface InMemoryEngineStatement<Settings> {
  readonly ast: StatementAST;
  readonly settings: Settings;
}

/**
 * An engine with the interface of a database: it receives a statement as an
 * AST with its parameter values, and inline tables, and plans and executes
 * the statement or refuses it. It also renders a statement to the dialect's
 * SQL text, which the caller sends to the database after a refusal.
 */
export interface InMemoryEngine<Settings> {
  /**
   * Returns where `statement` is planned and run over `tables`, and the call
   * that does both. `mode` names the thread that the engine chose before it
   * read the statement: the calling thread (`inline`) or a worker
   * (`worker`). A refusal comes from the thread that `mode` names, with one
   * exception: a `worker` execution whose parameter values cannot be sent to
   * a worker is planned and run on the calling thread, and its `run` still
   * returns a promise (`createStatementExecutor`).
   *
   * Every outcome of the statement comes from `run`, as its return value on
   * the calling thread and as its promise from a worker:
   *
   * - the result table;
   * - the refusal of the planner or the typer, which runs the statement in
   *   the database;
   * - an error of a statement that cannot be read, which `run` throws on
   *   the calling thread and rejects with from a worker:
   *   `ASTStaleFragmentError`, `ASTRegionDisposedError`,
   *   `UnknownASTRegionError` and the other AST errors (`isASTError`). The
   *   statement was not planned, so the caller records no accepted plan
   *   for it; any other error of `run` follows an accepted plan;
   * - the error of `signal` when the execution is aborted.
   *
   * `execute` itself throws only the error of a `signal` that is aborted
   * when it is called. `lifetime` takes the memory the execution retains
   * for later executions (see `InMemoryExecutor`), and `resultSize` sizes a
   * worker task's result block (see {@link InMemoryExecuteOptions}).
   */
  execute(
    statement: InMemoryEngineStatement<Settings>,
    tables: ReadonlyMap<string, Table>,
    options: InMemoryExecuteOptions,
  ): InMemoryExecution;
  /** Renders `statement` to the SQL text of the dialect, with its parameter record. */
  render(
    statement: StatementAST,
    options: { pretty: boolean; signal: AbortSignal },
  ): PrintedStatement | Promise<PrintedStatement>;
}

/** The options of `InMemoryEngine.execute`. */
export interface InMemoryExecuteOptions {
  signal: AbortSignal;
  lifetime: DisposableStack | null;
  /**
   * The result size of a statement that has an owner across runs, such as an
   * `InstanceStatement` (`ArenaResultSize`). `null` uses the size that the
   * arena keeps for every task without one.
   */
  resultSize: ArenaResultSize | null;
}

/**
 * Where a DB engine runs its in-memory work: statements on `engine`, and
 * the plans that their builder bound on `executor`. A pool owner creates
 * both over its pool.
 */
export interface InMemoryRuntime {
  /** Plans and runs the statements of the DB engine's dialect. */
  readonly engine: InMemoryEngine<unknown>;
  /** Runs bound plans. */
  readonly executor: InMemoryExecutor;
}

/**
 * The in-memory engine on the calling thread. It reads the caller's regions
 * in place, and plans, types and runs each statement on the calling thread.
 *
 * The engine subscribes to the disposal of each kept region that a statement
 * names, and drops what it keeps for the region when the owner of the region
 * disposes it. The creator of the engine disposes the engine when it ends,
 * which removes the subscriptions; a region that outlives an engine that was
 * not disposed keeps that engine's programs reachable.
 */
export class CallingThreadInMemoryEngine<Settings> implements InMemoryEngine<Settings>, Disposable {
  readonly #dialect: StatementASTDialect<Settings>;
  readonly #rules: InMemoryTypeRulesByDialect;
  /**
   * The engine's cache of fragment programs and of the plans of kept
   * statements (`KeptStatementPlans`), which is its view of the kept regions
   * it reads.
   *
   * - Owner: this engine.
   * - Key: the ID of a kept region, the index of a chunk and the position
   *   in the region of the word that holds an operation record; for the
   *   plans of a statement, the offset of its root fragment, and under it
   *   the key of `KeptStatementPlans`.
   * - Release: the programs and plans of a region are dropped when its
   *   owner disposes the region (`ASTRegion.onDispose`), and all of them
   *   when the engine is disposed. The next read of a record or a root of a
   *   chunk index drops the programs and plans of that index when the
   *   chunk's generation changed, which is how a region reports that it
   *   freed the chunk; until that read they stay.
   * - Bound: none beyond the operation records that plannings read and the
   *   plans of the kept statements that the engine ran, with the plan
   *   cache of each planning (`KeptPlanning`). A record of a run's
   *   region and a statement whose root lies in one keep nothing.
   */
  readonly #programs = new FragmentPrograms<KeptStatementPlans>();

  /** `rules` holds the type rules that plans are typed with, by dialect. */
  constructor(options: {
    dialect: StatementASTDialect<Settings>;
    rules: InMemoryTypeRulesByDialect;
  }) {
    this.#dialect = options.dialect;
    this.#rules = options.rules;
  }

  execute(
    statement: InMemoryEngineStatement<Settings>,
    tables: ReadonlyMap<string, Table>,
    options: InMemoryExecuteOptions,
  ): InMemoryExecution {
    const { signal } = options;
    signal.throwIfAborted();
    this.#programs.follow(statement.ast.regions);
    return {
      mode: 'inline',
      run: () => {
        signal.throwIfAborted();
        return runEngineStatement(this.#dialect, this.#programs, statement, tables, this.#rules);
      },
    };
  }

  render(
    statement: StatementAST,
    options: { pretty: boolean; signal: AbortSignal },
  ): PrintedStatement {
    options.signal.throwIfAborted();
    return this.#dialect.print(statement, { pretty: options.pretty });
  }

  /**
   * Drops every program and removes the engine's subscriptions to the
   * regions it read. A statement that the engine plans afterwards keeps its
   * programs until the engine is collected.
   */
  [Symbol.dispose](): void {
    this.#programs[Symbol.dispose]();
  }
}

/**
 * Plans and runs `statement` over `tables` with the reading of `dialect`,
 * the fragment programs of `programs` and the type rules `rules`, or returns
 * the refusal of the planner or the typer. A statement the planner cannot
 * plan is refused, and so is one that reads a table without an inline input,
 * which only the database holds. The engine on the calling thread and the
 * engine in a worker both run statements through this function; it reads no
 * signal, because a planning is synchronous and a worker task has none.
 *
 * A statement whose root fragment lies in a kept region keeps its plannings
 * in `programs` (`KeptStatementPlans`): a later execution of the statement
 * whose parameter values plan the same way takes the kept plan and its own
 * execution parameters without planning, and runs the specialized plan
 * that the planning caches for its input schemas (`KeptPlanning.run`). Any
 * other statement is planned, typed and bound for each execution.
 */
export function runEngineStatement<Settings>(
  dialect: StatementASTDialect<Settings>,
  programs: FragmentPrograms<KeptStatementPlans>,
  statement: InMemoryEngineStatement<Settings>,
  tables: ReadonlyMap<string, Table>,
  rules: InMemoryTypeRulesByDialect,
): InMemoryRunResult {
  const { ast, settings } = statement;
  const { root } = ast;
  // A statement that lists a disposed region is planned, so that the reader throws.
  const kept =
    root.region.kept && ast.regions.every((region) => !region.disposed)
      ? programs.statementPlans(root)
      : undefined;
  const found = kept?.find(settings, ast.parameters);
  let planning: KeptPlanning;
  let parameters: readonly InMemoryLiteral[];
  let filed: boolean;
  if (found !== undefined) {
    planning = found.planning;
    parameters = found.parameters;
    filed = true;
    nodeAccounting?.engine?.recordKeptPlanning(true);
  } else {
    const planned = planStatementAST(dialect.reader(ast, settings), ast.parameters, programs);
    // A planning of a chunk that its region freed meanwhile serves this execution only.
    const keep = root.region.kept && !root.stale;
    planning = new KeptPlanning(
      settings,
      planned.reads,
      'remote' in planned.plan
        ? { refused: planned.plan.remote }
        : new InMemoryStatement(planned.plan.statement),
    );
    parameters = planned.parameters;
    recordPlanning(programs, ast, planned.plan, settings, planning, tables);
    filed = keep && fileKeptPlanning(programs, root, kept, planning);
    if (filed) {
      nodeAccounting?.engine?.recordKeptPlanning(false);
    }
  }
  if (filed) {
    return planning.run(tables, parameters, rules);
  }
  const { outcome } = planning;
  if ('refused' in outcome) {
    return { refused: outcome.refused };
  }
  const missing = outcome.inputs.find((name) => !tables.has(name));
  if (missing !== undefined) {
    return notExternalTable(missing);
  }
  return runInMemoryStatement(outcome.plan, tables, parameters, rules);
}

/** Adds `planning` to the plans of the statement whose root is `root`, and returns whether they are kept. */
function fileKeptPlanning(
  programs: FragmentPrograms<KeptStatementPlans>,
  root: ASTFragment,
  kept: KeptStatementPlans | undefined,
  planning: KeptPlanning,
): boolean {
  if (kept !== undefined) {
    kept.add(planning);
    return true;
  }
  const plans = new KeptStatementPlans();
  plans.add(planning);
  return programs.keepStatementPlans(root, plans);
}

/** Records a planning of `ast` with the schemas of the inputs its plan reads. */
function recordPlanning(
  programs: FragmentPrograms<KeptStatementPlans>,
  ast: StatementAST,
  planned: StatementPlan,
  settings: unknown,
  planning: KeptPlanning,
  tables: ReadonlyMap<string, Table>,
): void {
  const accounting = nodeAccounting?.engine;
  if (accounting === undefined || accounting === null) {
    return;
  }
  const { outcome } = planning;
  if ('refused' in outcome) {
    accounting.recordPlanning(programs, ast, planned, settings, [], true);
    return;
  }
  accounting.recordPlanning(
    programs,
    ast,
    planned,
    settings,
    outcome.inputs.flatMap((name) => {
      const table = tables.get(name);
      return table === undefined ? [] : [[name, table.getSchema()] as const];
    }),
    false,
  );
}
