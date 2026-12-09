import { describe, expect, it } from 'vitest';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { PageDefinition } from '@noemata/frames-schema/document/page_definition.ts';
import type {
  FrameDefinitionOverride,
  PageDefinitionOverride,
} from '@noemata/frames-schema/override/frame_definition_override.ts';
import type { Table } from '@noemata/table/table.ts';
import { FrameCatalog } from '../../../store/frame_catalog.ts';
import type { FrameStore } from '../../../store/frame_store.ts';
import {
  createFrameFixture,
  createMemoryFrameStore,
  type FrameFixtureFile,
} from '../../frame_fixture.ts';
import { CANONICAL_DATASET, COUNTER_METRIC, canonicalMetricSeries } from '../fixtures/datasets.ts';
import { search } from '../helpers/catalog_search.ts';
import { createStoreFrameHarness } from '../helpers/frame_harness.ts';
import { probe, readProbeValue } from '../../../runner/probe_block.ts';
import { tableToRows } from '../helpers/serialize_table.ts';
import type { GetSuiteContext } from '../suite_context.ts';

const FRAME = '@frames/services/index.frame.json';
const OVERRIDES = '@frames/services/index.frame.overrides.json';
const PAGE = '@frames/services/index.page.json';
const PAGE_OVERRIDES = '@frames/services/index.page.overrides.json';
const PARAM_FRAME = '@frames/services/{ServiceName}/index.frame.json';
const PARAM_PAGE = '@frames/services/{ServiceName}/index.page.json';
const PARAM_PAGE_OVERRIDES = '@frames/services/{ServiceName}/index.page.overrides.json';

const EMPTY_PAGE: Block = { '@block/fragment': null };

const SPANS = CANONICAL_DATASET.spans;
const SERVER_SPANS = SPANS.filter((span) => span.kind === 'server');

/**
 * `.overrides` overlays end-to-end. Database-facing because the question is whether
 * the merged definition reaches the SQL that runs: a unit test can prove the
 * merge, but only a real round-trip proves the merged view compiles, filters in
 * the database, and substitutes the overlay's scalars.
 *
 * The listing-first tests guard a cache-ordering hazard: {@link FrameCatalog}
 * reads documents through the store's bulk path and shares that cache with
 * rendering, so a bulk read that dropped the overlay would hand an
 * un-overridden frame to every later render.
 */
