import { BehaviorSubject, firstValueFrom } from 'rxjs';
import { describe, it, expect, vi } from 'vitest';
import { resolveRelativeTimerange } from '@noemata/std/timerange/timerange_utils.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type {
  FrameDefinition,
  FrameScope,
} from '@noemata/frames-schema/document/frame_definition.ts';
import type { PageDefinition } from '@noemata/frames-schema/document/page_definition.ts';
import { specWhere } from '../testing/compile_view.ts';
import type { DBViewMetadata } from '../db/db_view_metadata.ts';
import {
  createMockDBEngine,
  emptyMetadata,
} from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import { createMemoryFrameStore, type FrameFixtureFile } from '../testing/frame_fixture.ts';
import type { ParameterizedViewNode } from '../view/model/parameterized_view_node.ts';
import { viewScopeRecord } from '../view/model/view_scope.ts';
import { FrameCatalog } from './frame_catalog.ts';
import type { FrameStore } from './frame_store.ts';
import {
  DEFAULT_CATALOG_TIME_BOUND,
  type CatalogTimeBound,
  type FrameEntry,
  type FrameSearchEmission,
  type NavigableEntry,
} from './frame_store_types.ts';

/** The scope record of a shared view's invocation and the comparisons a lookup applies. */
function sharedViewRecord({ view, equals }: Awaited<ReturnType<FrameStore['resolveSharedView']>>) {
  return { ...viewScopeRecord(view.parameterized.scope, view.values), equals };
}

const EMPTY_PAGE: Block = { '@block/fragment': null };

/**
 * A navigable route: a view frame plus the page that renders at its id. The
 * catalog lists pages, since a page is what makes a route render.
 */
function navigable(id: string, title: string): Record<string, FrameFixtureFile> {
  return {
    [`@frames/${id}.frame.json`]: { title, view: { tables: {} } },
    [`@frames/${id}.page.json`]: { title, page: EMPTY_PAGE },
  };
}

/** {@link navigable} for a parameterized route. */
function parameterized(
  id: string,
  title: string,
  params: NonNullable<FrameScope['params']>,
): Record<string, FrameFixtureFile> {
  return {
    [`@frames/${id}.frame.json`]: { view: { tables: {} }, scope: { params } },
    [`@frames/${id}.page.json`]: { title, page: EMPTY_PAGE },
  };
}

/** A data-only frame: a view with no page of its own. */
function dataOnlyFrame(): FrameDefinition {
  return { view: { tables: {} } };
}

/**
 * A `values()` test double over a fixed set of rows, mimicking the engine's
 * multi-field lookup: projects the requested `fields`, keeps rows that match
 * every `opts.equals` column and any requested value (case-insensitive,
 * substring or prefix per `opts.match`, defaulting to prefix), and drops rows
 * missing any requested field. Drives parameterized-frame expansion without a DB.
 */
function valuesFrom(rows: Record<string, string>[]): DBViewMetadata['values'] {
  const impl = async (opts: {
    fields?: string[];
    field?: string;
    value: string;
    match?: 'prefix' | 'substring';
    equals?: Readonly<Record<string, string>>;
  }) => {
    const equals = Object.entries(opts.equals ?? {});
    const fields = opts.fields ?? (opts.field !== undefined ? [opts.field] : []);
    const needle = (opts.value ?? '').toLowerCase();
    const matches = (candidate: string) =>
      opts.match === 'substring'
        ? candidate.toLowerCase().includes(needle)
        : candidate.toLowerCase().startsWith(needle);
    return rows
      .filter((row) => fields.every((field) => field in row))
      .filter((row) => equals.every(([column, value]) => row[column] === value))
      .filter((row) => needle === '' || fields.some((field) => matches(row[field] ?? '')))
      .map((row) => Object.fromEntries(fields.map((field) => [field, row[field]!])));
  };
  // `values` is overloaded (single- vs multi-field); one impl can't satisfy
  // both forms structurally, so cast through `unknown`. The catalog only ever
  // calls the multi-field form.
  return impl as unknown as DBViewMetadata['values'];
}

/** Builds a catalog over `files`, keyed by full workspace path. */
async function makeCatalog(
  files: Record<string, FrameFixtureFile>,
  values?: DBViewMetadata['values'],
): Promise<FrameCatalog> {
  const store = await createMemoryFrameStore(files);
  const engine = values
    ? createMockDBEngine({ metadata: () => ({ ...emptyMetadata(), values }) })
    : createMockDBEngine();
  return new FrameCatalog(store, engine);
}

function serializeFrames(entries: readonly NavigableEntry[]) {
  return entries.map((entry) => ({ id: entry.id, title: entry.title }));
}

/** Like {@link serializeFrames} but includes the resolved instance params. */
function serializeInstances(entries: FrameEntry[]) {
  return entries.map((entry) => ({
    id: entry.id,
    title: entry.title,
    params: entry.params ?? {},
  }));
}

/** Search with a fresh, non-aborting signal (`find` requires one). */
function search(catalog: FrameCatalog, query: string): Promise<FrameEntry[]> {
  return catalog.find(query, { signal: new AbortController().signal });
}

