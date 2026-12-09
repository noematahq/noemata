import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { FrameCatalog } from '../../../store/frame_catalog.ts';
import { DEFAULT_CATALOG_TIME_BOUND, type FrameEntry } from '../../../store/frame_store_types.ts';
import { createMemoryFrameStore, type FrameFixtureFile } from '../../frame_fixture.ts';
import { search } from '../helpers/catalog_search.ts';
import { MINUTE_MS, WINDOW_START_MS } from '../fixtures/clock.ts';
import { CANONICAL_DATASET, spanBatch } from '../fixtures/datasets.ts';
import type { GetSuiteContext } from '../suite_context.ts';

const EMPTY_PAGE: Block = { '@block/fragment': null };

/**
 * A concrete listing frame plus a `{ServiceName}`-parameterized child over
 * `traces`, each with the page that makes its route listable.
 */
function serviceFrames(traces: string): Record<string, FrameFixtureFile> {
  return {
    '@frames/services/index.frame.json': {
      view: { tables: { [traces]: { table: { timestamp: 'Timestamp' } } } },
    },
    '@frames/services/index.page.json': { title: 'Services', page: EMPTY_PAGE },
    '@frames/services/{ServiceName}/index.frame.json': {
      scope: { params: ['ServiceName'] },
      view: { tables: { [traces]: { table: { timestamp: 'Timestamp' } } } },
    },
    '@frames/services/{ServiceName}/index.page.json': {
      title: '{{ServiceName}}',
      page: EMPTY_PAGE,
    },
  };
}

function serialize(entries: FrameEntry[]) {
  return entries.map((entry) => ({
    id: entry.id,
    title: entry.title,
    params: entry.params ?? {},
  }));
}

/**
 * Frame-catalog expansion end-to-end: a parameterized frame's instances are the
 * distinct param-column values of its view, queried against the real
 * engine. Exercises {@link FrameStore.getViewNode} → the parameterized view of the
 * shared scope → the engine's distinct-value lookup, plus the catalog's prefix gating,
 * concrete-override dedup, and sorting. Database contract — the instances must
 * reflect rows actually present in the ingested data.
 */
export function runCatalogExpansionSuite(get: GetSuiteContext): void {
  /** Ingest the canonical dataset, then run `use` against a catalog over `files`. */
  async function withCatalog<T>(
    files: (traces: string) => Record<string, FrameFixtureFile>,
    use: (catalog: FrameCatalog) => Promise<T>,
  ): Promise<T> {
    const { engine, createDataset } = get();
    const data = await createDataset();
    try {
      await data.ingest(CANONICAL_DATASET);
      const traces = data.tableName('traces');
      const store = await createMemoryFrameStore(files(traces), { dialect: engine.viewDialect });
      using catalog = new FrameCatalog(store, engine);
      return await use(catalog);
    } finally {
      await data.dispose();
    }
  }

  describe('frame catalog expansion', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('expands a parameterized frame into one instance per matching service', async () => {
      await withCatalog(serviceFrames, async (catalog) => {
        // The canonical dataset has services api/db/web; the `web` prefix
        // resolves a single concrete instance from real distinct values.
        expect(serialize(await search(catalog, 'web'))).toEqual([
          {
            id: 'services/{ServiceName}',
            title: '{{ServiceName}}',
            params: { ServiceName: 'web' },
          },
        ]);
      });
    });

    it('substring-filters the expanded instances against the live column', async () => {
      await withCatalog(serviceFrames, async (catalog) => {
        // Only `api` contains `a`; `db`/`web` are filtered out by the engine.
        expect(serialize(await search(catalog, 'a'))).toEqual([
          {
            id: 'services/{ServiceName}',
            title: '{{ServiceName}}',
            params: { ServiceName: 'api' },
          },
        ]);
      });
    });

    it('does not expand on an empty query — lists only the concrete frame', async () => {
      await withCatalog(serviceFrames, async (catalog) => {
        expect(serialize(await search(catalog, ''))).toEqual([
          { id: 'services', title: 'Services', params: {} },
        ]);
      });
    });

    it('lets a concrete override shadow the dynamic instance at the same id', async () => {
      await withCatalog(
        (traces) => ({
          ...serviceFrames(traces),
          '@frames/services/web.frame.json': {
            view: { tables: { [traces]: { table: { timestamp: 'Timestamp' } } } },
          },
          '@frames/services/web.page.json': { title: 'Web (pinned)', page: EMPTY_PAGE },
        }),
        async (catalog) => {
          // `web` is a real distinct value, so the dynamic frame would expand to
          // it — but the concrete `services/web` owns that id and wins.
          expect(serialize(await search(catalog, 'web'))).toEqual([
            { id: 'services/web', title: 'Web (pinned)', params: {} },
          ]);
        },
      );
    });

    it('applies the default time window against the live engine', async () => {
      const { engine, createDataset } = get();
      const data = await createDataset();
      try {
        // Size the fixtures off the actual default window so this stays correct
        // however DEFAULT_CATALOG_TIME_BOUND is tuned: one service active inside
        // it, one well outside (3× the window back). Timestamps are explicit
        // (not wall-clock), anchored to a fixed `now` we pin below so the
        // relative window resolves deterministically.
        const windowMs =
          DEFAULT_CATALOG_TIME_BOUND === 'unbounded'
            ? 60 * MINUTE_MS
            : DEFAULT_CATALOG_TIME_BOUND.end - DEFAULT_CATALOG_TIME_BOUND.start;
        const now = WINDOW_START_MS + 10 * windowMs;
        await data.ingest({
          spans: [
            ...spanBatch({
              service: 'recent-svc',
              startMs: now - Math.floor(windowMs / 2),
              stepMs: 1000,
              durationsMs: [10, 20],
            }).spans,
            ...spanBatch({
              service: 'stale-svc',
              startMs: now - 3 * windowMs,
              stepMs: 1000,
              durationsMs: [10, 20],
            }).spans,
          ],
        });
        const traces = data.tableName('traces');
        const store = await createMemoryFrameStore(serviceFrames(traces), {
          dialect: engine.viewDialect,
        });
        using catalog = new FrameCatalog(store, engine);

        // Pin "now" so the default relative window resolves deterministically.
        // Ingestion ran first against the real clock; only the catalog's window
        // resolution needs the fixed reference.
        vi.spyOn(Date, 'now').mockReturnValue(now);
        const signal = new AbortController().signal;

        // The default window excludes `stale-svc` (active well before it)...
        expect(serialize(await catalog.find('svc', { signal }))).toEqual([
          {
            id: 'services/{ServiceName}',
            title: '{{ServiceName}}',
            params: { ServiceName: 'recent-svc' },
          },
        ]);

        // ...but an unbounded search surfaces both.
        expect(serialize(await catalog.find('svc', { signal, timeBound: 'unbounded' }))).toEqual([
          {
            id: 'services/{ServiceName}',
            title: '{{ServiceName}}',
            params: { ServiceName: 'recent-svc' },
          },
          {
            id: 'services/{ServiceName}',
            title: '{{ServiceName}}',
            params: { ServiceName: 'stale-svc' },
          },
        ]);
      } finally {
        await data.dispose();
      }
    });
  });
}
