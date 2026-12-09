import { beforeEach, describe, expect, test } from 'vitest';
import { config as rxjsConfig } from 'rxjs';
import { context, trace } from '@opentelemetry/api';
import { logs } from '@opentelemetry/api-logs';
import { tableFromArrays, tableToIPC } from '@uwdata/flechette';
import { ATTR_DB_QUERY_TEXT, ATTR_DB_SYSTEM_NAME } from '@noemata/telemetry/semconv';
import { dbLogComment, STATEMENT_IDENTITY_FIELDS, withActiveSpan } from '@noemata/telemetry';
import { initServerTelemetry } from '@noemata/telemetry/server';
import { Table } from '@noemata/table/table.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { PageDefinition } from '@noemata/frames-schema/document/page_definition.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { isPromise } from '@noemata/std/is_promise.ts';
import { createMockDBEngine } from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import type { DBEngine } from '../db/db_engine.ts';
import { createBlockRegistry } from '../blocks/registry/create_block_registry.ts';
import { createExpressionRegistry } from '../blocks/registry/create_expression_registry.ts';
import type { Registry } from '../blocks/runtime/registry.ts';
import { createMemoryStateEnvironment } from '../blocks/runtime/state/memory_state_environment.ts';
import { UNATTRIBUTED_ID } from '../debug/build_frame_run_telemetry.ts';
import type { Snapshot } from '../blocks/runtime/snapshot.ts';
import type { FrameStore } from '../store/frame_store.ts';
import { FrameNotFoundError } from '../store/frame_store_errors.ts';
import { createMemoryFrameStore } from '../testing/frame_fixture.ts';
import { createMockCommandRunner } from '../commands/testing/mock_command_runner.ts';
import { buildRenderState } from './build_render_state.ts';
import { resolveRunTarget } from './resolve_run_target.ts';
import { runFrame } from './run_frame.ts';

// Runs under the default (node) vitest environment — the headless target of
// live testing. Exercises the runner's orchestration against a mock
// DBEngine: clean render, state-environment injection, runtime-error
// collection, and the never-settles timeout path.

// Uses the real SQL parser (no wasm stub) so `@expr/query` compiles
// `SELECT …` and reaches the mock engine's `query` — the path exercised by the
// error / hang cases below.

/** Every `text` prop in the rendered snapshot tree, in traversal order. */
function collectTexts(snapshot: Snapshot): string[] {
  const found: string[] = [];
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== 'object') {
      return;
    }
    const text = (value as { props?: { text?: unknown } }).props?.text;
    if (typeof text === 'string') {
      found.push(text);
      return;
    }
    for (const nested of Object.values(value)) {
      visit(nested);
    }
  };
  visit(snapshot.root);
  return found;
}

/** Find the first `text` prop anywhere in the rendered snapshot tree. */
function findText(snapshot: Snapshot): string | undefined {
  return collectTexts(snapshot)[0];
}

/**
 * A read-only {@link FrameStore} over one frame and, when the test renders
 * something, the page beside it — the two files a route resolves through.
 */
async function frameStoreWith(
  id: string,
  definition: FrameDefinition,
  page?: PageDefinition['page'],
  routes?: PageDefinition['routes'],
): Promise<FrameStore> {
  const files = new Map<string, string>([[`@frames/${id}.frame.json`, JSON.stringify(definition)]]);
  if (page !== undefined) {
    files.set(`@frames/${id}.page.json`, JSON.stringify({ title: id, routes, page }));
  }
  return await createMemoryFrameStore(Object.fromEntries(files));
}

/** A page that binds a query into context and renders a stat reading it. */
function queryStatPage(): PageDefinition['page'] {
  return {
    '@block/context': {
      extend: { rows: { '@expr/query': 'SELECT 1 AS n' } },
      block: { '@block/stat': { title: 's', value: { '@expr/get': 'rows' } } },
    },
  } as PageDefinition['page'];
}

/** A page whose query `from` resolves (synchronously) to a string, not a table. */
function inlineFromNumberPage(): PageDefinition['page'] {
  return {
    '@block/context': {
      extend: { spans: { '@expr/literal': 42 } },
      block: {
        '@block/context': {
          extend: {
            rows: {
              '@expr/query': { from: { '@expr/get': 'spans' }, select: { as: { n: 'count(*)' } } },
            },
          },
          block: { '@block/stat': { title: 's', value: { '@expr/get': 'rows' } } },
        },
      },
    },
  } as PageDefinition['page'];
}

