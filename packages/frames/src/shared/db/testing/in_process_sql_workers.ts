import { ASTRegionHolder } from '@noemata/sql/ast/ast_region_holder.ts';
import { onAbort } from '@noemata/std/abort.ts';
import {
  AST_DISPOSE_REGIONS,
  AST_FREE_CHUNKS,
  AST_SYNC_REGIONS,
} from '@noemata/sql/ast/ast_region_sync.ts';
import type { StatementASTDialects } from '@noemata/sql/ast/statement_ast_dialect.ts';
import { FragmentPrograms } from '@noemata/sql/engine/fragment_programs.ts';
import type { InMemoryTypeRulesByDialect } from '@noemata/sql/plan/in_memory_type_rules.ts';
import type { WorkerChannel } from '@noemata/workers/worker_channel.ts';
import { WorkerPoolError } from '@noemata/workers/worker_pool_error.ts';
import type { WorkerTaskRegistry } from '@noemata/workers/worker_pool_types.ts';
import type { WorkerResult } from '@noemata/workers/worker_result.ts';
import { executeSQLWorker } from '../execute_sql_worker.ts';
import { executeStatementWorker } from '../execute_statement_worker.ts';
import { renderStatementWorker } from '../render_statement_worker.ts';
import type { SQLWorkerArenaAccess } from '../sql_worker_arena_resources.ts';
import type { KeptStatementPlans } from '../in_memory_statement_program.ts';
import { SQLWorkerPrograms } from '../sql_worker_programs.ts';
import { serveChunkFrees, serveRegionDisposal, serveRegionSync } from '../statement_task.ts';

/** One task or control that crossed to an in-process SQL worker. */
export interface InProcessSend {
  /** Whether a task or a control of the worker's channel crossed. */
  readonly kind: 'task' | 'control';
  /** The name of the task or the control. */
  readonly name: string;
  /** The index of the worker that served it. */
  readonly worker: number;
  /** The message that the calling thread encoded. */
  readonly message: readonly unknown[];
}

/** One in-process SQL worker: the state that a worker entry creates, and its channel. */
export interface InProcessSQLWorker {
  readonly programs: SQLWorkerPrograms;
  readonly regions: ASTRegionHolder;
  readonly engine: {
    dialects: StatementASTDialects;
    rules: InMemoryTypeRulesByDialect;
    programs: FragmentPrograms<KeptStatementPlans>;
  };
  readonly channel: WorkerChannel;
  /** Aborted by `end` or by the abort of the pool's signal, whichever comes first. */
  readonly lifetime: AbortController;
  /** Removes the worker's listener on the pool's signal. */
  readonly unfollow: () => void;
}

/**
 * A registry of the `sql` kind whose tasks cross to workers that run on the
 * calling thread. A run encodes its input, calls the task's `dispatch` with
 * the channel of the worker that takes it, clones the message as a thread
 * boundary does, serves it with the functions of the SQL worker entry, and
 * decodes the cloned output. A control that a channel posts is cloned and
 * served at once, which is before every later task of that worker. The
 * workers take the runs in turn, and each has the state that a worker entry
 * creates: its bound programs, its view of the calling thread's regions and
 * its fragment programs.
 *
 * `end(index)` ends a worker as the pool ends one: it aborts the worker's
 * channel and replaces the worker by a new one with no regions. The abort of
 * `signal`, the lifetime of the pool, aborts the channel of every worker.
 */
export function inProcessSQLWorkers(options: {
  workers: number;
  dialects: StatementASTDialects;
  rules: InMemoryTypeRulesByDialect;
  /** Each worker's access to the arena of the kind; `null` for a kind without one. */
  arena: SQLWorkerArenaAccess | null;
  /** Receives the output of each task before it crosses back; `null` observes none. */
  served: ((task: string, output: WorkerResult<readonly unknown[]>) => void) | null;
  /** The lifetime of the pool. */
  signal: AbortSignal;
}): {
  registry: WorkerTaskRegistry;
  sends: InProcessSend[];
  workers: InProcessSQLWorker[];
  end: (index: number) => void;
} {
  const { arena, dialects } = options;
  const sends: InProcessSend[] = [];
  const create = (index: number): InProcessSQLWorker => {
    const lifetime = new AbortController();
    const unfollow = onAbort(options.signal, () => lifetime.abort(options.signal.reason));
    const regions = new ASTRegionHolder();
    const engine = {
      dialects,
      rules: options.rules,
      programs: new FragmentPrograms<KeptStatementPlans>(),
    };
    return {
      programs: new SQLWorkerPrograms(),
      regions,
      engine,
      lifetime,
      unfollow,
      channel: {
        signal: lifetime.signal,
        post: (name, value, transferList) => {
          if (lifetime.signal.aborted) {
            return;
          }
          sends.push({ kind: 'control', name, worker: index, message: [...(value as unknown[])] });
          const received = structuredClone(value, { transfer: [...transferList] });
          switch (name) {
            case AST_SYNC_REGIONS:
              serveRegionSync(received as readonly unknown[], regions);
              return;
            case AST_DISPOSE_REGIONS:
              serveRegionDisposal(received as readonly number[], regions, engine.programs);
              return;
            case AST_FREE_CHUNKS:
              serveChunkFrees(received as readonly number[], engine.programs);
              return;
            default:
              throw new WorkerPoolError(`The in-process SQL workers serve no ${name} control`);
          }
        },
      },
    };
  };
  const workers = Array.from({ length: options.workers }, (_, index) => create(index));
  const serve = (
    task: string,
    input: readonly unknown[],
    worker: InProcessSQLWorker,
  ): WorkerResult<readonly unknown[]> => {
    switch (task) {
      case 'executeSQL':
        return executeSQLWorker(input, worker.programs, arena);
      case 'executeStatement':
        return executeStatementWorker(input, worker.regions, worker.engine, arena);
      case 'renderStatement':
        return renderStatementWorker(input, worker.regions, dialects);
      default:
        throw new WorkerPoolError(`The in-process SQL workers serve no ${task} task`);
    }
  };
  let next = 0;
  const registry: WorkerTaskRegistry = {
    register: (_kind, definition) => ({
      mode: 'worker',
      full: false,
      run: async (input, { signal }) => {
        signal.throwIfAborted();
        const encoded = definition.encode(input);
        try {
          const index = next++ % workers.length;
          const worker = workers[index]!;
          definition.dispatch?.(input, worker.channel);
          const message = encoded.value as readonly unknown[];
          sends.push({ kind: 'task', name: definition.name, worker: index, message: [...message] });
          const output = serve(
            definition.name,
            structuredClone(message, { transfer: [...encoded.transferList] }),
            worker,
          );
          options.served?.(definition.name, output);
          const received = structuredClone(output.value, { transfer: output.transferList });
          return definition.decode(received as never, input);
        } finally {
          encoded.release?.();
        }
      },
    }),
  };
  const end = (index: number): void => {
    const ended = workers[index]!;
    ended.unfollow();
    ended.lifetime.abort();
    workers[index] = create(index);
  };
  return { registry, sends, workers, end };
}
