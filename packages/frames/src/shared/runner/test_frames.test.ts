import { describe, expect, test } from 'vitest';
import { config as rxjsConfig } from 'rxjs';
import { Table } from '@noemata/table/table.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { PageDefinition } from '@noemata/frames-schema/document/page_definition.ts';
import {
  createMockDBEngine,
  emptyMetadata,
} from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import type { FrameStore } from '../store/frame_store.ts';
import type { DBViewMetadata, MultiValueLookupOptions } from '../db/db_view_metadata.ts';
import { createMemoryFrameStore } from '../testing/frame_fixture.ts';
import { testFrames, type FrameStateDetail, type FrameTestReport } from './test_frames.ts';
import { DEFAULT_TEST_MAX_WINDOW_MS } from './test_window.ts';

// Node-env test of the live testing orchestration against a mock DBEngine
// and an in-memory FrameStore: clean frames pass, a failing query surfaces an
// error, a required-param frame with no sampleable value is skipped, and an
// explicit case supplying the param renders it.

// Uses the real SQL parser (no wasm stub) so the `broken` frame's `@expr/query`
// reaches the mock engine and surfaces a genuine query error.

/** Nothing cancels a test: the test's own lifetime is the bound. */
const signal = new AbortController().signal;

const maxWindowMs = DEFAULT_TEST_MAX_WINDOW_MS;

/**
 * A read-only {@link FrameStore} over in-memory frame files (id → definition) and
 * optional standalone page files (id → page definition).
 */
async function frameStoreWith(
  frames: Record<string, FrameDefinition>,
  pages: Record<string, PageDefinition> = {},
): Promise<FrameStore> {
  const files = new Map<string, string>();
  for (const [id, definition] of Object.entries(frames)) {
    files.set(`@frames/${id}.frame.json`, JSON.stringify(definition));
  }
  for (const [id, definition] of Object.entries(pages)) {
    files.set(`@frames/${id}.page.json`, JSON.stringify(definition));
  }
  return await createMemoryFrameStore(Object.fromEntries(files));
}

const textPage = (text: string): PageDefinition['page'] =>
  ({ '@block/text': { text } }) as PageDefinition['page'];

const queryStatPage = (): PageDefinition['page'] =>
  ({
    '@block/context': {
      extend: { rows: { '@expr/query': 'SELECT 1 AS n' } },
      block: { '@block/stat': { title: 's', value: { '@expr/get': 'rows' } } },
    },
  }) as PageDefinition['page'];

const find = (report: FrameTestReport, target: string, label: string) =>
  report.outcomes.find((o) => o.target === target && o.label === label);

/** A mock engine whose view-table check rejects for the named view aliases. */
function engineWithBrokenViewTable(failing: Record<string, string>) {
  return createMockDBEngine({
    metadata: () => ({
      ...emptyMetadata(),
      check: async (table: string) => {
        const message = failing[table];
        if (message !== undefined) {
          throw new Error(message);
        }
      },
    }),
  });
}

/** The states a report covers, as `target (label)` in plan order. */
const statesOf = (report: FrameTestReport) =>
  report.outcomes.map((outcome) => `${outcome.target} (${outcome.label})`);

/** A store with a clean frame, one whose page issues a query, and a parameterized one. */
const mixedStore = () =>
  frameStoreWith(
    {
      clean: { view: { tables: {} } },
      broken: { view: { tables: {} } },
      svc: {
        scope: { params: ['ServiceName'] },
        view: { tables: {} },
      },
    },
    {
      clean: { title: 'clean', page: textPage('hello') },
      broken: { title: 'broken', page: queryStatPage() },
    },
  );

/** A mock engine that records every value lookup its autocomplete serves. */
function engineRecordingValueLookups() {
  const lookups: MultiValueLookupOptions[] = [];
  // Cast as the adapter itself does: `values` is overloaded on its column
  // shape, and one implementation signature cannot satisfy both arms.
  const values = (async (options: MultiValueLookupOptions): Promise<Record<string, string>[]> => {
    lookups.push(options);
    return [{ ServiceName: 'checkout' }];
  }) as DBViewMetadata['values'];
  const dbEngine = createMockDBEngine({
    metadata: () => ({ ...emptyMetadata(), values }),
  });
  return { lookups, dbEngine };
}