/**
 * A page that binds a `@expr/url_state` into context under `contextKey`, then
 * runs a nested query substituting `{<contextKey>:String}`. When `contextKey`
 * spells a SQL keyword (e.g. `by`), the substitution name is that keyword too.
 */
function urlStateParamPage(contextKey: string): PageDefinition['page'] {
  return {
    '@block/context': {
      extend: {
        [contextKey]: {
          '@expr/url_state': { key: contextKey, schema: { type: 'string' }, defaults: 'By kind' },
        },
      },
      block: {
        '@block/context': {
          extend: { rows: { '@expr/query': `SELECT {${contextKey}:String} AS x` } },
          block: { '@block/stat': { title: 's', value: { '@expr/get': 'rows' } } },
        },
      },
    },
  } as PageDefinition['page'];
}

/**
 * Records types whose `get` returns a pending load outside `preload`.
 */
function recordRenderLoads<T>(registry: Registry<T>): string[] {
  const loads: string[] = [];
  const get = registry.get.bind(registry);
  const preload = registry.preload.bind(registry);
  let preloading = false;
  registry.get = (type) => {
    const result = get(type);
    if (!preloading && isPromise(result)) {
      loads.push(type);
    }
    return result;
  };
  // `preload` calls `get` before its first `await`.
  registry.preload = (types) => {
    preloading = true;
    try {
      return preload(types);
    } finally {
      preloading = false;
    }
  };
  return loads;
}