describe('FrameCatalog', () => {
  describe('find', () => {
    const sampleFiles = {
      ...navigable('services/checkout', 'Checkout Service'),
      ...navigable('services/payments', 'Payments'),
      ...navigable('dashboard', 'Overview'),
    };

    it('returns all frames sorted by id for an empty query', async () => {
      const catalog = await makeCatalog(sampleFiles);
      expect(serializeFrames(await search(catalog, ''))).toEqual([
        { id: 'dashboard', title: 'Overview' },
        { id: 'services/checkout', title: 'Checkout Service' },
        { id: 'services/payments', title: 'Payments' },
      ]);
    });

    it('lists inherited pages for navigation, but not in search', async () => {
      const catalog = await makeCatalog({
        ...sampleFiles,
        ...navigable('+/detections', 'Detections'),
        ...navigable('services/checkout/+/detections', 'Checkout detections'),
      });
      expect(serializeFrames(await search(catalog, 'detections'))).toEqual([]);
      expect(
        serializeFrames(await firstValueFrom(catalog.navigable$)).filter((entry) =>
          entry.id.includes('+'),
        ),
      ).toEqual([
        { id: '+/detections', title: 'Detections' },
        { id: 'services/checkout/+/detections', title: 'Checkout detections' },
      ]);
    });

    it('lists an inherited page that has no frame below `+`', async () => {
      const catalog = await makeCatalog({
        ...sampleFiles,
        '@frames/+/explore/metrics/index.page.json': { title: 'Metrics', page: EMPTY_PAGE },
      });
      expect(
        serializeFrames(await firstValueFrom(catalog.navigable$)).filter((entry) =>
          entry.id.includes('+'),
        ),
      ).toEqual([{ id: '+/explore/metrics', title: 'Metrics' }]);
    });

    it('matches on the frame id, case-insensitively', async () => {
      const catalog = await makeCatalog(sampleFiles);
      expect(serializeFrames(await search(catalog, 'CHECKOUT'))).toEqual([
        { id: 'services/checkout', title: 'Checkout Service' },
      ]);
    });

    it('matches on the frame title', async () => {
      const catalog = await makeCatalog(sampleFiles);
      expect(serializeFrames(await search(catalog, 'overview'))).toEqual([
        { id: 'dashboard', title: 'Overview' },
      ]);
    });

    it('lists a page’s sections beside it', async () => {
      const catalog = await makeCatalog({
        '@frames/hub.frame.json': { view: { tables: {} } },
        '@frames/hub.page.json': {
          title: 'Hub',
          routes: { children: { cpu: { title: 'CPU', ...EMPTY_PAGE } } },
          page: EMPTY_PAGE,
        },
      });
      expect(serializeFrames(await search(catalog, ''))).toEqual([
        { id: 'hub', title: 'Hub' },
        { id: 'hub/cpu', title: 'CPU' },
      ]);
    });

    it('leaves a shadowed section’s id to the file that serves it', async () => {
      // `matchRouteOrSection` gives the file the path, so the listing has to
      // agree — otherwise search offers a title the router will not render.
      // The file is declared first, so it is listed before the page whose
      // section collides with it — the order in which an unguarded write would
      // replace it.
      const catalog = await makeCatalog({
        '@frames/hub/cpu.page.json': { title: 'File CPU', page: EMPTY_PAGE },
        '@frames/hub.frame.json': { view: { tables: {} } },
        '@frames/hub.page.json': {
          title: 'Hub',
          routes: { children: { cpu: { title: 'Section CPU', ...EMPTY_PAGE } } },
          page: EMPTY_PAGE,
        },
      });
      expect(serializeFrames(await search(catalog, 'cpu'))).toEqual([
        { id: 'hub/cpu', title: 'File CPU' },
      ]);
    });

    it('lists a page with no title under its id, rather than throwing on the search', async () => {
      // A page document parses without validating, so a page authored before
      // `title` was required reaches the listing without one. The needle misses
      // the id here, which is what forces the title comparison.
      const catalog = await makeCatalog({
        ...navigable('dashboard', 'Overview'),
        '@frames/services/logs.frame.json': { title: 'Logs', view: { tables: {} } },
        '@frames/services/logs.page.json': '{"page":{"@block/fragment":null}}',
      });

      expect(serializeFrames(await search(catalog, 'zzz'))).toEqual([]);
      expect(serializeFrames(await search(catalog, 'services/logs'))).toEqual([
        { id: 'services/logs', title: 'services/logs' },
      ]);
    });

    it('excludes a frame with no page beside it from the listing', async () => {
      const catalog = await makeCatalog({
        ...navigable('dashboard', 'Overview'),
        '@frames/services/raw.frame.json': dataOnlyFrame(),
      });

      // The data-only frame is never a navigable target, so it is absent both
      // for an empty query and a query that matches its title.
      expect(serializeFrames(await search(catalog, ''))).toEqual([
        { id: 'dashboard', title: 'Overview' },
      ]);
      expect(serializeFrames(await search(catalog, 'raw'))).toEqual([]);
    });

    it('lists hosted pages and skips pages without a host frame', async () => {
      const catalog = await makeCatalog({
        ...parameterized('services/{ServiceName}', 'Service', ['ServiceName']),
        '@frames/services/redis/latency.page.json': { title: 'Redis latency', page: EMPTY_PAGE },
        '@frames/orphan.page.json': { title: 'Orphan', page: EMPTY_PAGE },
      });
      expect(
        (await search(catalog, '')).map(({ id, viewSourceId }) => ({ id, viewSourceId })),
      ).toEqual([{ id: 'services/redis/latency', viewSourceId: 'services/{ServiceName}' }]);
    });

    const serviceFiles = {
      ...navigable('services/index', 'Services'),
      ...parameterized('services/{ServiceName}/index', '{{ServiceName}}', ['ServiceName']),
    };

    it("carries a page's icon onto direct entries and expanded instances", async () => {
      const catalog = await makeCatalog(
        {
          '@frames/services/index.frame.json': { view: { tables: {} } },
          '@frames/services/index.page.json': {
            title: 'Services',
            icon: 'server',
            page: EMPTY_PAGE,
          },
          '@frames/services/{ServiceName}/index.frame.json': {
            view: { tables: {} },
            scope: { params: ['ServiceName'] },
          },
          '@frames/services/{ServiceName}/index.page.json': {
            title: '{{ServiceName}}',
            icon: 'box',
            page: EMPTY_PAGE,
          },
        },
        valuesFrom([{ ServiceName: 'checkout' }]),
      );
      expect(
        (await search(catalog, 'check')).map(({ id, icon, params }) => ({ id, icon, params })),
      ).toEqual([
        { id: 'services/{ServiceName}', icon: 'box', params: { ServiceName: 'checkout' } },
      ]);
      expect((await search(catalog, '')).map(({ id, icon }) => ({ id, icon }))).toEqual([
        { id: 'services', icon: 'server' },
      ]);
    });

    it("resolves a page's icon files against the page's folder", async () => {
      const catalog = await makeCatalog(
        {
          '@frames/services/index.frame.json': { view: { tables: {} } },
          '@frames/services/index.page.json': {
            title: 'Services',
            icon: { file: { light: './icons/light.svg', dark: '@frames/shared/dark.svg' } },
            page: EMPTY_PAGE,
          },
          '@frames/hosts/index.frame.json': { view: { tables: {} } },
          '@frames/hosts/index.page.json': {
            title: 'Hosts',
            icon: { file: '../../outside.svg' },
            page: EMPTY_PAGE,
          },
        },
        valuesFrom([]),
      );
      expect((await search(catalog, '')).map(({ id, icon }) => ({ id, icon }))).toEqual([
        { id: 'hosts', icon: undefined },
        {
          id: 'services',
          icon: {
            file: { light: '@frames/services/icons/light.svg', dark: '@frames/shared/dark.svg' },
          },
        },
      ]);
    });

    it('lists only concrete frames for an empty query, never expands', async () => {
      const catalog = await makeCatalog(
        serviceFiles,
        valuesFrom([{ ServiceName: 'checkout' }, { ServiceName: 'payments' }]),
      );

      // The parameterized `{ServiceName}` pattern addresses a family, not a
      // navigable target, so an empty query lists only the concrete index.
      expect(serializeInstances(await search(catalog, ''))).toEqual([
        { id: 'services', title: 'Services', params: {} },
      ]);
    });

    it('expands a parameterized frame into matched instances', async () => {
      const catalog = await makeCatalog(
        serviceFiles,
        valuesFrom([
          { ServiceName: 'checkout' },
          { ServiceName: 'checkout-worker' },
          { ServiceName: 'payments' },
        ]),
      );

      expect(serializeInstances(await search(catalog, 'check'))).toEqual([
        {
          id: 'services/{ServiceName}',
          title: '{{ServiceName}}',
          params: { ServiceName: 'checkout' },
        },
        {
          id: 'services/{ServiceName}',
          title: '{{ServiceName}}',
          params: { ServiceName: 'checkout-worker' },
        },
      ]);
    });

    it('expands on a substring, not just a prefix, of the param value', async () => {
      const catalog = await makeCatalog(
        serviceFiles,
        valuesFrom([{ ServiceName: 'opbeans-shipping' }, { ServiceName: 'checkout' }]),
      );

      // The query appears mid-value; substring matching surfaces it where the
      // old prefix-only rule would have returned nothing.
      expect(serializeInstances(await search(catalog, 'shipping'))).toEqual([
        {
          id: 'services/{ServiceName}',
          title: '{{ServiceName}}',
          params: { ServiceName: 'opbeans-shipping' },
        },
      ]);
    });

    it('expands a nested frame over the full chain of param columns', async () => {
      const catalog = await makeCatalog(
        {
          ...parameterized('k8s/{K8sNamespaceName}/{K8sPodName}/index', '{{K8sPodName}}', [
            'K8sPodName',
          ]),
        },
        valuesFrom([
          { K8sNamespaceName: 'prod', K8sPodName: 'api-0' },
          { K8sNamespaceName: 'prod', K8sPodName: 'web-0' },
        ]),
      );

      // Both `{K8sNamespaceName}` and `{K8sPodName}` segments are resolved, so
      // the frame id is fully concrete. The prefix matches on either column.
      expect(serializeInstances(await search(catalog, 'api'))).toEqual([
        {
          id: 'k8s/{K8sNamespaceName}/{K8sPodName}',
          title: '{{K8sPodName}}',
          params: { K8sNamespaceName: 'prod', K8sPodName: 'api-0' },
        },
      ]);
    });

    it('lists instances that match the filters of frames whose route binds no param', async () => {
      const bound: ParameterizedViewNode[] = [];
      const store = await createMemoryFrameStore({
        '@frames/services/index.frame.json': {
          view: { tables: {} },
          scope: { where: "ServiceNamespace = 'shop'" },
        },
        '@frames/services/{ServiceName}/index.frame.json': {
          view: { tables: { spans: { table: {} } } },
          scope: {
            params: ['ServiceName'],
            where: 'has(mapValues(ResourceAttributes), {ServiceName:String})',
          },
        },
        '@frames/services/{ServiceName}/index.page.json': {
          title: '{{ServiceName}}',
          page: EMPTY_PAGE,
        },
      });
      const engine = createMockDBEngine({
        metadata: (instance) => {
          bound.push(instance.parameterized);
          return { ...emptyMetadata(), values: valuesFrom([{ ServiceName: 'cart' }]) };
        },
      });
      const catalog = new FrameCatalog(store, engine);

      expect(serializeInstances(await search(catalog, 'cart'))).toEqual([
        { id: 'services/{ServiceName}', title: '{{ServiceName}}', params: { ServiceName: 'cart' } },
      ]);
      // `services/` binds no param. `services/{ServiceName}` binds one, so its filter is skipped.
      expect(bound.map((view) => testDialect.render(specWhere(view, 'spans')!))).toEqual([
        { sql: "ServiceNamespace = 'shop'" },
      ]);
    });

    it('reads each param from the column its frame declares', async () => {
      const catalog = await makeCatalog(
        parameterized('databases/{Database}/index', '{{Database}}', { Database: 'database' }),
        valuesFrom([{ database: 'system' }, { database: 'default' }]),
      );

      expect(serializeInstances(await search(catalog, 'sys'))).toEqual([
        {
          id: 'databases/{Database}',
          title: '{{Database}}',
          params: { Database: 'system' },
        },
      ]);
    });

    it('drops an expanded instance a concrete override already owns', async () => {
      const catalog = await makeCatalog(
        {
          ...serviceFiles,
          // A constant override specializing `services/{ServiceName}` for one
          // service; it wins over the dynamic expansion at the same id.
          ...navigable('services/checkout', 'Checkout (pinned)'),
        },
        valuesFrom([{ ServiceName: 'checkout' }, { ServiceName: 'payments' }]),
      );

      // `checkout` is served by the concrete frame, not a dynamic instance.
      expect(serializeInstances(await search(catalog, 'checkout'))).toEqual([
        { id: 'services/checkout', title: 'Checkout (pinned)', params: {} },
      ]);
    });

    it('isolates a per-frame expansion failure from the rest of the listing', async () => {
      const failingValues = (async (opts: { fields?: string[] }) => {
        if (opts.fields?.includes('Boom')) {
          throw new Error('lookup exploded');
        }
        return [{ ServiceName: 'checkout' }];
      }) as unknown as DBViewMetadata['values'];

      const catalog = await makeCatalog(
        {
          ...serviceFiles,
          ...parameterized('boom/{Boom}/index', '{{Boom}}', ['Boom']),
        },
        failingValues,
      );

      // The exploding `boom` frame yields nothing; `services` still expands.
      expect(serializeInstances(await search(catalog, 'checkout'))).toEqual([
        {
          id: 'services/{ServiceName}',
          title: '{{ServiceName}}',
          params: { ServiceName: 'checkout' },
        },
      ]);
    });

    it('returns an empty result when the signal is already aborted', async () => {
      const catalog = await makeCatalog(sampleFiles);
      expect(await catalog.find('', { signal: AbortSignal.abort() })).toEqual([]);
    });

    /** Captures the options the catalog hands the engine's `values`. */
    function capturingValues(capture: {
      opts?: Record<string, unknown>;
    }): DBViewMetadata['values'] {
      const impl = (opts: Record<string, unknown>) => {
        capture.opts = opts;
        return Promise.resolve([{ ServiceName: 'checkout' }]);
      };
      return impl as unknown as DBViewMetadata['values'];
    }

    it('bounds expansion to the default window and requests substring matching', async () => {
      const capture: { opts?: Record<string, unknown> } = {};
      const catalog = await makeCatalog(serviceFiles, capturingValues(capture));

      await search(catalog, 'check');

      expect(capture.opts?.match).toBe('substring');
      const timerange = capture.opts?.timerange as { start: number; end: number };
      // The resolved window spans the default bound's duration (re-resolved to
      // "now"), whatever DEFAULT_CATALOG_TIME_BOUND is set to.
      const fallback = DEFAULT_CATALOG_TIME_BOUND;
      const expectedMs = fallback === 'unbounded' ? 0 : fallback.end - fallback.start;
      expect(timerange.end - timerange.start).toBe(expectedMs);
    });

    it('omits the time filter when the bound is unbounded', async () => {
      const capture: { opts?: Record<string, unknown> } = {};
      const catalog = await makeCatalog(serviceFiles, capturingValues(capture));

      await catalog.find('check', {
        signal: new AbortController().signal,
        timeBound: 'unbounded',
      });

      expect(capture.opts).toHaveProperty('timerange', undefined);
    });

    it('re-resolves a relative window to its duration, ending at "now"', async () => {
      const capture: { opts?: Record<string, unknown> } = {};
      const catalog = await makeCatalog(serviceFiles, capturingValues(capture));

      const before = Date.now();
      await catalog.find('check', {
        signal: new AbortController().signal,
        // A stale-resolved relative range — the catalog must re-resolve it
        // against "now", not reuse its baked-in start/end.
        timeBound: resolveRelativeTimerange({ value: -1, unit: 'hours' }, 'now', 0),
      });
      const after = Date.now();

      const timerange = capture.opts?.timerange as { start: number; end: number };
      expect(timerange.end - timerange.start).toBe(60 * 60 * 1000);
      // The window ends at wall-clock "now", resolved fresh at search time.
      expect(timerange.end).toBeGreaterThanOrEqual(before);
      expect(timerange.end).toBeLessThanOrEqual(after);
    });

    it('uses an absolute window verbatim', async () => {
      const capture: { opts?: Record<string, unknown> } = {};
      const catalog = await makeCatalog(serviceFiles, capturingValues(capture));

      await catalog.find('check', {
        signal: new AbortController().signal,
        timeBound: { start: 1000, end: 2000 },
      });

      expect(capture.opts?.timerange).toEqual({ start: 1000, end: 2000 });
    });
  });

  describe('nav instances', () => {
    const files = {
      ...parameterized('services/{Service}/index', 'Service', { Service: 'service' }),
      '@frames/+/detections/index.frame.json': { view: { tables: { events: { table: {} } } } },
      ...parameterized('+/detections/{Workflow}/details', 'Workflow', { Workflow: 'workflow' }),
    };

    it.each(['index', 'details', 'nested/details'])(
      'enumerates a page-less frame at services/{Service}/%s',
      async (suffix) => {
        const catalog = await makeCatalog(
          {
            [`@frames/services/{Service}/${suffix}.frame.json`]: {
              view: { tables: {} },
              scope: { params: { Service: 'service' } },
            },
            '@frames/+/detections.page.json': { page: EMPTY_PAGE },
          },
          valuesFrom([{ service: 'cart' }]),
        );
        const controller = new AbortController();
        try {
          expect(
            await catalog.instances('services/{Service}', {
              sourceId: 'services/{Service}',
              scopeId: 'services/%7BService%7D',
              signal: controller.signal,
            }),
          ).toEqual([{ Service: 'cart' }]);
        } finally {
          controller.abort();
        }
      },
    );

    it('enumerates inherited namespace children under the bound host without suggestion expansion', async () => {
      const store = await createMemoryFrameStore(files);
      const scopes: Awaited<ReturnType<typeof store.resolveSharedView>>[] = [];
      const resolveShared = store.resolveSharedView.bind(store);
      vi.spyOn(store, 'resolveSharedView').mockImplementation(async (source, id) => {
        const shared = await resolveShared(source, id);
        scopes.push(shared);
        return shared;
      });
      const metadata = {
        ...emptyMetadata(),
        values: valuesFrom([
          { service: 'checkout', workflow: 'errors' },
          { service: 'cart', workflow: 'latency' },
        ]),
      };
      const values = vi.spyOn(metadata, 'values');
      const catalog = new FrameCatalog(store, createMockDBEngine({ metadata: () => metadata }));
      expect(await search(catalog, 'errors')).toEqual([]);
      expect(values.mock.calls.map(([options]) => options.fields)).toEqual([['service']]);
      values.mockClear();
      scopes.length = 0;
      expect(
        await catalog.instances('services/{Service}/+/detections/{Workflow}', {
          sourceId: '+/detections/{Workflow}',
          scopeId: 'services/checkout/+/detections/%7BWorkflow%7D',
          signal: new AbortController().signal,
        }),
      ).toEqual([{ Workflow: 'errors' }]);
      expect(values.mock.calls.map(([options]) => options.fields)).toEqual([['workflow']]);
      expect(scopes.map(sharedViewRecord)).toEqual([
        {
          params: {},
          bindings: { Service: 'checkout' },
          where: [],
          frameId: 'services/checkout/+/detections/%7BWorkflow%7D/details',
          hostFrameId: 'services/checkout',
          equals: { service: 'checkout' },
        },
      ]);
    });

    it('keeps host scopes separate and preserves encoded parent values', async () => {
      const store = await createMemoryFrameStore(files);
      const scopeSpy = vi.spyOn(store, 'resolveSharedView');
      const catalog = new FrameCatalog(
        store,
        createMockDBEngine({
          metadata: () => ({
            ...emptyMetadata(),
            values: valuesFrom([{ workflow: 'errors' }]),
          }),
        }),
      );
      for (const host of ['checkout', 'GET%20%2Fapi%2B']) {
        await catalog.instances('services/{Service}/+/detections/{Workflow}', {
          sourceId: '+/detections/{Workflow}',
          scopeId: `services/${host}/+/detections/%7BWorkflow%7D`,
          signal: new AbortController().signal,
        });
      }
      expect(scopeSpy.mock.calls.map(([, id]) => id)).toEqual([
        'services/checkout/+/detections/%7BWorkflow%7D/details',
        'services/GET%20%2Fapi%2B/+/detections/%7BWorkflow%7D/details',
      ]);
    });

    it('uses the view and parameter columns resolved under a more specific inherited layer', async () => {
      const store = await createMemoryFrameStore({
        ...files,
        '@frames/services/checkout/+/detections/{Workflow}/details.frame.json': {
          view: { tables: {} },
          scope: { params: { Workflow: 'checkout_workflow' } },
        },
      });
      const compileSpy = vi.spyOn(store, 'getViewNode');
      const catalog = new FrameCatalog(
        store,
        createMockDBEngine({
          metadata: () => ({
            ...emptyMetadata(),
            values: valuesFrom([{ service: 'checkout', checkout_workflow: 'local' }]),
          }),
        }),
      );
      expect(
        await catalog.instances('services/{Service}/+/detections/{Workflow}', {
          sourceId: '+/detections/{Workflow}',
          scopeId: 'services/checkout/+/detections/%7BWorkflow%7D',
          signal: new AbortController().signal,
        }),
      ).toEqual([{ Workflow: 'local' }]);
      expect(compileSpy.mock.calls).toEqual([
        ['services/checkout/+/detections/{Workflow}/details'],
      ]);
    });

    it('scopes nested ordinary branches to their bound parent', async () => {
      const store = await createMemoryFrameStore({
        ...parameterized('services/{Service}/index', 'Service', { Service: 'service' }),
        ...parameterized('services/{Service}/operations/{Operation}', 'Operation', {
          Operation: 'operation',
        }),
      });
      const scopeSpy = vi.spyOn(store, 'resolveSharedView');
      const engine = createMockDBEngine({
        metadata: () => ({
          ...emptyMetadata(),
          values: valuesFrom([
            { service: 'cart', operation: 'GET' },
            { service: 'checkout', operation: 'POST' },
          ]),
        }),
      });
      const discoverSpy = vi.spyOn(engine, 'discover');
      const catalog = new FrameCatalog(store, engine);
      expect(
        await catalog.instances('services/{Service}/operations/{Operation}', {
          sourceId: 'services/{Service}/operations/{Operation}',
          scopeId: 'services/cart/operations/%7BOperation%7D',
          signal: new AbortController().signal,
        }),
      ).toEqual([{ Operation: 'GET' }]);
      expect((await scopeSpy.mock.results[0]!.value).equals).toEqual({ service: 'cart' });
      // The view binds Service; the lookup applies its column comparison.
      const invocations = discoverSpy.mock.calls.map(([instance]) => instance.invocation);
      expect(invocations.map((invocation) => invocation.parameterized.scope.params)).toEqual([{}]);
      expect(invocations.map((invocation) => invocation.values.params)).toEqual([
        { Service: 'cart' },
      ]);
    });
  });

  describe('parameterized expansion alongside direct matches', () => {
    it('expands even when many direct frames match, appending after them', async () => {
      const values = vi.fn(valuesFrom([{ ServiceName: 'svc-live' }]));
      const files: Record<string, FrameFixtureFile> = {
        ...parameterized('services/{ServiceName}/index', '{{ServiceName}}', ['ServiceName']),
      };
      for (let i = 0; i < 20; i++) {
        Object.assign(files, navigable(`svc-${String(i).padStart(2, '0')}`, `Direct ${i}`));
      }
      const catalog = await makeCatalog(files, values as unknown as DBViewMetadata['values']);

      // A flood of direct matches never suppresses expansion — the palette
      // collapses the direct block, so instances stay reachable regardless.
      const results = await search(catalog, 'svc');
      expect(values).toHaveBeenCalledTimes(1);
      expect(results).toHaveLength(21);
      expect(serializeInstances(results.slice(20))).toEqual([
        {
          id: 'services/{ServiceName}',
          title: '{{ServiceName}}',
          params: { ServiceName: 'svc-live' },
        },
      ]);
    });
  });

  describe('search$ streaming', () => {
    it('emits direct matches first, then appends each lookup as it resolves', async () => {
      // Two parameterized frames whose lookups resolve under test control, plus
      // a direct frame. Emissions must be cumulative and append-only, in
      // resolution order — beta lands before alpha without reordering anything.
      const resolvers = new Map<string, (rows: Record<string, string>[]) => void>();
      const values = ((opts: { fields?: string[] }) =>
        new Promise((resolve) => {
          resolvers.set(opts.fields![0]!, resolve);
        })) as unknown as DBViewMetadata['values'];

      const catalog = await makeCatalog(
        {
          ...navigable('xylo', 'Xylo overview'),
          ...parameterized('alpha/{AlphaName}/index', '{{AlphaName}}', ['AlphaName']),
          ...parameterized('beta/{BetaName}/index', '{{BetaName}}', ['BetaName']),
        },
        values,
      );

      const emissions: FrameSearchEmission[] = [];
      const subscription = catalog
        .search$(new BehaviorSubject('xy'))
        .subscribe((emission) => emissions.push(emission));

      // Phase 1: the direct match emits alone — still pending — before any
      // lookup resolves.
      await vi.waitFor(() => expect(emissions).toHaveLength(1));
      expect(serializeFrames(emissions[0]!.entries)).toEqual([
        { id: 'xylo', title: 'Xylo overview' },
      ]);
      expect(emissions[0]!.pending).toBe(true);
      await vi.waitFor(() => expect(resolvers.size).toBe(2));

      // Beta resolves first: its instances append after the direct match.
      resolvers.get('BetaName')!([{ BetaName: 'xy-beta' }]);
      await vi.waitFor(() => expect(emissions).toHaveLength(2));
      expect(serializeInstances(emissions[1]!.entries)).toEqual([
        { id: 'xylo', title: 'Xylo overview', params: {} },
        { id: 'beta/{BetaName}', title: '{{BetaName}}', params: { BetaName: 'xy-beta' } },
      ]);
      expect(emissions[1]!.pending).toBe(true);

      // Alpha resolves last and appends — earlier rows keep their order, and
      // the final lookup settles `pending`.
      resolvers.get('AlphaName')!([{ AlphaName: 'xy-alpha' }]);
      await vi.waitFor(() => expect(emissions).toHaveLength(3));
      expect(serializeInstances(emissions[2]!.entries)).toEqual([
        { id: 'xylo', title: 'Xylo overview', params: {} },
        { id: 'beta/{BetaName}', title: '{{BetaName}}', params: { BetaName: 'xy-beta' } },
        { id: 'alpha/{AlphaName}', title: '{{AlphaName}}', params: { AlphaName: 'xy-alpha' } },
      ]);
      expect(emissions[2]!.pending).toBe(false);

      subscription.unsubscribe();
    });
  });

  describe('pages sharing a view source', () => {
    function page(title: string): PageDefinition {
      return { title, page: EMPTY_PAGE };
    }

    // A parameterized, data-only view source plus two pages that borrow it.
    const sharedViewFiles = {
      ...parameterized('services/{ServiceName}/index', 'Service', ['ServiceName']),
      '@frames/services/{ServiceName}/logs.page.json': page('Logs'),
      '@frames/services/{ServiceName}/errors.page.json': page('Errors'),
    };

    it('fetches param tuples once per view source and links every page that shares it', async () => {
      let calls = 0;
      const base = valuesFrom([{ ServiceName: 'checkout' }, { ServiceName: 'payments' }]);
      const counting = ((opts: Parameters<DBViewMetadata['values']>[0]) => {
        calls += 1;
        return base(opts);
      }) as DBViewMetadata['values'];

      // The view-source frame is itself navigable (overview); the two pages
      // borrow its view. All three share one (viewSource, columns) lookup.
      const catalog = await makeCatalog(sharedViewFiles, counting);
      const results = serializeInstances(await search(catalog, 'check'));

      // One distinct-tuple lookup for the shared view source — not one per page.
      expect(calls).toBe(1);
      // The matching tuple links to the overview frame and both pages, sorted by
      // frame id (services/checkout < .../errors < .../logs).
      expect(results).toEqual([
        { id: 'services/{ServiceName}', title: 'Service', params: { ServiceName: 'checkout' } },
        {
          id: 'services/{ServiceName}/errors',
          title: 'Errors',
          params: { ServiceName: 'checkout' },
        },
        {
          id: 'services/{ServiceName}/logs',
          title: 'Logs',
          params: { ServiceName: 'checkout' },
        },
      ]);
    });
  });

  describe('listing cache', () => {
    const sampleFiles = {
      ...navigable('services/checkout', 'Checkout Service'),
      ...navigable('services/payments', 'Payments'),
      ...navigable('dashboard', 'Overview'),
    };

    it('builds the query-independent listing once across queries', async () => {
      const store = await createMemoryFrameStore(sampleFiles);
      const catalog = new FrameCatalog(store, createMockDBEngine());
      // Reading the page documents is the listing's only fetch; while the
      // search stream is subscribed the listing is built once and each query
      // change filters it in memory rather than re-loading.
      const loadSpy = vi.spyOn(store, 'tryGetPageDocument');

      const query$ = new BehaviorSubject('');
      const emissions: FrameSearchEmission[] = [];
      const subscription = catalog
        .search$(query$)
        .subscribe((emission) => emissions.push(emission));

      await vi.waitFor(() => expect(emissions).toHaveLength(1));
      expect(serializeFrames(emissions[0]!.entries)).toEqual([
        { id: 'dashboard', title: 'Overview' },
        { id: 'services/checkout', title: 'Checkout Service' },
        { id: 'services/payments', title: 'Payments' },
      ]);

      // Typing further only narrows the cached listing — no extra load.
      query$.next('checkout');
      await vi.waitFor(() => expect(emissions).toHaveLength(2));
      expect(serializeFrames(emissions[1]!.entries)).toEqual([
        { id: 'services/checkout', title: 'Checkout Service' },
      ]);

      query$.next('pay');
      await vi.waitFor(() => expect(emissions).toHaveLength(3));

      // Once per page document in `sampleFiles`, and not again for the
      // narrowed queries.
      expect(loadSpy).toHaveBeenCalledTimes(3);
      subscription.unsubscribe();
    });
  });

  describe('autocomplete cache', () => {
    const serviceFiles = {
      ...parameterized('services/{ServiceName}/index', '{{ServiceName}}', ['ServiceName']),
    };

    it('compiles the view and builds the autocomplete once per frame across keystrokes', async () => {
      const store = await createMemoryFrameStore(serviceFiles);
      const compileSpy = vi.spyOn(store, 'getViewNode');
      const createMetadata = vi.fn(() => ({
        ...emptyMetadata(),
        values: valuesFrom([{ ServiceName: 'checkout' }, { ServiceName: 'checkers' }]),
      }));
      const catalog = new FrameCatalog(store, createMockDBEngine({ metadata: createMetadata }));

      const query$ = new BehaviorSubject('c');
      const emissions: FrameSearchEmission[] = [];
      const subscription = catalog
        .search$(query$)
        .subscribe((emission) => emissions.push(emission));

      // Each keystroke streams (direct phase, then the expansion appended); a
      // query is settled once its last expansion lookup has landed.
      const settled = async (previous: number) => {
        await vi.waitFor(() => {
          expect(emissions.length).toBeGreaterThan(previous);
          expect(emissions.at(-1)!.pending).toBe(false);
        });
        return emissions.length;
      };

      let seen = await settled(0);
      query$.next('ch');
      seen = await settled(seen);
      query$.next('che');
      await settled(seen);

      // One parameterized frame, three keystrokes: the standing subscription
      // keeps the catalog warm, so the view compiles and the autocomplete is
      // built once — not per keystroke.
      expect(compileSpy).toHaveBeenCalledTimes(1);
      expect(createMetadata).toHaveBeenCalledTimes(1);
      subscription.unsubscribe();
    });
  });

  describe('search$ cancellation', () => {
    const serviceFiles = {
      ...parameterized('services/{ServiceName}/index', '{{ServiceName}}', ['ServiceName']),
    };

    /** A `values` that records each call's signal and never resolves on its own. */
    function recordingValues(signals: AbortSignal[]): DBViewMetadata['values'] {
      const impl = (opts: { signal: AbortSignal }) => {
        signals.push(opts.signal);
        return new Promise<never>(() => {});
      };
      return impl as unknown as DBViewMetadata['values'];
    }

    it('aborts the in-flight expansion when the query changes', async () => {
      const signals: AbortSignal[] = [];
      const catalog = await makeCatalog(serviceFiles, recordingValues(signals));

      const query$ = new BehaviorSubject('check');
      const subscription = catalog.search$(query$).subscribe();

      await vi.waitFor(() => expect(signals).toHaveLength(1));
      expect(signals[0]!.aborted).toBe(false);

      // A new query supersedes the in-flight expansion: switchMap drops it and
      // its abort signal fires.
      query$.next('pay');
      await vi.waitFor(() => expect(signals[0]!.aborted).toBe(true));

      subscription.unsubscribe();
    });

    it('aborts the in-flight expansion when the subscription is torn down', async () => {
      const signals: AbortSignal[] = [];
      const catalog = await makeCatalog(serviceFiles, recordingValues(signals));

      const query$ = new BehaviorSubject('check');
      const subscription = catalog.search$(query$).subscribe();

      await vi.waitFor(() => expect(signals).toHaveLength(1));
      expect(signals[0]!.aborted).toBe(false);

      // Closing the palette unsubscribes, which must abort in-flight work.
      subscription.unsubscribe();
      expect(signals[0]!.aborted).toBe(true);
    });

    it('with a debounce, cancels the running lookup immediately on a new query', async () => {
      const signals: AbortSignal[] = [];
      const catalog = await makeCatalog(serviceFiles, recordingValues(signals));

      const query$ = new BehaviorSubject('check');
      const subscription = catalog.search$(query$, undefined, { debounceMs: 30 }).subscribe();

      // The first lookup fires only after the debounce elapses.
      await vi.waitFor(() => expect(signals).toHaveLength(1));
      expect(signals[0]!.aborted).toBe(false);

      // A new query aborts the in-flight lookup *synchronously* — not after
      // waiting out the next debounce — then schedules the next fire.
      query$.next('pay');
      expect(signals[0]!.aborted).toBe(true);
      expect(signals).toHaveLength(1);

      await vi.waitFor(() => expect(signals).toHaveLength(2));
      expect(signals[1]!.aborted).toBe(false);

      subscription.unsubscribe();
    });
  });

  describe('search$ time bound', () => {
    const serviceFiles = {
      ...parameterized('services/{ServiceName}/index', '{{ServiceName}}', ['ServiceName']),
    };

    /**
     * A `values` double that models a time filter: the in-window service is
     * always present, while the stale service surfaces only when the lookup is
     * unbounded (`timerange` undefined). Records each call's timerange so the
     * window threaded through the stream can be asserted.
     */
    function timeAwareValues(
      timeranges: ({ start: number; end: number } | undefined)[],
    ): DBViewMetadata['values'] {
      const impl = async (opts: {
        fields?: string[];
        timerange?: { start: number; end: number };
      }) => {
        timeranges.push(opts.timerange);
        const fields = opts.fields ?? [];
        const rows: Record<string, string>[] = opts.timerange
          ? [{ ServiceName: 'in-window' }]
          : [{ ServiceName: 'in-window' }, { ServiceName: 'stale' }];
        return rows.map((row) => Object.fromEntries(fields.map((field) => [field, row[field]!])));
      };
      return impl as unknown as DBViewMetadata['values'];
    }

    it('threads the time-bound stream and re-runs when it widens to unbounded', async () => {
      const timeranges: ({ start: number; end: number } | undefined)[] = [];
      const catalog = await makeCatalog(serviceFiles, timeAwareValues(timeranges));

      const query$ = new BehaviorSubject('s');
      const timeBound$ = new BehaviorSubject<CatalogTimeBound>(
        resolveRelativeTimerange({ value: -15, unit: 'minutes' }, 'now'),
      );
      const emissions: FrameSearchEmission[] = [];
      const subscription = catalog
        .search$(query$, timeBound$)
        .subscribe((emission) => emissions.push(emission));

      // Default bound: a 15m window is passed and only the in-window instance
      // comes back (the direct phase emits first — an empty list here — and
      // the expansion appends to it).
      await vi.waitFor(() =>
        expect(serializeInstances(emissions.at(-1)?.entries ?? [])).toEqual([
          {
            id: 'services/{ServiceName}',
            title: '{{ServiceName}}',
            params: { ServiceName: 'in-window' },
          },
        ]),
      );
      expect(timeranges[0]).toBeDefined();
      expect(timeranges[0]!.end - timeranges[0]!.start).toBe(15 * 60 * 1000);

      // "Search further": widening to unbounded re-runs the search with no time
      // filter, surfacing the stale instance too.
      timeBound$.next('unbounded');
      await vi.waitFor(() => expect(emissions.at(-1)!.entries).toHaveLength(2));
      expect(serializeInstances(emissions.at(-1)!.entries)).toEqual([
        {
          id: 'services/{ServiceName}',
          title: '{{ServiceName}}',
          params: { ServiceName: 'in-window' },
        },
        {
          id: 'services/{ServiceName}',
          title: '{{ServiceName}}',
          params: { ServiceName: 'stale' },
        },
      ]);
      expect(timeranges[1]).toBeUndefined();

      subscription.unsubscribe();
    });
  });
});