describe('testFrames', () => {
  test.each([1, 2])('reports escaped errors at concurrency %i', async (concurrency) => {
    const frameStore = await frameStoreWith(
      { a: { view: { tables: {} } }, b: { view: { tables: {} } } },
      { a: { title: 'A', page: queryStatPage() }, b: { title: 'B', page: queryStatPage() } },
    );
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    let queries = 0;
    const result = testFrames({
      frameStore,
      dbEngine: createMockDBEngine({
        query: async () => {
          queries += 1;
          if (queries === concurrency) {
            started.resolve();
          }
          await gate.promise;
          return Table.fromArrays({ n: [1] });
        },
      }),
      signal,
      maxWindowMs,
      concurrency,
      roundTimerange: false,
      triggers: false,
    });
    await started.promise;
    try {
      rxjsConfig.onUnhandledError!(new Error('escaped render failure'));
    } finally {
      gate.resolve();
    }
    const report = await result;
    expect({
      ok: report.ok,
      suiteErrors: report.unhandledErrors,
      states: report.outcomes.map(({ target, settled, errors }) => ({ target, settled, errors })),
    }).toEqual({
      ok: false,
      suiteErrors: concurrency === 1 ? [] : ['escaped render failure'],
      states: [
        {
          target: 'a',
          settled: true,
          errors: concurrency === 1 ? [{ message: 'escaped render failure' }] : [],
        },
        { target: 'b', settled: true, errors: [] },
      ],
    });
  });

  test('reports clean frames, query errors, and skipped sampling', async () => {
    // Query rejects globally — only the frame that issues one is affected.
    const dbEngine = createMockDBEngine({
      query: async () => {
        throw new Error('boom: bad SQL');
      },
    });

    const report = await testFrames({
      roundTimerange: false,
      triggers: false,
      frameStore: await mixedStore(),
      dbEngine,
      signal,
      maxWindowMs,
    });

    expect(report.ok).toBe(false);

    expect(find(report, 'clean', 'default')).toMatchObject({ settled: true, errors: [] });

    const broken = find(report, 'broken', 'default')!;
    expect(broken.settled).toBe(true);
    expect(broken.errors.length).toBeGreaterThan(0);

    // Required param with no sampleable value (mock autocomplete returns []) → skipped.
    expect(find(report, 'svc', 'default')?.skipped).toBeDefined();
  });

  test('a case selects its frame, which then renders the case and not its default', async () => {
    const report = await testFrames({
      roundTimerange: false,
      triggers: false,
      frameStore: await mixedStore(),
      dbEngine: createMockDBEngine(),
      cases: [{ route: 'svc', params: { ServiceName: 'checkout' } }],
      signal,
      maxWindowMs,
    });

    // `clean` and `broken` are in the tree and never rendered: naming a case
    // restricts the run. `svc` renders the case's state, not the sampled
    // default that would otherwise be skipped for want of a param.
    expect(statesOf(report)).toEqual(['svc (case 1)']);
    expect(find(report, 'svc', 'case 1')).toMatchObject({ settled: true, errors: [] });
  });

  test('`frames` selects routes that render their default state', async () => {
    const report = await testFrames({
      roundTimerange: false,
      triggers: false,
      frameStore: await mixedStore(),
      dbEngine: createMockDBEngine(),
      routes: ['clean'],
      signal,
      maxWindowMs,
    });

    expect(statesOf(report)).toEqual(['clean (default)']);
  });

  test('a route named by both renders its default and its cases', async () => {
    const report = await testFrames({
      roundTimerange: false,
      triggers: false,
      frameStore: await mixedStore(),
      dbEngine: createMockDBEngine(),
      routes: ['svc'],
      cases: [{ route: 'svc', params: { ServiceName: 'checkout' } }],
      signal,
      maxWindowMs,
    });

    expect(statesOf(report)).toEqual(['svc (default)', 'svc (case 1)']);
  });

  test('samples a param from the capped window the route renders at', async () => {
    // An unbounded sample can pick a value the render's own window has no rows
    // for, which renders an empty frame and reports it clean.
    const store = await frameStoreWith({
      svc: {
        scope: { params: ['ServiceName'] },
        settings: { default_timerange: { from: { value: -7, unit: 'days' } } },
        view: { tables: {} },
      },
    });

    const { lookups, dbEngine } = engineRecordingValueLookups();

    const before = Date.now();
    const report = await testFrames({
      frameStore: store,
      dbEngine,
      signal,
      maxWindowMs,
      roundTimerange: false,
      triggers: false,
    });
    const after = Date.now();

    expect(lookups).toHaveLength(1);
    const { fields, timerange, timeoutMs } = lookups[0];
    expect(fields).toEqual(['ServiceName']);
    // Room to reach the window: a truncated read comes back empty and would
    // read as "no value", skipping the route.
    expect(timeoutMs).toBe(10_000);
    expect(timerange).toBeDefined();
    // The last `maxWindowMs` of the seven-day window, ending at the run's instant.
    expect(timerange!.end - timerange!.start).toBe(maxWindowMs);
    expect(timerange!.end).toBeGreaterThanOrEqual(before);
    expect(timerange!.end).toBeLessThanOrEqual(after);

    // The sampled value is what the frame rendered under.
    expect(find(report, 'svc', 'default')?.skipped).toBeUndefined();
  });

  test('falls back to the declared window when the capped one has no param value', async () => {
    const store = await frameStoreWith({
      svc: {
        scope: { params: ['ServiceName'] },
        settings: { default_timerange: { from: { value: -7, unit: 'days' } } },
        view: { tables: {} },
      },
    });
    const widths: number[] = [];
    const values = (async (options: MultiValueLookupOptions): Promise<Record<string, string>[]> => {
      const width = options.timerange!.end - options.timerange!.start;
      widths.push(width);
      return width > maxWindowMs ? [{ ServiceName: 'checkout' }] : [];
    }) as DBViewMetadata['values'];
    const dbEngine = createMockDBEngine({
      metadata: () => ({ ...emptyMetadata(), values }),
    });

    const details: FrameStateDetail[] = [];
    const report = await testFrames({
      roundTimerange: false,
      triggers: false,
      frameStore: store,
      dbEngine,
      signal,
      maxWindowMs,
      onEvent: (event) => {
        if ('finished' in event) {
          details.push(event.finished.detail);
        }
      },
    });

    expect(widths).toEqual([maxWindowMs, 7 * 24 * 60 * 60 * 1000]);
    expect(find(report, 'svc', 'default')?.skipped).toBeUndefined();
    // The render reads the declared window the value came from, and the event says so.
    expect(
      details.map((detail) => ({
        widened: detail.widened,
        width: detail.window === null ? null : detail.window.end - detail.window.start,
        params: detail.params,
      })),
    ).toEqual([
      { widened: true, width: 7 * 24 * 60 * 60 * 1000, params: { ServiceName: 'checkout' } },
    ]);
  });

  test('every route in a run samples against the same instant', async () => {
    // A fresh `Date.now()` per route puts a different timestamp literal in each
    // statement, so two routes sharing a window miss the result cache instead of
    // collapsing onto one execution.
    const scope = { params: ['ServiceName'] };
    const settings = { default_timerange: { from: { value: -1, unit: 'hours' as const } } };
    const store = await frameStoreWith({
      a: { scope, settings, view: { tables: {} } },
      b: { scope, settings, view: { tables: {} } },
    });

    const { lookups, dbEngine } = engineRecordingValueLookups();

    await testFrames({
      frameStore: store,
      dbEngine,
      signal,
      maxWindowMs,
      roundTimerange: false,
      triggers: false,
    });

    expect(lookups).toHaveLength(2);
    expect(lookups[0].timerange).toEqual(lookups[1].timerange);
  });

  test('a selected id matching no route is an error, not an empty run', async () => {
    await expect(
      testFrames({
        roundTimerange: false,
        triggers: false,
        frameStore: await mixedStore(),
        dbEngine: createMockDBEngine(),
        routes: ['svcc'],
        signal,
        maxWindowMs,
      }),
    ).rejects.toThrow('No routable frame or page is addressed by "svcc"');
  });

  test('names a view table that does not resolve, even though the frame renders clean', async () => {
    // The reason this check exists: rendering only exercises what a query
    // happens to touch, so a broken table nothing queries renders green.
    const store = await frameStoreWith({
      svc: {
        view: { tables: { logs: { table: { from: 'otel_logs' } } } },
      },
    });

    const report = await testFrames({
      roundTimerange: false,
      triggers: false,
      frameStore: store,
      dbEngine: engineWithBrokenViewTable({ logs: 'Unknown identifier `ScopeName`' }),
      signal,
      maxWindowMs,
    });

    const outcome = find(report, 'svc', 'default')!;
    expect(outcome.settled).toBe(true);
    expect(outcome.errors).toEqual([]);
    expect(outcome.viewIssues).toEqual([
      { table: 'logs', message: 'Unknown identifier `ScopeName`' },
    ]);
    expect(report.ok).toBe(false);
  });

  test('checks the view once per frame, not once per case', async () => {
    // The view is the same under every state, so a multi-case frame would
    // otherwise report the same broken table two or three times over.
    const store = await frameStoreWith({
      svc: {
        scope: { params: ['ServiceName'] },
        view: { tables: { logs: { table: { from: 'otel_logs' } } } },
      },
    });

    const report = await testFrames({
      roundTimerange: false,
      triggers: false,
      frameStore: store,
      dbEngine: engineWithBrokenViewTable({ logs: 'nope' }),
      cases: [
        { route: 'svc', params: { ServiceName: 'checkout' } },
        { route: 'svc', params: { ServiceName: 'cart' } },
      ],
      signal,
      maxWindowMs,
    });

    // The cases select `svc`, so there is no default state to carry the check
    // and the first case carries it instead. The second must not repeat it.
    expect(statesOf(report)).toEqual(['svc (case 1)', 'svc (case 2)']);
    expect(find(report, 'svc', 'case 1')?.viewIssues).toEqual([{ table: 'logs', message: 'nope' }]);
    expect(find(report, 'svc', 'case 2')?.viewIssues).toBeUndefined();
  });

  test('leaves viewIssues unset when every view table resolves', async () => {
    const store = await frameStoreWith({
      svc: {
        view: { tables: { logs: { table: { from: 'otel_logs' } } } },
      },
    });

    const report = await testFrames({
      roundTimerange: false,
      triggers: false,
      frameStore: store,
      dbEngine: engineWithBrokenViewTable({}),
      signal,
      maxWindowMs,
    });

    expect(find(report, 'svc', 'default')?.viewIssues).toBeUndefined();
    expect(report.ok).toBe(true);
  });

  test('checks view schemas without scanning raw series for frame states', async () => {
    const store = await frameStoreWith({
      svc: {
        view: {
          tables: {
            samples: {
              timeseries: {
                from: 'otel_metrics_sum',
                timestamp: 'TimeUnix',
                identity: ['ServiceName', 'MetricName'],
                with: {
                  Count: {
                    counter: {
                      value: 'Value',
                      temporality: 'cumulative',
                      nullable: false,
                      monotonic: true,
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const checks: string[] = [];
    const dbEngine = createMockDBEngine({
      metadata: () => ({
        ...emptyMetadata(),
        check: async () => {
          checks.push('schema');
        },
        checkSeries: async () => {
          checks.push('series');
          return [{ measure: 'Count', message: 'NULL violates nullable: false' }];
        },
      }),
    });
    const report = await testFrames({
      roundTimerange: false,
      triggers: false,
      frameStore: store,
      dbEngine,
      signal,
      maxWindowMs,
      cases: [{ route: 'svc' }, { route: 'svc' }],
    });
    expect({
      ok: report.ok,
      states: statesOf(report),
      checks,
    }).toEqual({
      ok: true,
      states: ['svc (case 1)', 'svc (case 2)'],
      checks: ['schema'],
    });
  });

  test('ok when every frame settles without errors', async () => {
    const store = await frameStoreWith(
      { a: { view: { tables: {} } }, b: { view: { tables: {} } } },
      { a: { title: 'a', page: textPage('a') }, b: { title: 'b', page: textPage('b') } },
    );
    const report = await testFrames({
      roundTimerange: false,
      triggers: false,
      frameStore: store,
      dbEngine: createMockDBEngine(),
      signal,
      maxWindowMs,
    });

    expect(report.ok).toBe(true);
    expect(report.outcomes).toHaveLength(2);
    expect(report.outcomes.every((o) => o.settled && o.errors.length === 0)).toBe(true);
  });

  test('renders standalone pages over their view-source frame', async () => {
    const store = await frameStoreWith(
      { services: { view: { tables: {} } } },
      { 'services/logs': { title: 'Logs', page: textPage('logs') as PageDefinition['page'] } },
    );
    const report = await testFrames({
      roundTimerange: false,
      triggers: false,
      frameStore: store,
      dbEngine: createMockDBEngine(),
      signal,
      maxWindowMs,
    });

    // Both the data-only frame and the page over it render and settle.
    expect(find(report, 'services/logs', 'default')).toMatchObject({ settled: true, errors: [] });
    expect(report.ok).toBe(true);
  });

  test('only renders the files in the `only` selection (changed-files scoping)', async () => {
    const store = await frameStoreWith(
      { a: { view: { tables: {} } }, b: { view: { tables: {} } } },
      { a: { title: 'a', page: textPage('a') }, b: { title: 'b', page: textPage('b') } },
    );
    const report = await testFrames({
      roundTimerange: false,
      triggers: false,
      frameStore: store,
      dbEngine: createMockDBEngine(),
      only: new Set(['@frames/a.frame.json']),
      signal,
      maxWindowMs,
    });
    // `b` is in the tree but not in `only`, so it is never rendered.
    expect(report.outcomes.map((o) => o.target)).toEqual(['a']);
  });

  test('checks a view once per view source, however many routes share it', async () => {
    // Pages borrow the nearest frame's view, so a frame with several routes
    // over it would otherwise have its tables probed once per route — on a
    // view carrying dozens of inherited tables, dozens of identical checks.
    const store = await frameStoreWith(
      { dash: { view: { tables: { t: { table: {} } } } } },
      {
        'dash/a': { title: 'a', page: textPage('a') as PageDefinition['page'] },
        'dash/b': { title: 'b', page: textPage('b') as PageDefinition['page'] },
        'dash/c': { title: 'c', page: textPage('c') as PageDefinition['page'] },
      },
    );
    const checked: string[] = [];
    const dbEngine = createMockDBEngine({
      metadata: () => ({
        ...emptyMetadata(),
        check: async (table: string) => {
          checked.push(table);
        },
      }),
    });

    const report = await testFrames({
      frameStore: store,
      dbEngine,
      signal,
      maxWindowMs,
      roundTimerange: false,
      triggers: false,
    });

    // `dash` is data-only but still a routable id, so it is rendered too — and
    // it shares the one view with the three pages beneath it.
    expect(report.outcomes.map((o) => o.target).sort()).toEqual([
      'dash',
      'dash/a',
      'dash/b',
      'dash/c',
    ]);
    expect(checked).toEqual(['t']);
  });

  test('renders every section a page declares', async () => {
    // A section is a route of its own and the only place it renders is here —
    // a page's own id renders whichever section `routes.default` names, so
    // without this a broken non-default section would never be rendered.
    const store = await frameStoreWith(
      { hub: { view: { tables: {} } }, open: { view: { tables: {} } } },
      {
        hub: {
          title: 'Hub',
          routes: {
            default: 'overview',
            children: {
              overview: { title: 'Overview', block: { '@block/text': { text: 'overview' } } },
              cpu: { title: 'CPU', block: { '@block/text': { text: 'cpu' } } },
            },
          },
          page: { '@block/outlet': {} },
        } as PageDefinition,
        // No `default`, so this page's own URL renders an empty outlet — a tree
        // no section id covers, and rendered alongside them.
        open: {
          title: 'Open',
          routes: {
            children: { only: { title: 'Only', block: { '@block/text': { text: 'o' } } } },
          },
          page: { '@block/outlet': {} },
        } as PageDefinition,
      },
    );

    const report = await testFrames({
      roundTimerange: false,
      triggers: false,
      frameStore: store,
      dbEngine: createMockDBEngine(),
      signal,
      maxWindowMs,
    });

    // Candidate routes sorted, each page's sections in declaration order.
    expect(
      report.outcomes.map((outcome) => ({
        target: outcome.target,
        settled: outcome.settled,
        errors: outcome.errors.length,
      })),
    ).toEqual([
      { target: 'hub/overview', settled: true, errors: 0 },
      { target: 'hub/cpu', settled: true, errors: 0 },
      { target: 'open', settled: true, errors: 0 },
      { target: 'open/only', settled: true, errors: 0 },
    ]);
  });

  test('concurrency > 1 overlaps renders and preserves plan order in the report', async () => {
    // Three frames whose page issues a query that blocks until all three are
    // in flight — proof that renders overlap. At concurrency 1 the barrier
    // would never release and the run would time out.
    const store = await frameStoreWith(
      {
        a: { view: { tables: {} } },
        b: { view: { tables: {} } },
        c: { view: { tables: {} } },
      },
      {
        a: { title: 'a', page: queryStatPage() },
        b: { title: 'b', page: queryStatPage() },
        c: { title: 'c', page: queryStatPage() },
      },
    );
    let inFlight = 0;
    let peakInFlight = 0;
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    const dbEngine = createMockDBEngine({
      query: async () => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        if (inFlight === 3) {
          releaseBarrier();
        }
        await barrier;
        inFlight -= 1;
        return [{ n: 1 }];
      },
    });

    const report = await testFrames({
      roundTimerange: false,
      triggers: false,
      frameStore: store,
      dbEngine,
      concurrency: 3,
      signal,
      maxWindowMs,
    });

    // Three queries were in flight at once — the whole point of the flag.
    // (Whether the stat over a table settles clean is beside the point; other
    // tests cover that shape. This one asserts overlap and plan-order.)
    expect(peakInFlight).toBe(3);
    // Outcomes remain in plan order even though workers finish out of order.
    expect(report.outcomes.map((o) => o.target)).toEqual(['a', 'b', 'c']);
  });

  test('rejects a non-positive-integer concurrency', async () => {
    await expect(
      testFrames({
        roundTimerange: false,
        triggers: false,
        frameStore: await mixedStore(),
        dbEngine: createMockDBEngine(),
        concurrency: 0,
        signal,
        maxWindowMs,
      }),
    ).rejects.toThrow(/positive integer/);
  });

  test('surfaces a query error inside a page', async () => {
    const store = await frameStoreWith(
      { dash: { view: { tables: {} } } },
      { 'dash/q': { title: 'q', page: queryStatPage() as PageDefinition['page'] } },
    );
    const dbEngine = createMockDBEngine({
      query: async () => {
        throw new Error('boom: bad SQL');
      },
    });

    const report = await testFrames({
      frameStore: store,
      dbEngine,
      signal,
      maxWindowMs,
      roundTimerange: false,
      triggers: false,
    });
    const outcome = find(report, 'dash/q', 'default')!;
    expect(outcome.settled).toBe(true);
    expect(outcome.errors.length).toBeGreaterThan(0);
  });
});