describe('runFrame', () => {
  beforeEach(async () => {
    // `runFrame` attaches its capture to whatever providers are registered — it
    // registers none itself. Another file in this worker may own the OTel
    // globals (first-write-wins), so clear them and install recording-only
    // providers of our own (no collector configured ⇒ nothing is exported).
    trace.disable();
    logs.disable();
    context.disable();
    await initServerTelemetry({});
  });

  test('settles a simple page with no errors', async () => {
    const definition: FrameDefinition = { view: { tables: {} } };
    const result = await runFrame({
      roundTimerange: false,
      triggers: false,
      commands: createMockCommandRunner(),
      frameStore: await frameStoreWith('demo', definition, { '@block/text': { text: 'hello' } }),
      dbEngine: createMockDBEngine(),
      routeId: 'demo',
    });

    expect(result.settled).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.unhandledErrors).toEqual([]);
    expect(result.pendingNodes).toEqual([]);
  });

  test('renders against the injected state environment', async () => {
    const definition: FrameDefinition = { view: { tables: {} } };
    const result = await runFrame({
      roundTimerange: false,
      triggers: false,
      commands: createMockCommandRunner(),
      frameStore: await frameStoreWith('demo', definition, {
        '@block/text': {
          text: {
            '@expr/url_state': { key: 'theme', schema: { type: 'string' }, defaults: 'light' },
          },
        },
      } as PageDefinition['page']),
      dbEngine: createMockDBEngine(),
      routeId: 'demo',
      stateEnvironment: createMemoryStateEnvironment({ url: { theme: 'dark' } }),
    });

    expect(result.settled).toBe(true);
    expect(result.errors).toEqual([]);
    expect(findText(result.snapshot)).toBe('dark');
  });

  test('preloads lazy modules used by the page before rendering', async () => {
    const reducer = createBlockRegistry();
    const compiler = createExpressionRegistry();
    const loads = { reducer: recordRenderLoads(reducer), compiler: recordRenderLoads(compiler) };
    // `@block/frame`, `@block/md`, `@block/stat`, and `@block/crosshair` (which
    // `@block/page` emits) load lazily; `@block/stat` emits the lazy `@block/plot`.
    const page = {
      '@block/page': {
        title: 'Lazy',
        '@block/column': {
          items: [{ '@block/md': { text: '# hello' } }, queryStatPage()],
        },
      },
    } as PageDefinition['page'];
    const result = await runFrame({
      roundTimerange: false,
      triggers: false,
      commands: createMockCommandRunner(),
      frameStore: await frameStoreWith('demo', { view: { tables: {} } }, page),
      dbEngine: createMockDBEngine({
        query: async () => Table.fromArrow(tableFromArrays({ n: [1] })),
      }),
      routeId: 'demo',
      registries: { reducer, compiler },
    });

    expect({ settled: result.settled, errors: result.errors, loads }).toEqual({
      settled: true,
      errors: [],
      loads: { reducer: [], compiler: [] },
    });
  });

  test('returns run telemetry with attributed queries', async () => {
    // Mimic the real DB client: a span per execution, stamped with the
    // system name; `noemata.node.id` arrives via the ambient node context
    // the capture's processor stamps.
    const dbEngine: DBEngine = createMockDBEngine({
      query: async () => {
        const span = trace.getTracer('mock-db').startSpan('SELECT');
        span.setAttribute(ATTR_DB_SYSTEM_NAME, 'clickhouse');
        span.setAttribute(ATTR_DB_QUERY_TEXT, 'SELECT 1 AS n');
        span.end();
        return Table.fromArrow(tableFromArrays({ n: [1] }));
      },
    });
    const result = await runFrame({
      roundTimerange: false,
      triggers: false,
      commands: createMockCommandRunner(),
      frameStore: await frameStoreWith('demo', { view: { tables: {} } }, queryStatPage()),
      dbEngine,
      routeId: 'demo',
    });

    expect(result.settled).toBe(true);
    const queries = result.telemetry.inspectables.flatMap((entry) => entry.queries);
    expect(queries.length).toBeGreaterThanOrEqual(1);
    expect(queries[0].compiledSQL).toBe('SELECT 1 AS n');
    expect(result.telemetry.loadStart).toBeGreaterThan(0);
    // Attributed to an engine node path, not dropped.
    expect(result.telemetry.inspectables[0].id).toMatch(/\//);
  });

  test.each([
    [true, '2026-09-26T10:00:10.000Z', '2026-09-26T10:15:20.000Z'],
    [false, '2026-09-26T10:00:13.500Z', '2026-09-26T10:15:13.500Z'],
  ])('with roundTimerange %s, queries the window %s to %s', async (roundTimerange, start, end) => {
    const dbEngine: DBEngine = createMockDBEngine({
      query: async () => {
        const span = trace.getTracer('mock-db').startSpan('SELECT');
        span.setAttribute(ATTR_DB_SYSTEM_NAME, 'clickhouse');
        span.setAttribute(ATTR_DB_QUERY_TEXT, 'SELECT 1 AS n');
        span.end();
        return Table.fromArrow(tableFromArrays({ n: [1] }));
      },
    });
    const result = await runFrame({
      roundTimerange,
      triggers: false,
      commands: createMockCommandRunner(),
      frameStore: await frameStoreWith('demo', { view: { tables: {} } }, {
        '@block/context': {
          extend: { rows: { '@expr/range_query': 'SELECT 1 AS n' } },
          block: { '@block/stat': { title: 's', value: { '@expr/get': 'rows' } } },
        },
      } as PageDefinition['page']),
      dbEngine,
      routeId: 'demo',
      stateEnvironment: buildRenderState({
        url: { from: '2026-09-26T10:00:13.500Z', to: '2026-09-26T10:15:13.500Z' },
      }),
    });

    expect(result.settled).toBe(true);
    const [query] = result.telemetry.inspectables.flatMap((entry) => entry.queries);
    expect(
      [query?.context?.timerangeStart, query?.context?.timerangeEnd].map((ms) =>
        ms === undefined ? undefined : new Date(ms).toISOString(),
      ),
    ).toEqual([start, end]);
  });

  test('returns run telemetry with node errors from a failing query', async () => {
    const dbEngine: DBEngine = createMockDBEngine({
      query: async () => {
        throw new Error('boom: bad SQL');
      },
    });
    const result = await runFrame({
      roundTimerange: false,
      triggers: false,
      commands: createMockCommandRunner(),
      frameStore: await frameStoreWith('demo', { view: { tables: {} } }, queryStatPage()),
      dbEngine,
      routeId: 'demo',
    });

    const errors = result.telemetry.inspectables.flatMap((entry) => entry.errors);
    expect(errors.length).toBeGreaterThanOrEqual(1);
    expect(errors.some((error) => /boom/.test(error.message))).toBe(true);
  });

  test('attributes a FAILED query to its block, exactly as a successful one', async () => {
    // The block that consumes a failing query never returns an element, so
    // nothing it renders can carry its inspect boundary. It declares the
    // boundary on its node instead, which is what keeps the failure locatable:
    // before, the query landed in the synthetic `(unattributed)` bucket — the
    // one query whose owner the author most needs to know.
    const failing: DBEngine = createMockDBEngine({
      query: () =>
        withActiveSpan(
          'clickhouse.query',
          {
            attributes: {
              [ATTR_DB_SYSTEM_NAME]: 'clickhouse',
              [ATTR_DB_QUERY_TEXT]: 'SELECT 1 AS n',
            },
          },
          (): Promise<Table> => Promise.reject(new Error('boom: bad SQL')),
        ),
    });
    const run = async (dbEngine: DBEngine) =>
      runFrame({
        roundTimerange: false,
        triggers: false,
        commands: createMockCommandRunner(),
        frameStore: await frameStoreWith('demo', { view: { tables: {} } }, queryStatPage()),
        dbEngine,
        routeId: 'demo',
      });

    const ok = await run(
      createMockDBEngine({
        query: () =>
          withActiveSpan(
            'clickhouse.query',
            {
              attributes: {
                [ATTR_DB_SYSTEM_NAME]: 'clickhouse',
                [ATTR_DB_QUERY_TEXT]: 'SELECT 1 AS n',
              },
            },
            async () => Table.fromArrow(tableFromArrays({ n: [1] })),
          ),
      }),
    );
    const failed = await run(failing);

    const owners = (result: Awaited<ReturnType<typeof run>>) =>
      result.telemetry.inspectables.flatMap((entry) =>
        entry.queries.map((query) => ({ owner: query.owner.id, status: query.status })),
      );

    expect(owners(ok)).toEqual([{ owner: expect.any(String), status: 'ok' }]);
    expect(owners(failed)).toEqual([{ owner: owners(ok)[0].owner, status: 'error' }]);
    expect(owners(failed)[0].owner).not.toBe(UNATTRIBUTED_ID);
  });

  test('collects a runtime error from a failing query', async () => {
    const dbEngine: DBEngine = createMockDBEngine({
      query: async () => {
        throw new Error('boom: bad SQL');
      },
    });
    const result = await runFrame({
      roundTimerange: false,
      triggers: false,
      commands: createMockCommandRunner(),
      frameStore: await frameStoreWith('demo', { view: { tables: {} } }, queryStatPage()),
      dbEngine,
      routeId: 'demo',
    });

    expect(result.settled).toBe(true);
    expect(result.errors.length).toBeGreaterThan(0);
    expect(
      result.errors.some((error) =>
        /boom/.test(error.cause instanceof Error ? error.cause.message : ''),
      ),
    ).toBe(true);
  });

  test('reports not-settled with pending nodes when a query hangs', async () => {
    const dbEngine: DBEngine = createMockDBEngine({
      query: () => new Promise(() => {}),
    });
    const result = await runFrame({
      roundTimerange: false,
      triggers: false,
      commands: createMockCommandRunner(),
      frameStore: await frameStoreWith('demo', { view: { tables: {} } }, queryStatPage()),
      dbEngine,
      routeId: 'demo',
      timeoutMs: 200,
    });

    expect(result.settled).toBe(false);
    expect(result.pendingNodes.length).toBeGreaterThan(0);
    // At least one pending node is labelled by its authored source pointer
    // (`/page…`), not an opaque internal node id (`$/0/0/…`), so the report can
    // name the panel that is stuck.
    expect(result.pendingNodes.some((node) => node.startsWith('/'))).toBe(true);
  });

  test('overlapping renders restore the rxjs handler and receive errors raised while they run', async () => {
    /** A render whose one query resolves when `release` is called. */
    const gatedRender = async () => {
      let release!: () => void;
      let queried!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const started = new Promise<void>((resolve) => (queried = resolve));
      const result = runFrame({
        roundTimerange: false,
        triggers: false,
        commands: createMockCommandRunner(),
        frameStore: await frameStoreWith('demo', { view: { tables: {} } }, queryStatPage()),
        dbEngine: createMockDBEngine({
          query: async () => {
            queried();
            await gate;
            return Table.fromArrow(tableFromArrays({ n: [1] }));
          },
        }),
        routeId: 'demo',
      });
      await started;
      return { release, result };
    };
    const raise = (error: Error): void => rxjsConfig.onUnhandledError!(error);
    const original = (): void => {};
    const previous = rxjsConfig.onUnhandledError;
    rxjsConfig.onUnhandledError = original;
    try {
      const first = await gatedRender();
      const second = await gatedRender();
      const overlapping = new Error('overlapping');
      raise(overlapping);
      first.release();
      const firstResult = await first.result;
      const secondOnly = new Error('second only');
      raise(secondOnly);
      second.release();
      const secondResult = await second.result;

      expect(rxjsConfig.onUnhandledError).toBe(original);
      expect(firstResult.unhandledErrors).toEqual([overlapping]);
      expect(secondResult.unhandledErrors).toEqual([overlapping, secondOnly]);
    } finally {
      rxjsConfig.onUnhandledError = previous;
    }
  });

  test('a query whose `from` resolves to a non-table settles as an errored node', async () => {
    const result = await runFrame({
      roundTimerange: false,
      triggers: false,
      commands: createMockCommandRunner(),
      frameStore: await frameStoreWith('demo', { view: { tables: {} } }, inlineFromNumberPage()),
      dbEngine: createMockDBEngine(),
      routeId: 'demo',
    });

    // The engine catches the bad table reference and errors the consuming node
    // — a terminal (settled) state — rather than hanging or escaping.
    expect(result.settled).toBe(true);
    expect(result.snapshot.errorCount).toBe(1);
    expect(result.errors).toHaveLength(1);
    // The error lists the values `from` accepts and does not leak the
    // internal `__inline_from` binding id.
    expect(result.errors[0]?.message).toMatch(/must resolve to table data/);
    expect(result.errors[0]?.message).not.toContain('__inline_from');
    expect(result.unhandledErrors).toEqual([]);
    expect(result.pendingNodes).toEqual([]);
  });

  test('reads workspace Arrow files through `@expr/from_arrow`', async () => {
    const prices = tableToIPC(tableFromArrays({ price: [1.5] }), { format: 'file' })!;
    const table = (file: string) => ({
      '@block/table': {
        from: { '@expr/from_arrow': { file } },
        columns: [{ title: 'Price', value: 'price' }],
      },
    });
    const result = await runFrame({
      roundTimerange: false,
      triggers: false,
      commands: createMockCommandRunner(),
      frameStore: await createMemoryFrameStore({
        '@frames/demo.frame.json': { view: { tables: {} } },
        '@frames/demo.page.json': {
          title: 'demo',
          page: {
            '@block/column': {
              items: [table('./prices.arrow'), table('@frames/shared/rates.arrow')],
            },
          } as PageDefinition['page'],
        },
        '@frames/prices.arrow': prices,
        '@frames/shared/rates.arrow': prices,
      }),
      dbEngine: createMockDBEngine(),
      routeId: 'demo',
    });

    expect({
      settled: result.settled,
      errors: result.errors.map((error) => error.message),
    }).toEqual({ settled: true, errors: [] });
  });

  // Regression: a `@expr/url_state` context key that spells a SQL keyword (its
  // URL `key` and the SQL substitution name are then that keyword too) must
  // still bind. `{by:String}` used to reach the engine unbound because the
  // tokenizer classifies `by` as the `BY` keyword and param extraction skipped
  // it — ClickHouse then threw "Substitution `by` is not set".
  test.each(['by', 'breakdown'])(
    'binds a url_state context key named "%s" as a SQL substitution',
    async (contextKey) => {
      const seen: Array<Record<string, unknown> | undefined> = [];
      const dbEngine = createMockDBEngine({
        query: async (query) => {
          seen.push(typeof query === 'string' ? undefined : query.parameters);
          return [];
        },
      });
      const result = await runFrame({
        roundTimerange: false,
        triggers: false,
        commands: createMockCommandRunner(),
        frameStore: await frameStoreWith(
          'demo',
          { view: { tables: {} } },
          urlStateParamPage(contextKey),
        ),
        dbEngine,
        routeId: 'demo',
        stateEnvironment: createMemoryStateEnvironment({ url: {} }),
      });

      expect(result.settled).toBe(true);
      // The request binds the context value to the hole of the placeholder named `contextKey`.
      expect(seen).toContainEqual({ qp0: 'By kind' });
    },
  );
});

