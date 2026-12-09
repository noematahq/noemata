import type { ArenaResultSize } from '@noemata/table/arena_result_size.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import type { Table } from '@noemata/table/table.ts';
import { ExecutionRegions } from '../execution_regions.ts';
import type { InMemoryEngine } from '../in_memory_engine.ts';
import type { InMemoryExecution } from '../in_memory_executor.ts';
import type { InMemoryRunResult } from '../in_memory_statement_program.ts';

/** The regions of the executions in progress of the tests of one module graph. */
const regions = new ExecutionRegions();

/**
 * Gives the statement of `node` to `engine` over `tables` as
 * `tryInMemoryQuery` does: `dialect` composes the statement AST in a region
 * that is held until the execution has its result, with `parameters` bound
 * beside the tree by name. The execution starts before the call returns.
 *
 * @throws what `engine.execute` throws, which is the error of a `signal`
 * that is aborted already.
 */
export function executeEngineStatement(
  engine: InMemoryEngine<unknown>,
  dialect: QueryDialect,
  node: QueryNode,
  tables: ReadonlyMap<string, Table>,
  options: {
    parameters: Readonly<Record<string, unknown>>;
    signal: AbortSignal;
    lifetime: DisposableStack | null;
    resultSize: ArenaResultSize | null;
  },
): { mode: InMemoryExecution['mode']; result: Promise<InMemoryRunResult> } {
  const { parameters } = options;
  const region = regions.acquire();
  let composed: Disposable | null = null;
  const release = (): void => {
    composed?.[Symbol.dispose]();
    regions.release(region);
  };
  let execution: InMemoryExecution;
  try {
    const statement = dialect.ast(node, {
      region,
      levels: false,
      parameters,
      interning: q.process,
    });
    composed = statement;
    execution = engine.execute(
      {
        ast: statement.statement,
        settings: dialect.inMemoryStatements.settings,
      },
      tables,
      { signal: options.signal, lifetime: options.lifetime, resultSize: options.resultSize },
    );
  } catch (error) {
    release();
    throw error;
  }
  const run = async (): Promise<InMemoryRunResult> => {
    try {
      return await execution.run();
    } finally {
      release();
    }
  };
  return { mode: execution.mode, result: run() };
}
