import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { encodeAST } from '@noemata/clickhouse-sql/ast_encode.ts';
import {
  clickHouseEngineSettings,
  type ClickHouseEngineSettings,
} from '@noemata/clickhouse-sql/engine/clickhouse_engine_settings.ts';
import { CLICKHOUSE_IN_MEMORY_RULES } from '@noemata/clickhouse-sql/in_memory_rules.ts';
import { parse } from '@noemata/clickhouse-sql/parser.ts';
import { CLICKHOUSE_STATEMENT_AST } from '@noemata/clickhouse-sql/statement_ast_dialect.ts';
import { ASTStaleFragmentError, ASTSyncError } from '@noemata/sql/ast/ast_errors.ts';
import { AST_REGIONS_FINGERPRINT } from '@noemata/sql/ast/ast_format.ts';
import { ASTFragment } from '@noemata/sql/ast/ast_fragment.ts';
import type { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import { ASTRegionHolder } from '@noemata/sql/ast/ast_region_holder.ts';
import { ASTRegionSender } from '@noemata/sql/ast/ast_region_sender.ts';
import {
  AST_DISPOSE_REGIONS,
  AST_FREE_CHUNKS,
  AST_SYNC_REGIONS,
} from '@noemata/sql/ast/ast_region_sync.ts';
import { AST_CHUNK_SHIFT, astChunkOf } from '@noemata/sql/ast/ast_words.ts';
import { ASTWriter } from '@noemata/sql/ast/ast_writer.ts';
import type { StatementAST } from '@noemata/sql/ast/statement_ast.ts';
import { appendStatementAST } from '@noemata/sql/ast/statement_ast_codec.ts';
import type { StatementASTDialects } from '@noemata/sql/ast/statement_ast_dialect.ts';
import { countDisposalListeners } from '@noemata/sql/ast/testing/disposal_listeners.ts';
import { heldView } from '@noemata/sql/ast/testing/held_view.ts';
import { createRegionOf } from '@noemata/sql/ast/testing/plain_region.ts';
import { FragmentPrograms } from '@noemata/sql/engine/fragment_programs.ts';
import { collectGarbage } from '@noemata/dev-config/testing/collect_garbage.ts';
import { Table } from '@noemata/table/table.ts';
import type { WorkerChannel } from '@noemata/workers/worker_channel.ts';
import type { InMemoryEngineStatement } from './in_memory_engine.ts';
import { registerStatementTasks } from './register_statement_tasks.ts';
import { inProcessSQLWorkers } from './testing/in_process_sql_workers.ts';
import {
  decodeStatementAnswer,
  serveChunkFrees,
  serveRegionDisposal,
  serveRegionSync,
  serveStatementTask,
  type RegionValues,
  type StatementTaskAnswer,
  type StatementTaskServer,
} from './statement_task.ts';

const FINGERPRINT = 41;
/** A dialect entry that the servers of these tests read no statement with. */
const DIALECTS: StatementASTDialects = {
  clickhouse: {
    fingerprint: FINGERPRINT,
    print: () => ({ sql: '', parameters: {} }),
    reader: () => {
      throw new Error('The servers of these tests plan no statement.');
    },
    settingsKey: () => '',
    settings: () => null,
  },
};

function fragment(region: ASTRegion): ASTFragment {
  return new ASTWriter(region).fragment((writer) => writer.record(8, 0), null);
}

function statement(root: ASTFragment, regions: readonly ASTRegion[] = [root.region]): StatementAST {
  return { root, regions, parameters: [] };
}

/** A statement task of `sent` as a worker receives it, with its statement at index 2. */
function taskOf(sender: ASTRegionSender, sent: StatementAST, fingerprint = FINGERPRINT): unknown[] {
  const message: unknown[] = ['clickhouse', fingerprint];
  const transferList: ArrayBuffer[] = [];
  appendStatementAST(message, transferList, sent, sender, false);
  return structuredClone(message, { transfer: transferList });
}

/** The name of the error the calling thread throws for `answer`, or the answer itself. */
function decoded(answer: StatementTaskAnswer): unknown {
  try {
    decodeStatementAnswer(answer);
    return answer;
  } catch (error) {
    return (error as Error).name;
  }
}

/** The values a worker keeps by region ID, which record the regions they were told to drop. */
function recordingValues() {
  const released: number[] = [];
  const freed: number[][] = [];
  return {
    released,
    freed,
    release: (region: number) => released.push(region),
    freeChunk: (region: number, chunk: number, indexes: number) =>
      freed.push([region, chunk, indexes]),
  };
}

/** A worker's channel that serves each control with `holder` and `values` and records its name. */
function workerChannel<Values extends RegionValues>(holder: ASTRegionHolder, values: Values) {
  const lifetime = new AbortController();
  const posted: string[] = [];
  const channel: WorkerChannel = {
    signal: lifetime.signal,
    post: (name, value, transferList) => {
      posted.push(name);
      const received = structuredClone(value, { transfer: [...transferList] });
      switch (name) {
        case AST_SYNC_REGIONS:
          serveRegionSync(received as unknown[], holder);
          return;
        case AST_DISPOSE_REGIONS:
          serveRegionDisposal(received as number[], holder, values);
          return;
        case AST_FREE_CHUNKS:
          serveChunkFrees(received as number[], values);
          return;
        default:
          throw new Error(`The test channel serves no ${name} control`);
      }
    },
  };
  return { channel, lifetime, posted, values };
}

describe('the region controls', () => {
  it.each([true, false])(
    'drop the plans a worker keeps for a chunk that the owner freed, without a later dispatch (shared %s)',
    async (shared) => {
      using region = createRegionOf(shared, true);
      using sender = new ASTRegionSender();
      const holder = new ASTRegionHolder();
      using programs = new FragmentPrograms<object>();
      const { channel, posted } = workerChannel(holder, programs);
      const root = fragment(region);
      sender.dispatch([region], channel);
      const view = heldView(holder, region)!;
      const plans = new WeakRef(new Map<string, string>());
      const kept = programs.keepStatementPlans(new ASTFragment(view, root.offset), plans.deref()!);
      region.drop(root);
      region.free(astChunkOf(root.offset));
      region.free(astChunkOf(root.offset));
      await collectGarbage();
      expect({ kept, posted, collected: plans.deref() === undefined }).toEqual({
        kept: true,
        posted: [AST_SYNC_REGIONS, AST_FREE_CHUNKS],
        collected: true,
      });
    },
  );

  it('name each freed chunk once, and leave out the chunks of a region disposed before the next dispatch', () => {
    using region = createRegionOf(false, true);
    const disposed = createRegionOf(false, true);
    using sender = new ASTRegionSender();
    const holder = new ASTRegionHolder();
    const { channel, values } = workerChannel(holder, recordingValues());
    const root = fragment(region);
    const gone = fragment(disposed);
    sender.dispatch([region, disposed], channel);
    region.drop(root);
    region.free(astChunkOf(root.offset));
    region.free(astChunkOf(root.offset));
    disposed.drop(gone);
    disposed.free(astChunkOf(gone.offset));
    disposed[Symbol.dispose]();
    sender.dispatch([region], channel);
    sender.dispatch([region], channel);
    expect(values.freed).toEqual([[region.id, astChunkOf(root.offset), 1]]);
  });

  it('bring a holder to the regions of a dispatch, and drop the values of a disposed region once', () => {
    using live = createRegionOf(false, true);
    const disposed = createRegionOf(false, true);
    const sender = new ASTRegionSender();
    const holder = new ASTRegionHolder();
    const { channel, posted, values } = workerChannel(holder, recordingValues());
    fragment(live);
    fragment(disposed);

    sender.dispatch([live, disposed], channel);
    sender.dispatch([live, disposed], channel);
    disposed[Symbol.dispose]();
    expect({
      posted,
      held: [heldView(holder, live) !== null, heldView(holder, disposed) !== null],
      released: values.released,
    }).toEqual({
      posted: [AST_SYNC_REGIONS, AST_DISPOSE_REGIONS],
      held: [true, false],
      released: [disposed.id],
    });
  });

  it('ignore a sync of another format, and throw ASTSyncError for a sync of another state', () => {
    using region = createRegionOf(false, true);
    fragment(region);
    const message: unknown[] = [];
    const recorder: WorkerChannel = {
      signal: new AbortController().signal,
      post: (_name, value) => message.push(...(value as unknown[])),
    };
    new ASTRegionSender().dispatch([region], recorder);
    const holder = new ASTRegionHolder();

    serveRegionSync([AST_REGIONS_FINGERPRINT + 1, ...message.slice(1)], holder);
    const otherFormat = heldView(holder, region);
    serveRegionSync(message, holder);
    const thrown = (serve: () => void) => {
      try {
        serve();
        return null;
      } catch (error) {
        return ASTSyncError.is(error);
      }
    };
    expect({
      otherFormat,
      held: heldView(holder, region) !== null,
      again: thrown(() => serveRegionSync(message, holder)),
      malformed: thrown(() => serveRegionSync([AST_REGIONS_FINGERPRINT, -1], holder)),
    }).toEqual({ otherFormat: null, held: true, again: true, malformed: true });
  });
});

describe('serveStatementTask', () => {
  const RESULT = [0, 'served'];
  /** A server that returns {@link RESULT} and records the results it was told to discard. */
  function server(read: (statement: StatementAST) => void = () => {}) {
    const discarded: unknown[] = [];
    const served: StatementTaskServer<readonly unknown[]> = {
      serve: (received) => {
        read(received);
        return { value: RESULT, transferList: [] };
      },
      discard: (output) => discarded.push(output),
    };
    return { served, discarded };
  }

  it('serves the statement from the views its dispatch brought up to date, and releases its run region when the task ends', () => {
    using kept = createRegionOf(false, true);
    using run = createRegionOf(false, false);
    const sender = new ASTRegionSender();
    const holder = new ASTRegionHolder();
    const { channel } = workerChannel(holder, recordingValues());
    const { served } = server();
    const sent = statement(fragment(run), [run, kept]);
    fragment(kept);
    sender.dispatch(sent.regions, channel);
    let views: readonly ASTRegion[] = [];
    const result = serveStatementTask(taskOf(sender, sent), 2, holder, DIALECTS, {
      ...served,
      serve: (received, dialect, end) => {
        views = received.regions;
        return served.serve(received, dialect, end);
      },
    });

    expect({
      value: result.value,
      // The view of the run's region is disposed after the task, and the view of the kept region stays.
      views: views.map((view) => [view.kept, view.disposed]),
    }).toEqual({
      value: RESULT,
      views: [
        [false, true],
        [true, false],
      ],
    });
  });

  it('answers a task whose kept region the holder lacks or holds in an earlier state with ASTSyncError', () => {
    using region = createRegionOf(false, true);
    const sender = new ASTRegionSender();
    const holder = new ASTRegionHolder();
    const { channel } = workerChannel(holder, recordingValues());
    const first = statement(fragment(region));
    const lacking = serveStatementTask(taskOf(sender, first), 2, holder, DIALECTS, server().served);
    sender.dispatch(first.regions, channel);
    const current = taskOf(sender, first);
    const later = statement(fragment(region));
    const behind = serveStatementTask(taskOf(sender, later), 2, holder, DIALECTS, server().served);
    const read = serveStatementTask(current, 2, holder, DIALECTS, server().served);

    expect({
      lacking: decoded(lacking.value),
      behind: decoded(behind.value),
      read: decoded(read.value),
    }).toEqual({ lacking: 'ASTSyncError', behind: 'ASTSyncError', read: RESULT });
  });

  it('discards the result and answers stale when the region frees the root while the statement is read', () => {
    using region = createRegionOf(true, true);
    const sender = new ASTRegionSender();
    const holder = new ASTRegionHolder();
    const sent = statement(fragment(region));
    sender.dispatch(sent.regions, workerChannel(holder, recordingValues()).channel);
    const { served, discarded } = server(() => region.free(0));

    const answer = serveStatementTask(taskOf(sender, sent), 2, holder, DIALECTS, served).value;
    expect({
      answer: decoded(answer),
      discarded,
      error: new ASTStaleFragmentError(0).name,
    }).toEqual({
      answer: 'ASTStaleFragmentError',
      discarded: [RESULT],
      error: 'ASTStaleFragmentError',
    });
  });

  it('answers a task of another fingerprint before it reads a region, and throws an error that is no AST error', () => {
    using run = createRegionOf(false, false);
    const sender = new ASTRegionSender();
    const holder = new ASTRegionHolder();
    const sent = statement(fragment(run));
    let views: readonly ASTRegion[] = [];
    const failing: StatementTaskServer<readonly unknown[]> = {
      serve: (received) => {
        views = received.regions;
        throw new RangeError('of the task kind');
      },
      discard: () => {},
    };

    const mismatch = serveStatementTask(
      taskOf(sender, sent, FINGERPRINT + 1),
      2,
      holder,
      DIALECTS,
      failing,
    ).value;
    const before = views.length;
    expect(() => serveStatementTask(taskOf(sender, sent), 2, holder, DIALECTS, failing)).toThrow(
      RangeError,
    );
    expect({
      mismatch: decoded(mismatch),
      before,
      released: views.map((view) => view.disposed),
    }).toEqual({ mismatch: 'ASTFormatMismatchError', before: 0, released: [true] });
  });
});

const CLICKHOUSE = { clickhouse: CLICKHOUSE_STATEMENT_AST };
const RULES = { clickhouse: CLICKHOUSE_IN_MEMORY_RULES };
const settings = clickHouseEngineSettings({
  join_default_strictness: 'ALL',
  join_use_nulls: 0,
  count_distinct_implementation: 'uniqExact',
});
const ROWS = new Map([['t', Table.fromArrays({ id: [1, 2, 3] })]]);

/** The statement of `sql`, written into `region`. */
function statementOf(
  region: ASTRegion,
  sql: string,
): InMemoryEngineStatement<ClickHouseEngineSettings> {
  const root = encodeAST(new ASTWriter(region), parse(sql));
  return { ast: statement(root), settings };
}

/** Writes statements into `region` until it adds a chunk. */
function grow(region: ASTRegion): void {
  const chunks = region.indexCount;
  for (let index = 0; region.indexCount === chunks; index++) {
    statementOf(region, `SELECT id, ${index} AS column_${index} FROM t`);
  }
}

/**
 * The engine of ClickHouse statements over `workers` in-process SQL workers,
 * which plan and run every statement, for a pool that ends with `signal`.
 */
function workerEngine(workers: number, signal: AbortSignal) {
  const pool = inProcessSQLWorkers({
    workers,
    dialects: CLICKHOUSE,
    rules: RULES,
    arena: null,
    served: null,
    signal,
  });
  const engine = registerStatementTasks(pool.registry, {
    filename: new URL('file:///sql_worker.ts'),
    dialects: CLICKHOUSE,
    arena: null,
    rules: RULES,
    signal,
  }).engine({ name: 'clickhouse', dialect: CLICKHOUSE_STATEMENT_AST, inlineBelowCells: 0 });
  return {
    ...pool,
    run: (sent: InMemoryEngineStatement<ClickHouseEngineSettings>) =>
      engine.execute(sent, ROWS, { signal, lifetime: null, resultSize: null }).run(),
  };
}

/** Whether the words of every chunk of the view `view` equal those of `region`. */
function sameWords(view: ASTRegion, region: ASTRegion): boolean {
  for (let index = 0; index < region.indexCount; index++) {
    const owned = region.chunkAt(index << AST_CHUNK_SHIFT);
    if (owned.index !== index) {
      continue;
    }
    const copy = view.chunkAt(index << AST_CHUNK_SHIFT).words;
    const { words, used, strings } = owned;
    const directory = words.length - strings;
    for (let at = 0; at < words.length; at++) {
      if ((at < used || at >= directory) && copy[at] !== words[at]) {
        return false;
      }
    }
  }
  return true;
}

describe.each([
  { workers: 1, shared: true },
  { workers: 3, shared: true },
  { workers: 1, shared: false },
  { workers: 3, shared: false },
] as const)('statements over $workers workers, shared: $shared', ({ workers, shared }) => {
  /** The owner's state of `region` as a worker that holds it in that state compares it. */
  const stateOf = (region: ASTRegion): string =>
    shared
      ? String(region.indexCount)
      : `${region.indexCount} ${region.freePoint} ${region.writePoint}`;

  it('sends each statement as one task after at most one control, and drops a disposed region in every worker that held it', async () => {
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    const pool = workerEngine(workers, lifetime.signal);
    using a = createRegionOf(shared, true);
    const b = createRegionOf(shared, true);
    /** What each worker holds by region ID, as the owner's state when it received the region. */
    const model = Array.from({ length: workers }, () => new Map<number, string>());
    let runs = 0;
    const step = async (sent: InMemoryEngineStatement<ClickHouseEngineSettings>) => {
      await pool.run(sent);
      runs++;
      const records = pool.sends.splice(0);
      const tasks = records.filter(({ kind }) => kind === 'task');
      const worker = tasks[0]!.worker;
      const kept = sent.ast.regions.filter((region) => region.kept);
      const lacked = kept.some((region) => model[worker]!.get(region.id) !== stateOf(region));
      for (const region of kept) {
        model[worker]!.set(region.id, stateOf(region));
      }
      const holder = pool.workers[worker]!.regions;
      return {
        tasks: tasks.length,
        controls: records.filter(({ kind }) => kind === 'control').map(({ name }) => name),
        lacked,
        // The serving worker holds each kept region of the statement as the owner has it.
        asOwner: kept.every((region) => {
          // A view in the owner's state (`heldView`) has the owner's three points.
          const view = heldView(holder, region);
          return view !== null && view.indexCount === region.indexCount && sameWords(view, region);
        }),
      };
    };

    const first = statementOf(a, 'SELECT id FROM t');
    const other = statementOf(b, 'SELECT id FROM t WHERE id > 1');
    const script: (() => InMemoryEngineStatement<ClickHouseEngineSettings>)[] = [
      () => first,
      () => other,
      () => first,
      () => statementOf(a, 'SELECT id + 1 AS next FROM t'),
      () => first,
      () => {
        grow(a);
        return statementOf(a, 'SELECT id FROM t WHERE id < 3');
      },
      () => other,
      () => first,
      () => other,
      () => first,
    ];
    const steps = [];
    for (const next of script) {
      steps.push(await step(next()));
    }
    expect(steps).toEqual(
      steps.map(({ lacked }) => ({
        tasks: 1,
        controls: lacked ? [AST_SYNC_REGIONS] : [],
        lacked,
        asOwner: true,
      })),
    );
    expect(runs).toBe(script.length);

    const holders = model.flatMap((held, index) => (held.has(b.id) ? [index] : []));
    const released = pool.workers.map((worker) => vi.spyOn(worker.engine.programs, 'release'));
    b[Symbol.dispose]();
    expect({
      controls: pool.sends
        .splice(0)
        .map(({ kind, name, worker, message }) => ({ kind, name, worker, message })),
      held: pool.workers.map((worker) => heldView(worker.regions, b)),
      released: released.map((spy) => spy.mock.calls),
    }).toEqual({
      controls: holders.map((worker) => ({
        kind: 'control',
        name: AST_DISPOSE_REGIONS,
        worker,
        message: [b.id],
      })),
      held: pool.workers.map(() => null),
      released: pool.workers.map((_, index) => (holders.includes(index) ? [[b.id]] : [])),
    });

    // The next run goes to this worker, which ends and is replaced by one without regions.
    const ending = runs % workers;
    const ended = vi.spyOn(pool.workers[ending]!.channel, 'post');
    pool.end(ending);
    await pool.run(first);
    const [control, task] = pool.sends.splice(0);
    a[Symbol.dispose]();
    expect({
      control: { kind: control!.kind, name: control!.name, worker: control!.worker },
      // A sync made for a worker without the region starts from zeroes.
      from: control!.message.slice(8, shared ? 9 : 11),
      task: { kind: task!.kind, worker: task!.worker },
      ended: ended.mock.calls.length,
    }).toEqual({
      control: { kind: 'control', name: AST_SYNC_REGIONS, worker: ending },
      from: shared ? [0] : [0, 0, 0],
      task: { kind: 'task', worker: ending },
      ended: 0,
    });
  });

  it('aborts every channel and leaves the sender no record and no listener on a region once the pool ends', async () => {
    const lifetime = new AbortController();
    const pool = workerEngine(workers, lifetime.signal);
    // The sender's listeners on each channel's signal, and how many of them ran.
    const listeners = pool.workers.map(({ channel }) => {
      const counts = { added: 0, called: 0 };
      const { signal } = channel;
      const add = signal.addEventListener.bind(signal);
      signal.addEventListener = (
        type: string,
        listener: EventListenerOrEventListenerObject | null,
        options?: AddEventListenerOptions | boolean,
      ) => {
        counts.added++;
        add(
          type,
          () => {
            counts.called++;
            (listener as () => void)();
          },
          options,
        );
      };
      return counts;
    });
    const region = createRegionOf(shared, true);
    const regionListeners = countDisposalListeners(region);
    const sent = statementOf(region, 'SELECT id FROM t');
    for (let index = 0; index < workers; index++) {
      await pool.run(sent);
    }
    const followed = listeners.map((counts) => ({ ...counts }));
    lifetime.abort();
    const sends = pool.sends.length;
    region[Symbol.dispose]();
    expect({
      followed,
      // The sender dropped each worker's record in its listener on the aborted channel.
      listeners,
      aborted: pool.workers.map(({ channel }) => channel.signal.aborted),
      regionListeners,
      posted: pool.sends.length - sends,
    }).toEqual({
      followed: listeners.map(() => ({ added: 1, called: 0 })),
      listeners: listeners.map(() => ({ added: 1, called: 1 })),
      aborted: pool.workers.map(() => true),
      regionListeners: { added: 1, removed: 1, called: 0 },
      posted: 0,
    });
  });

  it('drops the plans that a worker keeps for a statement whose chunk the owner freed, without another task', async () => {
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    const pool = workerEngine(workers, lifetime.signal);
    using region = createRegionOf(shared, true);
    const sent = statementOf(region, 'SELECT id FROM t WHERE id > 1');
    await pool.run(sent);
    const { worker } = pool.sends.splice(0).find(({ kind }) => kind === 'task')!;
    const { regions, engine } = pool.workers[worker]!;
    const view = heldView(regions, region)!;
    const plans = new WeakRef(
      engine.programs.statementPlans(new ASTFragment(view, sent.ast.root.offset))!,
    );

    region.drop(sent.ast.root);
    region.free(astChunkOf(sent.ast.root.offset));
    await collectGarbage();
    expect({
      sends: pool.sends.map(({ kind, name, worker, message }) => ({ kind, name, worker, message })),
      collected: plans.deref() === undefined,
    }).toEqual({
      sends: [
        {
          kind: 'control',
          name: AST_FREE_CHUNKS,
          worker,
          message: [region.id, astChunkOf(sent.ast.root.offset), 1],
        },
      ],
      collected: true,
    });
  });
});