describe('runFrame — identity', () => {
  const PARAMETERIZED: FrameDefinition = { view: { tables: {} }, scope: { params: ['Name'] } };

  /** Runs `routeId` and returns the identity keys of each statement's `log_comment`. */
  async function statementIdentities(options: { page?: Block }) {
    const comments: Record<string, unknown>[] = [];
    const dbEngine = createMockDBEngine({
      query: async () => {
        comments.push(JSON.parse(dbLogComment({ kind: 'panel' })));
        return Table.fromArrow(tableFromArrays({ n: [1] }));
      },
    });
    const result = await runFrame({
      roundTimerange: false,
      triggers: false,
      commands: createMockCommandRunner(),
      frameStore: await frameStoreWith('svc/{Name}', PARAMETERIZED, queryStatPage()),
      dbEngine,
      routeId: 'svc/{Name}',
      params: { Name: 'default,otel_traces' },
      ...options,
    });
    expect(result.errors).toEqual([]);
    return comments.map((comment) =>
      Object.fromEntries(
        STATEMENT_IDENTITY_FIELDS.flatMap(({ logKey }) =>
          comment[logKey] === undefined ? [] : [[logKey, comment[logKey]]],
        ),
      ),
    );
  }

  test('renders a printed frame id with the value it encodes', async () => {
    const frameStore = await frameStoreWith('svc/{Name}', PARAMETERIZED, {
      '@block/text': { text: { '@expr/get': 'Name' } },
    } as PageDefinition['page']);
    const target = await resolveRunTarget({
      target: 'svc/default%2Cotel_traces',
      store: frameStore,
      workspacePaths: () => null,
      overrideSections: new Set(),
    });
    const result = await runFrame({
      roundTimerange: false,
      triggers: false,
      commands: createMockCommandRunner(),
      frameStore,
      dbEngine: createMockDBEngine(),
      routeId: target.renderRouteId,
      params: target.params,
    });

    expect({ renderRouteId: target.renderRouteId, params: target.params }).toEqual({
      renderRouteId: 'svc/{Name}',
      params: { Name: 'default,otel_traces' },
    });
    expect(result.errors).toEqual([]);
    expect(collectTexts(result.snapshot)).toEqual(['default,otel_traces']);
  });

  test('records the route, host, page, and query frame of each statement', async () => {
    const identity = {
      route: 'svc/{Name}',
      frame_id: 'svc/default%2Cotel_traces',
      query_route: 'svc/{Name}',
      query_frame_id: 'svc/default%2Cotel_traces',
      query_frame_document_id: 'svc/{Name}',
    };
    expect({
      routed: await statementIdentities({}),
      override: await statementIdentities({ page: queryStatPage() as Block }),
    }).toEqual({
      routed: [{ ...identity, page_id: 'svc/{Name}' }],
      override: [identity],
    });
  });
});