export function runOverlaysSuite(get: GetSuiteContext): void {
  describe('frame overlays', () => {
    /**
     * A base view over all spans, plus an overlay narrowing it to server spans
     * and redefining the `Tier` scalar. Both halves of the merge are observable
     * in SQL — the overlay's `where` has to filter rows in the database and its
     * `with` has to win the substitution — while the base's `table` and
     * `timestamp`, which the overlay never names, have to survive for the query
     * to compile at all.
     */
    function overlaidFiles(traces: string, serverKind: string): Record<string, FrameFixtureFile> {
      return {
        [FRAME]: {
          view: {
            tables: {
              spans: { table: { from: traces, timestamp: 'Timestamp', with: { Tier: "'base'" } } },
            },
          },
        } satisfies FrameDefinition,
        [OVERRIDES]: {
          view: {
            tables: {
              spans: {
                table: { where: `SpanKind = '${serverKind}'`, with: { Tier: "'overrides'" } },
              },
            },
          },
        } satisfies FrameDefinitionOverride,
        // The page makes the route listable, and its own overlay is what the
        // listing shows a retuned title from.
        [PAGE]: { title: 'Services', page: EMPTY_PAGE } satisfies PageDefinition,
        [PAGE_OVERRIDES]: { title: 'Services (retuned)' } satisfies PageDefinitionOverride,
      };
    }

    /** Ingest the canonical spans, then run `use` against a store over `files`. */
    async function withStore(
      files: (traces: string, serverKind: string) => Record<string, FrameFixtureFile>,
      use: (store: FrameStore, catalog: FrameCatalog) => Promise<void>,
    ): Promise<void> {
      const { engine, conventions, createDataset } = get();
      const data = await createDataset();
      try {
        await data.ingest(CANONICAL_DATASET);
        const workspace = await createFrameFixture(
          files(data.tableName('traces'), conventions.spanKind('server')),
        );
        const store = workspace.store({ dialect: engine.viewDialect });
        using catalog = new FrameCatalog(store, engine);
        await use(store, catalog);
      } finally {
        await data.dispose();
      }
    }

    /**
     * Render `services` as the app would — resolved through the store, so the
     * overlay merges — and read back the view's `Tier` scalar with the row count
     * its `where` admits. Without the overlay this reads `base` over every span.
     */
    async function renderTier(store: FrameStore): Promise<unknown[]> {
      const harness = await createStoreFrameHarness(get().engine, store, 'services');
      try {
        const snapshot = await harness.settle(
          probe({ '@expr/query': 'SELECT Tier AS tier, count(*) AS cnt FROM spans GROUP BY tier' }),
        );
        expect(harness.errors).toEqual([]);
        return tableToRows(readProbeValue<Table>(snapshot), { columns: ['tier', 'cnt'] });
      } finally {
        harness.dispose();
      }
    }

    it('renders base ⊕ overrides against the engine', async () => {
      // The row count only witnesses the overlay's WHERE while the fixture
      // actually narrows — otherwise this passes with the WHERE dropped.
      expect(SERVER_SPANS.length).toBeGreaterThan(0);
      expect(SERVER_SPANS.length).toBeLessThan(SPANS.length);

      await withStore(overlaidFiles, async (store) => {
        // The overlay's WHERE filtered rows in the database and its scalar won
        // the substitution, while the base's table and timestamp survived.
        expect(await renderTier(store)).toEqual([{ tier: 'overrides', cnt: SERVER_SPANS.length }]);
      });
    });

    it('keeps the overlay after a catalog listing has read the frame in bulk', async () => {
      await withStore(overlaidFiles, async (store, catalog) => {
        // Browsing fills the shared document cache through the bulk read path
        // first — exactly the order that used to drop the overlay.
        await search(catalog, '');
        expect(await renderTier(store)).toEqual([{ tier: 'overrides', cnt: SERVER_SPANS.length }]);
      });
    });

    /**
     * An overlay adding a **measure** to a `timeseries` table. Its `with` accepts
     * one, which the type system alone would let ship untested: a measure that
     * merged as an opaque object rather than a measure binding compiles to
     * nothing, and the panel reading it fails on an unresolvable name.
     */
    function measureOverlayFiles(metricsSum: string): Record<string, FrameFixtureFile> {
      return {
        [FRAME]: {
          view: {
            tables: {
              samples: {
                timeseries: {
                  from: metricsSum,
                  timestamp: 'TimeUnix',
                  identity: ['ServiceName', 'ResourceAttributes', 'MetricName', 'Attributes'],
                  accumulation_start: 'StartTimeUnix',
                },
              },
            },
          },
        } satisfies FrameDefinition,
        [OVERRIDES]: {
          view: {
            tables: {
              samples: {
                timeseries: {
                  with: {
                    Increase: {
                      counter: {
                        value: 'Value',
                        where: `MetricName = '${COUNTER_METRIC}'`,
                        temporality: 'cumulative',
                      },
                    },
                  },
                },
              },
            },
          },
        } satisfies FrameDefinitionOverride,
      };
    }

    it('lowers a measure an overlay adds to the base timeseries table', async () => {
      const expected = canonicalMetricSeries(COUNTER_METRIC).reduce(
        (total, series) =>
          total +
          series.samples.reduce(
            (rise, sample, index) =>
              index === 0
                ? rise
                : rise + Math.max(0, sample.value - series.samples[index - 1].value),
            0,
          ),
        0,
      );
      expect(expected).toBeGreaterThan(0);

      const { engine, createDataset } = get();
      const data = await createDataset();
      try {
        await data.ingest(CANONICAL_DATASET);
        const store = await createMemoryFrameStore(
          measureOverlayFiles(data.tableName('metricsSum')),
          { dialect: engine.viewDialect },
        );
        const harness = await createStoreFrameHarness(engine, store, 'services');
        try {
          const snapshot = await harness.settle(
            probe({ '@expr/query': 'SELECT Increase AS increase FROM samples' }),
          );
          expect(harness.errors).toEqual([]);
          expect(tableToRows(readProbeValue<Table>(snapshot), { columns: ['increase'] })).toEqual([
            { increase: expected },
          ]);
        } finally {
          harness.dispose();
        }
      } finally {
        await data.dispose();
      }
    });

    it('lists the overlaid page title', async () => {
      await withStore(overlaidFiles, async (_store, catalog) => {
        const entries = await search(catalog, '');
        expect(entries.map((entry) => entry.title)).toEqual(['Services (retuned)']);
      });
    });

    it('applies an overlay on a parameterized frame to every expanded instance', async () => {
      // An overlay keys off its base file's path, and a parameterized frame is a
      // single file — so it retunes every instance at once. (An overlay parked at
      // a concrete instance path has no base file, so it is an orphan rather than
      // a per-instance override.)
      await withStore(
        (traces) => ({
          [PARAM_FRAME]: {
            scope: { params: ['ServiceName'] },
            view: { tables: { [traces]: { table: { timestamp: 'Timestamp' } } } },
          } satisfies FrameDefinition,
          [PARAM_PAGE]: { title: '{{ServiceName}}', page: EMPTY_PAGE } satisfies PageDefinition,
          [PARAM_PAGE_OVERRIDES]: {
            title: 'Retuned {{ServiceName}}',
          } satisfies PageDefinitionOverride,
        }),
        async (_store, catalog) => {
          const entries = await search(catalog, 'web');
          expect(
            entries.map((entry) => ({ title: entry.title, params: entry.params ?? {} })),
          ).toEqual([{ title: 'Retuned {{ServiceName}}', params: { ServiceName: 'web' } }]);
        },
      );
    });
  });
}
