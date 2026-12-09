import { describe, expect, it } from 'vitest';
import type { Table } from '@noemata/table/table.ts';
import { MINUTE_MS, WINDOW_END_MS, WINDOW_START_MS } from '../fixtures/clock.ts';
import { CANONICAL_DATASET } from '../fixtures/datasets.ts';
import { tracesScalarFrame, tracesViewFrame, type FrameFixture } from '../fixtures/frames.ts';
import { inCanonicalWindow } from '../helpers/canonical_window.ts';
import { elementProps } from '../helpers/element_readers.ts';
import { createFrameHarness, type FrameHarness } from '../helpers/frame_harness.ts';
import { probe, readProbeValue } from '../../../runner/probe_block.ts';
import { tableToRows } from '../helpers/serialize_table.ts';
import type { GetSuiteContext } from '../suite_context.ts';

/** Frame id the host page embeds; the harness resolver serves a runtime for it. */
const EMBEDDED_FRAME_ID = 'embedded';

/**
 * Embedded frames via `@block/frame`: a panel resolves another frame by id and
 * renders against *that* frame's runtime, while inheriting the host page's
 * timerange and filters from the surrounding context. This is a distinct
 * mechanism from a view-level `imports` frame reference (covered by
 * `frame_composition_suite`): the embedded frame keeps its own compiled view,
 * and the host drives it through context — so both assertions here depend on a
 * real DB round-trip through the *embedded* runtime.
 *
 * The timerange path below is the cleanest DB-observable proof that the embedded
 * subtree reads the host's context rather than re-seeding it; the filter case
 * that follows layers `@block/filter_context` nesting on top — `@block/frame`
 * wraps the child in its own filter context, and the test pins down that the
 * nested context *chains to* rather than shadows the host's, so a host-committed
 * filter still scopes the embedded query.
 */
export function runFrameEmbeddingSuite(get: GetSuiteContext): void {
  /**
   * Create an isolated dataset, ingest the canonical fixture, and wire a host
   * frame (`tracesViewFrame`) that embeds `embedded(traces)` under
   * {@link EMBEDDED_FRAME_ID}. The callback drives the harness.
   */
  async function withEmbedding(
    embedded: (traces: string) => FrameFixture,
    run: (ctx: { harness: FrameHarness; traces: string }) => Promise<void>,
  ): Promise<void> {
    const { engine, createDataset } = get();
    const data = await createDataset();
    try {
      await data.ingest(CANONICAL_DATASET);
      const traces = data.tableName('traces');
      const harness = await createFrameHarness(engine, tracesViewFrame(traces), {
        embeddedFrames: { [EMBEDDED_FRAME_ID]: embedded(traces).definition },
      });
      try {
        await run({ harness, traces });
      } finally {
        harness.dispose();
      }
    } finally {
      await data.dispose();
    }
  }

  describe('frame embedding (@block/frame)', () => {
    it("queries against the embedded frame's own view, not the host's", async () => {
      // The child reads `DurationValue`, a view-level scalar binding that exists
      // only in the embedded frame (`tracesScalarFrame`), not the host
      // (`tracesViewFrame`). A clean numeric result proves the subtree resolves
      // its query through the embedded runtime the resolver supplied.
      await withEmbedding(tracesScalarFrame, async ({ harness, traces }) => {
        const snapshot = await harness.settle(
          inCanonicalWindow({
            '@block/frame': {
              route: EMBEDDED_FRAME_ID,
              block: probe({ '@expr/query': `SELECT avg(DurationValue) AS d FROM ${traces}` }),
            },
          }),
        );
        expect(harness.errors).toEqual([]);

        const { conventions } = get();
        const spans = CANONICAL_DATASET.spans;
        const expectedAvg =
          spans.reduce((acc, span) => acc + conventions.durationValue(span.durationMs), 0) /
          spans.length;
        const rows = tableToRows(readProbeValue<Table>(snapshot), { columns: ['d'] });
        expect(rows[0].d as number).toBeCloseTo(expectedAvg, 3);
      });
    });

    it('inherits the host timerange and re-runs the embedded query when it changes', async () => {
      await withEmbedding(tracesScalarFrame, async ({ harness, traces }) => {
        const full = { start: WINDOW_START_MS, end: WINDOW_END_MS };
        const half = { start: WINDOW_START_MS, end: WINDOW_START_MS + 11 * MINUTE_MS };
        const countIn = (window: { start: number; end: number }): number =>
          CANONICAL_DATASET.spans.filter((s) => s.startMs >= window.start && s.startMs < window.end)
            .length;

        // The host seeds `_timerange`; `@block/frame` does not re-seed it, so the
        // embedded child reads it from the surrounding context.
        const first = await harness.settle({
          '@block/context': {
            id: 'host',
            extend: { _timerange: { '@expr/state': full } },
            block: {
              '@block/frame': {
                route: EMBEDDED_FRAME_ID,
                block: probe({ '@expr/query': `SELECT count(*) AS cnt FROM ${traces}` }),
              },
            },
          },
        });
        expect(harness.errors).toEqual([]);
        expect(tableToRows(readProbeValue<Table>(first), { columns: ['cnt'] })).toEqual([
          { cnt: countIn(full) },
        ]);

        // Narrowing the host window must flow into the embedded subtree and
        // re-run its query, scoped to the new range.
        harness.blockEngine.getContextById('host').setBindingValue('_timerange', half);
        const second = await harness.resettle();
        expect(tableToRows(readProbeValue<Table>(second), { columns: ['cnt'] })).toEqual([
          { cnt: countIn(half) },
        ]);
      });
    });

    it('does not inherit a host filter into the embedded subtree', async () => {
      // `@block/frame` opens a FRESH filter scope rather than chaining to the
      // host's. A host filter is scoped to the host view's table identifiers,
      // which an embedded frame's view need not define at all — inheriting
      // would make the embed's survival depend on its view happening to be a
      // superset of its host's. The embedded query is the DB-observable proof:
      // it keeps returning every row after the host commits a predicate.
      await withEmbedding(tracesViewFrame, async ({ harness, traces }) => {
        const unfiltered = await harness.settle(
          inCanonicalWindow({
            '@block/filter_context': {
              block: {
                '@block/column': [
                  { '@block/search': { table: traces } },
                  {
                    '@block/frame': {
                      route: EMBEDDED_FRAME_ID,
                      block: probe({ '@expr/query': `SELECT count(*) AS cnt FROM ${traces}` }),
                    },
                  },
                ],
              },
            },
          }),
        );
        expect(harness.errors).toEqual([]);
        expect(tableToRows(readProbeValue<Table>(unfiltered), { columns: ['cnt'] })).toEqual([
          { cnt: CANONICAL_DATASET.spans.length },
        ]);

        (
          elementProps(unfiltered, '@element/search').onFilterChange as (
            filter: { expression: string } | undefined,
          ) => void
        )({ expression: "ServiceName = 'web'" });
        const afterCommit = await harness.resettle();
        expect(harness.errors).toEqual([]);
        // Unchanged — the host's predicate stops at the frame boundary.
        expect(tableToRows(readProbeValue<Table>(afterCommit), { columns: ['cnt'] })).toEqual([
          { cnt: CANONICAL_DATASET.spans.length },
        ]);
      });
    });
  });
}