describe('runFrame — query context in log_comment', () => {
  test('records the bucket width and window length the statement compiled under', async () => {
    const comments: Record<string, unknown>[] = [];
    const dbEngine = createMockDBEngine({
      query: async () => {
        comments.push(JSON.parse(dbLogComment({ kind: 'panel' })));
        return Table.fromArrow(tableFromArrays({ n: [1] }));
      },
    });
    const result = await runFrame({
      roundTimerange: false,
      triggers: false,
      commands: createMockCommandRunner(),
      frameStore: await frameStoreWith('demo', { view: { tables: {} } }, {
        '@block/grid': {
          items: [
            {
              '@block/context': {
                extend: { rows: { '@expr/timeseries_query': 'SELECT 1 AS n' } },
                block: { '@block/stat': { title: 'series', value: { '@expr/get': 'rows' } } },
              },
            },
            queryStatPage(),
          ],
        },
      } as PageDefinition['page']),
      dbEngine,
      routeId: 'demo',
      stateEnvironment: buildRenderState({
        url: { from: '2026-09-26T10:00:00.000Z', to: '2026-09-26T11:00:00.000Z' },
      }),
    });

    expect(result.errors).toEqual([]);
    expect(
      comments
        .map(({ bucket_seconds, window_seconds }) => ({ bucket_seconds, window_seconds }))
        .sort((a, b) => Number(a.bucket_seconds ?? 0) - Number(b.bucket_seconds ?? 0)),
    ).toEqual([
      { bucket_seconds: undefined, window_seconds: 3_600 },
      { bucket_seconds: 60, window_seconds: 3_600 },
    ]);
  });
});

