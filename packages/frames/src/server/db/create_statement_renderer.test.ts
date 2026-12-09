import { afterEach, describe, expect, it } from 'vitest';
import { encodeAST } from '@noemata/clickhouse-sql/ast_encode.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { CLICKHOUSE_IN_MEMORY_RULES } from '@noemata/clickhouse-sql/in_memory_rules.ts';
import { parse } from '@noemata/clickhouse-sql/parser.ts';
import { printAST } from '@noemata/clickhouse-sql/print_ast.ts';
import { CLICKHOUSE_STATEMENT_AST } from '@noemata/clickhouse-sql/statement_ast_dialect.ts';
import {
  ASTFormatMismatchError,
  ASTRegionDisposedError,
  ASTStaleFragmentError,
  UnknownASTRegionError,
} from '@noemata/sql/ast/ast_errors.ts';
import type { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import { createRegionOf } from '@noemata/sql/ast/testing/plain_region.ts';
import { astChunkOf } from '@noemata/sql/ast/ast_words.ts';
import { ASTWriter } from '@noemata/sql/ast/ast_writer.ts';
import { boundStatementAST } from '@noemata/sql/testing/bound_statement_ast.ts';
import type { StatementAST } from '@noemata/sql/ast/statement_ast.ts';
import type { StatementASTDialects } from '@noemata/sql/ast/statement_ast_dialect.ts';
import { isAbortError } from '@noemata/std/abort.ts';
import { nativeWorkerBackend } from '@noemata/workers/native_worker_backend.ts';
import { WorkerPoolError } from '@noemata/workers/worker_pool_error.ts';
import { WorkerPoolManager } from '@noemata/workers/worker_pool_manager.ts';
import { q } from '@noemata/sql/query_node.ts';
import { registerStatementTasks } from '../../shared/db/register_statement_tasks.ts';
import { recordingRegistry } from './testing/recording_registry.ts';

const filename = new URL('./sql_worker.ts', import.meta.url);
const DIALECTS = { clickhouse: CLICKHOUSE_STATEMENT_AST };
const RULES = { clickhouse: CLICKHOUSE_IN_MEMORY_RULES };
/** What the dialect printer returns for `statement`, without the positions of its names, which a worker render does not report. */
function printed(
  statement: Parameters<typeof printAST>[0],
  options: Parameters<typeof printAST>[1],
) {
  const { positions: _positions, ...text } = printAST(statement, options);
  return text;
}

const lifetimes: AbortController[] = [];
const pools: WorkerPoolManager[] = [];

afterEach(async () => {
  for (const lifetime of lifetimes.splice(0)) {
    lifetime.abort();
  }
  await Promise.all(pools.splice(0).map((pool) => pool.destroy()));
});

/**
 * A renderer over a pool of `threads` SQL workers, or on the calling thread
 * for `0`, and each send that the pool encoded since the last call of
 * `sends`: the task and what it carried of its kept regions.
 */
function renderer(threads: number, dialects: StatementASTDialects = DIALECTS) {
  const lifetime = new AbortController();
  const pool = new WorkerPoolManager(
    { enabled: threads > 0, kinds: { sql: { max_threads: Math.max(threads, 1) } } },
    { backend: nativeWorkerBackend, signal: lifetime.signal, resources: () => null },
  );
  lifetimes.push(lifetime);
  pools.push(pool);
  const { registry, sent } = recordingRegistry(pool);
  const register = () =>
    registerStatementTasks(registry, {
      filename,
      dialects,
      arena: null,
      rules: RULES,
      signal: lifetime.signal,
    });
  const { render } = register();
  return {
    render: (statement: StatementAST, pretty = false, signal = lifetime.signal) =>
      render(statement, { dialect: 'clickhouse', pretty, signal }),
    register,
    sends: () => sent.splice(0).map(({ name }) => name),
  };
}

/** The statement of `sql` written into `region`, with `values` for its named parameters. */
function statement(
  region: ASTRegion,
  sql: string,
  values: Record<string, unknown> = {},
): StatementAST {
  return boundStatementAST(encodeAST(new ASTWriter(region), parse(sql)), region, [region], values);
}

/** Writes statements into `region` until it adds a chunk. */
function grow(region: ASTRegion): void {
  const chunks = region.indexCount;
  const writer = new ASTWriter(region);
  for (let index = 0; region.indexCount === chunks; index++) {
    encodeAST(writer, parse(`SELECT column_${index} FROM filler_${index}`));
  }
}

const FILTERED = 'SELECT name, {label:String} AS label FROM events WHERE id > {least:UInt32}';
const VALUES = { label: 'checkout', least: 7 };
/** The control that brings a worker's kept regions up to date, and the render after it. */
const SYNCED = ['syncRegions', 'renderStatement'];
const RENDERED = ['renderStatement'];

describe.each([
  ['shared', true],
  ['plain', false],
] as const)('rendering in a worker from %s regions', (_mode, shared) => {
  it('renders a statement that a worker without the region receives, and later statements from the region it holds', async () => {
    using region = createRegionOf(shared, true);
    const { render, sends } = renderer(1);
    const first = statement(region, FILTERED, VALUES);

    expect({ printed: await render(first), sends: sends() }).toEqual({
      printed: printed(first, { pretty: false }),
      sends: SYNCED,
    });
    expect({ printed: await render(first, true), sends: sends() }).toEqual({
      printed: printed(first, { pretty: true }),
      sends: RENDERED,
    });
    expect((await render(first)).parameters).toEqual({ qp0: VALUES.label, qp1: VALUES.least });
  });

  it('renders a fragment that the owner appended to a chunk the worker holds', async () => {
    using region = createRegionOf(shared, true);
    const { render, sends } = renderer(1);
    await render(statement(region, 'SELECT 1'));
    sends();
    const appended = statement(region, 'SELECT toStartOfHour(time) AS hour FROM later');

    expect({
      chunks: region.indexCount,
      printed: (await render(appended)).sql,
      sends: sends(),
    }).toEqual({
      chunks: 1,
      printed: 'SELECT toStartOfHour(time) AS hour FROM later',
      // A worker reads the appended words of a shared chunk in place.
      sends: shared ? RENDERED : SYNCED,
    });
  });

  it('renders a fragment of a chunk that the region added', async () => {
    using region = createRegionOf(shared, true);
    const { render, sends } = renderer(1);
    await render(statement(region, 'SELECT 1'));
    sends();
    grow(region);
    const added = statement(region, 'SELECT added FROM grown');

    expect({ printed: (await render(added)).sql, sends: sends() }).toEqual({
      printed: 'SELECT added FROM grown',
      sends: SYNCED,
    });
  });

  it('refuses a statement whose chunk the region freed, and renders the fragment written into the chunk', async () => {
    using region = createRegionOf(shared, true);
    const { render, sends } = renderer(1);
    const freed = statement(region, 'SELECT before FROM freed');
    await render(freed);
    sends();
    region.free(astChunkOf(freed.root.offset));
    const rewritten = statement(region, 'SELECT after_free FROM reused');

    await expect(render(freed)).rejects.toSatisfy(ASTStaleFragmentError.is);
    expect({
      sameChunk: astChunkOf(rewritten.root.offset) === astChunkOf(freed.root.offset),
      staleSends: sends(),
      printed: (await render(rewritten)).sql,
      sends: sends(),
    }).toEqual({
      sameChunk: true,
      // The worker drops what it keeps for the freed chunk, and its copy of a plain chunk takes
      // the new generation before the worker compares it.
      staleSends: ['freeChunks', ...(shared ? RENDERED : SYNCED)],
      printed: 'SELECT after_free FROM reused',
      sends: RENDERED,
    });
  });

  it('renders a statement while the region frees another chunk', async () => {
    using region = createRegionOf(shared, true);
    const { render } = renderer(1);
    const other = statement(region, 'SELECT other FROM dropped');
    grow(region);
    const rendered = statement(region, 'SELECT rendered FROM kept_chunk');
    await render(rendered);

    const pending = render(rendered);
    region.free(astChunkOf(other.root.offset));
    expect({
      chunks: [astChunkOf(other.root.offset), astChunkOf(rendered.root.offset)],
      printed: (await pending).sql,
      again: (await render(rendered)).sql,
    }).toEqual({
      chunks: [0, 1],
      printed: 'SELECT rendered FROM kept_chunk',
      again: 'SELECT rendered FROM kept_chunk',
    });
  });

  it('tells the worker of a disposed region in a control at the disposal, and refuses a statement of the region', async () => {
    using kept = createRegionOf(shared, true);
    const disposed = createRegionOf(shared, true);
    const { render, sends } = renderer(1);
    const survivor = statement(kept, 'SELECT survivor');
    const gone = statement(disposed, 'SELECT gone');
    await render(survivor);
    await render(gone);
    sends();
    disposed[Symbol.dispose]();
    const disposal = sends();

    await expect(render(gone)).rejects.toSatisfy(ASTRegionDisposedError.is);
    expect({ disposal, printed: (await render(survivor)).sql, sends: sends() }).toEqual({
      disposal: ['disposeRegions'],
      printed: 'SELECT survivor',
      sends: RENDERED,
    });
    expect({ printed: (await render(survivor)).sql, sends: sends() }).toEqual({
      printed: 'SELECT survivor',
      sends: RENDERED,
    });
  });

  it('renders a statement of a run region that references a kept fragment, with one task', async () => {
    using kept = createRegionOf(shared, true);
    const { render, sends } = renderer(1);
    const body = statement(kept, FILTERED, VALUES);
    await render(body);
    sends();

    using run = createRegionOf(shared, false);
    for (const sql of ['SELECT 1 AS first_run', 'SELECT 2 AS second_run']) {
      run.reset();
      const own = statement(run, sql);
      const reference: StatementAST = {
        root: new ASTWriter(run).fragment((writer) => writer.reference(body.root), null),
        regions: [run, kept],
        parameters: body.parameters,
      };
      expect({
        own: (await render(own)).sql,
        reference: await render(reference),
        sends: sends(),
      }).toEqual({
        own: sql,
        reference: printed(body, { pretty: false }),
        sends: [...RENDERED, ...RENDERED],
      });
    }
  });

  it('rejects with the error of the reader when a statement does not list a region it references', async () => {
    using kept = createRegionOf(shared, true);
    using run = createRegionOf(shared, false);
    const { render } = renderer(1);
    const body = statement(kept, 'SELECT 1');
    const unlisted: StatementAST = {
      root: new ASTWriter(run).fragment((writer) => writer.reference(body.root), null),
      regions: [run],
      parameters: [],
    };

    const error: unknown = await render(unlisted).catch((caught: unknown) => caught);
    expect({
      typed: UnknownASTRegionError.is(error),
      region: UnknownASTRegionError.is(error) ? error.region : null,
      again: (await render(body)).sql,
    }).toEqual({ typed: true, region: kept.id, again: 'SELECT 1' });
  });

  it('rejects an aborted render with the abort error when the region frees the statement after the abort', async () => {
    using kept = createRegionOf(shared, true);
    using run = createRegionOf(shared, false);
    const { render } = renderer(1);
    const ofKept = statement(kept, 'SELECT of_kept');
    const ofRun = statement(run, 'SELECT of_run');
    await render(ofKept);

    const first = new AbortController();
    const second = new AbortController();
    const pendingRun = render(ofRun, false, first.signal);
    first.abort();
    run.reset();
    const runError: unknown = await pendingRun.catch((caught: unknown) => caught);
    const pendingKept = render(ofKept, false, second.signal);
    second.abort();
    kept.free(astChunkOf(ofKept.root.offset));
    const keptError: unknown = await pendingKept.catch((caught: unknown) => caught);

    const later = statement(kept, 'SELECT later');
    expect({
      run: isAbortError(runError),
      kept: isAbortError(keptError),
      later: (await render(later)).sql,
    }).toEqual({ run: true, kept: true, later: 'SELECT later' });
  });

  it('renders the values of literal slots that the printer writes into the text', async () => {
    using run = createRegionOf(shared, false);
    const { render } = renderer(1);
    const u = q.uncached;
    const template = q.template(
      { scale: 'number', label: 'string', flag: 'bool' },
      ({ scale, label, flag }, tq) =>
        tq.call('f', [tq.binary(tq.ident('a'), { multiply: {} }, scale), label, flag]),
    );
    const node = u.select({
      items: [
        u.selectItem(
          template.bind({ scale: u.number('5.5'), label: u.string("it's"), flag: u.bool(true) }),
        ),
        u.selectItem(u.syntax.expression('{least:UInt32}')),
      ],
      from: u.ident('t'),
    });
    using composed = clickhouseDialect.ast(node, {
      region: run,
      levels: false,
      parameters: { least: 7 },
      interning: q.process,
    });
    const sent = composed.statement;
    expect(await render(sent)).toEqual(printed(sent, { pretty: false }));
  });

  it('renders concurrent statements on two workers that each start without the region', async () => {
    using region = createRegionOf(shared, true);
    const { render } = renderer(2);
    const statements = Array.from({ length: 24 }, (_, index) =>
      statement(region, `SELECT column_${index} FROM table_${index}`),
    );

    const printed = await Promise.all(statements.map((entry) => render(entry)));
    expect(printed.map((entry) => entry.sql)).toEqual(
      statements.map((_, index) => `SELECT column_${index} FROM table_${index}`),
    );
  });
});

describe('rendering on the calling thread', () => {
  it('prints from the caller regions without encoding a task', async () => {
    using region = createRegionOf(false, true);
    const { render, sends } = renderer(0);
    const sent = statement(region, FILTERED, VALUES);

    expect({ printed: await render(sent), sends: sends() }).toEqual({
      printed: printAST(sent, { pretty: false }),
      sends: [],
    });
  });

  it('refuses a statement whose chunk the region freed, and one whose region is disposed', async () => {
    using region = createRegionOf(false, true);
    const disposed = createRegionOf(false, true);
    const { render } = renderer(0);
    const freed = statement(region, 'SELECT before FROM freed');
    const gone = statement(disposed, 'SELECT gone');
    region.free(astChunkOf(freed.root.offset));
    disposed[Symbol.dispose]();

    await expect(render(freed)).rejects.toSatisfy(ASTStaleFragmentError.is);
    await expect(render(gone)).rejects.toSatisfy(ASTRegionDisposedError.is);
  });

  it('rejects an aborted render with the abort error when the region is reset after the abort', async () => {
    using run = createRegionOf(false, false);
    const { render } = renderer(0);
    const controller = new AbortController();
    const pending = render(statement(run, 'SELECT 1'), false, controller.signal);
    controller.abort();
    run.reset();

    await expect(pending).rejects.toSatisfy(isAbortError);
  });
});

it('refuses a worker whose format fingerprint differs from the calling thread', async () => {
  using region = createRegionOf(true, true);
  const { render } = renderer(1, {
    clickhouse: { ...CLICKHOUSE_STATEMENT_AST, fingerprint: 1 },
  });

  const error: unknown = await render(statement(region, 'SELECT 1')).catch(
    (caught: unknown) => caught,
  );
  expect({
    typed: ASTFormatMismatchError.is(error),
    dialect: ASTFormatMismatchError.is(error) ? error.dialect : null,
  }).toEqual({ typed: true, dialect: 'clickhouse' });
});

it.each([
  ['an enabled pool', 1],
  ['a disabled pool', 0],
])('refuses a second registration of the statement tasks for %s', (_name, threads) => {
  const { register } = renderer(threads);
  let thrown: unknown;
  try {
    register();
  } catch (error) {
    thrown = error;
  }
  expect({ typed: WorkerPoolError.is(thrown), message: String(thrown) }).toEqual({
    typed: true,
    message: expect.stringContaining('already registered') as unknown,
  });
});