describe('runFrame — sections', () => {
  const VIEW: FrameDefinition = { view: { tables: {} } };
  const SECTIONS: PageDefinition['routes'] = {
    children: {
      detail: { title: 'Detail', block: { '@block/text': { text: 'detail body' } } },
      history: { title: 'History', block: { '@block/text': { text: 'history body' } } },
    },
  };
  /** A page with a body of its own, above the slot its sections render into. */
  const PAGE = {
    '@block/grid': {
      items: [{ '@block/text': { text: 'page body' } }, { '@block/outlet': {} }],
    },
  } as PageDefinition['page'];

  test('renders the section a route names', async () => {
    const result = await runFrame({
      roundTimerange: false,
      triggers: false,
      commands: createMockCommandRunner(),
      frameStore: await frameStoreWith('demo', VIEW, PAGE, SECTIONS),
      dbEngine: createMockDBEngine(),
      routeId: 'demo/history',
    });

    expect(result.settled).toBe(true);
    expect(result.errors).toEqual([]);
    // Below the page's own body, which still renders.
    expect(collectTexts(result.snapshot)).toEqual(['page body', 'history body']);
  });

  test('renders the default section at the page’s own route', async () => {
    const result = await runFrame({
      roundTimerange: false,
      triggers: false,
      commands: createMockCommandRunner(),
      frameStore: await frameStoreWith('demo', VIEW, PAGE, { default: 'detail', ...SECTIONS }),
      dbEngine: createMockDBEngine(),
      routeId: 'demo',
    });

    expect(collectTexts(result.snapshot)).toEqual(['page body', 'detail body']);
  });

  test('leaves the outlet empty when the page declares no default', async () => {
    const result = await runFrame({
      roundTimerange: false,
      triggers: false,
      commands: createMockCommandRunner(),
      frameStore: await frameStoreWith('demo', VIEW, PAGE, SECTIONS),
      dbEngine: createMockDBEngine(),
      routeId: 'demo',
    });

    expect(result.settled).toBe(true);
    expect(collectTexts(result.snapshot)).toEqual(['page body']);
  });

  test('binds what a concrete route already carries', async () => {
    // The root is the page's *route* id, so a frame id has to arrive with
    // the segments it bound or its `{Name}` would resolve unsubstituted.
    const parameterized: FrameDefinition = {
      view: { tables: {} },
      scope: { params: ['Name'] },
    };
    const result = await runFrame({
      roundTimerange: false,
      triggers: false,
      commands: createMockCommandRunner(),
      frameStore: await frameStoreWith('svc/{Name}', parameterized, {
        '@block/text': { text: { '@expr/get': 'Name' } },
      } as PageDefinition['page']),
      dbEngine: createMockDBEngine(),
      routeId: 'svc/redis',
    });

    expect(result.errors).toEqual([]);
    expect(collectTexts(result.snapshot)).toEqual(['redis']);
  });

  test('reports a route naming a section the page does not declare', async () => {
    await expect(
      runFrame({
        roundTimerange: false,
        triggers: false,
        commands: createMockCommandRunner(),
        frameStore: await frameStoreWith('demo', VIEW, PAGE, SECTIONS),
        dbEngine: createMockDBEngine(),
        routeId: 'demo/nope',
      }),
    ).rejects.toThrow(FrameNotFoundError);
  });
});

/** A table over one queried row whose row drawer renders `body`. */
function rowDrawerPage(body: Record<string, unknown>): PageDefinition['page'] {
  return {
    '@block/table': {
      from: { '@expr/query': 'SELECT 1 AS id' },
      columns: [{ title: 'Id', value: 'id' }],
      row_trigger: { click: { '@block/drawer': { title: 'Row', ...body } } },
    },
  } as PageDefinition['page'];
}

/**
 * A drawer body whose query reads the clicked row's `id` column as its
 * `from`, which resolves to a number and fails only once the drawer opens.
 */
const FROM_ROW_COLUMN_BODY = {
  '@block/context': {
    extend: {
      rows: { '@expr/query': { from: { '@expr/get': 'id' }, select: { as: { n: 'count(*)' } } } },
    },
    block: { '@block/stat': { title: 's', value: { '@expr/get': 'rows' } } },
  },
};

/** A row drawer whose query parameter becomes undefined when the drawer closes. */
function selectedOutputDrawerPage(): PageDefinition['page'] {
  return {
    '@block/table': {
      from: { '@expr/query': 'SELECT 1 AS id' },
      columns: [{ title: 'Id', value: 'id' }],
      as: { selected: 'row' },
      row_trigger: {
        click: {
          '@block/drawer': {
            title: 'Row',
            '@block/context': {
              extend: { Id: { '@expr/get': 'row.id' } },
              block: {
                '@block/table': {
                  from: { '@expr/query': 'SELECT {Id:UInt32} AS n' },
                  columns: [{ title: 'N', value: 'n' }],
                },
              },
            },
          },
        },
      },
    },
  } as PageDefinition['page'];
}

describe('runFrame trigger surfaces', () => {
  const oneRow: DBEngine = createMockDBEngine({
    query: async () => Table.fromArrow(tableFromArrays({ id: [1] })),
  });

  const run = async (page: PageDefinition['page'], dbEngine: DBEngine, triggers: boolean) =>
    runFrame({
      roundTimerange: false,
      triggers,
      commands: createMockCommandRunner(),
      frameStore: await frameStoreWith('demo', { view: { tables: {} } }, page),
      dbEngine,
      routeId: 'demo',
    });

  test('reports row drawer errors on the activation outcome', async () => {
    const result = await run(rowDrawerPage(FROM_ROW_COLUMN_BODY), oneRow, true);

    expect(result.settled).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.activations).toHaveLength(1);
    const [activation] = result.activations;
    expect(activation.settled).toBe(true);
    expect(activation.errors.map((error) => error.message)).toEqual([
      expect.stringMatching(/`from` expression resolved to/),
    ]);
  });

  test('closing a drawer whose body query loses its parameter raises no unhandled error', async () => {
    const result = await run(selectedOutputDrawerPage(), oneRow, true);

    expect(result.settled).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.activations.map((activation) => activation.errors)).toEqual([[]]);
    expect(result.unhandledErrors).toEqual([]);
  });

  test('opens no surface with triggers off', async () => {
    const result = await run(rowDrawerPage(FROM_ROW_COLUMN_BODY), oneRow, false);

    expect(result.errors).toEqual([]);
    expect(result.activations).toEqual([]);
  });

  test('opens no surface for a table with no rows', async () => {
    const noRows: DBEngine = createMockDBEngine({
      query: async () => Table.fromArrow(tableFromArrays({ id: [1] })).slice(0, 0),
    });
    const result = await run(rowDrawerPage(FROM_ROW_COLUMN_BODY), noRows, true);

    expect(result.errors).toEqual([]);
    expect(result.activations).toEqual([]);
  });

  test('opens a drawer nested in an opened drawer', async () => {
    const page = {
      '@block/button': {
        title: 'Outer',
        click: {
          '@block/drawer': {
            title: 'Outer',
            '@block/button': {
              title: 'Inner',
              click: { '@block/drawer': { title: 'Inner', '@block/text': 'inner body' } },
            },
          },
        },
      },
    } as PageDefinition['page'];
    const result = await run(page, createMockDBEngine(), true);

    expect(result.errors).toEqual([]);
    expect(result.activations.map((activation) => activation.settled)).toEqual([true, true]);
    expect(result.activations.map((activation) => activation.errors)).toEqual([[], []]);
    expect(new Set(result.activations.map((activation) => activation.activator)).size).toBe(2);
  });
});

describe('runFrame trigger surfaces per block', () => {
  const run = async (page: PageDefinition['page']) =>
    runFrame({
      roundTimerange: false,
      triggers: true,
      commands: createMockCommandRunner(),
      frameStore: await frameStoreWith('demo', { view: { tables: {} } }, page),
      dbEngine: createMockDBEngine(),
      routeId: 'demo',
    });
  const drawer = (title: string) => ({
    click: { '@block/drawer': { title, '@block/text': title } },
  });

  test('opens a timeline event drawer and a caption drawer registered by one node', async () => {
    const ts = Date.now() - 60_000;
    const result = await run({
      '@block/timeline': {
        rail: {
          from: { '@expr/data_table': [{ ts, name: 'deploy', caption: 'v2' }] },
          x1: 'ts',
          label: 'name',
          event_trigger: drawer('Event'),
          labels: { text: 'caption', trigger: drawer('Caption') },
        },
      },
    } as PageDefinition['page']);

    expect(result.errors).toEqual([]);
    expect(result.activations.map((activation) => activation.settled)).toEqual([true, true]);
  });

  test('opens a tall timeline event drawer while the overflow cap is not reached', async () => {
    const ts = Date.now() - 60_000;
    const result = await run({
      '@block/timeline': {
        tall: {
          from: { '@expr/data_table': [{ ts, name: 'deploy' }] },
          x1: 'ts',
          label: 'name',
          event_trigger: drawer('Event'),
          overflow: {
            cap: { rows: 8, click: { '@block/drawer': { title: 'More', '@block/text': 'more' } } },
          },
        },
      },
    } as PageDefinition['page']);

    expect(result.errors).toEqual([]);
    expect(result.activations).toHaveLength(1);
  });

  test('opens a graph vertex drawer for the first vertex that has a metadata row', async () => {
    const result = await run({
      '@block/graph': {
        from: { '@expr/data_table': [{ src: 'a', dst: 'b' }] },
        source: 'src',
        target: 'dst',
        nodes: {
          from: { '@expr/data_table': [{ ServiceName: 'b' }] },
          id: 'ServiceName',
          click: { '@block/drawer': { title: 'Service', '@block/text': 'service' } },
        },
      },
    } as PageDefinition['page']);

    expect(result.errors).toEqual([]);
    expect(result.activations).toHaveLength(1);
  });
});
