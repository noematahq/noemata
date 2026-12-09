import { describe, expect, it } from 'vitest';
import type { Table } from '@noemata/table/table.ts';
import { MINUTE_MS, WINDOW_START_MS } from '../fixtures/clock.ts';
import { CANONICAL_DATASET } from '../fixtures/datasets.ts';
import {
  derivedFrameResolver,
  derivedImporterFrame,
  derivedTablesFrame,
} from '../fixtures/frames.ts';
import { createFrameHarness } from '../helpers/frame_harness.ts';
import { probe, readProbeValue } from '../../../runner/probe_block.ts';
import { tableToRows } from '../helpers/serialize_table.ts';
import type { GetSuiteContext } from '../suite_context.ts';

const SPANS = CANONICAL_DATASET.spans;
const SERVER_SPANS = SPANS.filter((span) => span.kind === 'server');
const SERVER_ERRORS = SERVER_SPANS.filter((span) => span.status === 'error');

/**
 * Derived view tables: an alias whose `table` names a sibling refines it,
 * inheriting its WHERE, timestamp and scalars. Database-facing because the
 * whole point is the SQL the chain compiles to — the accumulated predicate has
 * to filter, the inherited timestamp has to bucket, and each level has to read
 * the scalars of every level above it next to its own.
 */
export function runDerivedTablesSuite(get: GetSuiteContext): void {
  describe('derived view tables', () => {
    /** Ingest the canonical spans and open a harness on the derivation chain. */
    async function withChain(
      run: (harness: Awaited<ReturnType<typeof createFrameHarness>>) => Promise<void>,
      options?: { importSubset: string[] },
    ): Promise<void> {
      const { engine, conventions, createDataset } = get();
      const data = await createDataset();
      try {
        await data.ingest(CANONICAL_DATASET);
        const traces = data.tableName('traces');
        const serverKind = conventions.spanKind('server');
        const errorStatus = conventions.statusCode('error');
        const definition = options
          ? derivedImporterFrame(options.importSubset)
          : derivedTablesFrame(traces, serverKind, errorStatus);
        const harness = await createFrameHarness(engine, definition, {
          resolver: derivedFrameResolver(traces, serverKind, errorStatus),
        });
        try {
          await run(harness);
        } finally {
          harness.dispose();
        }
      } finally {
        await data.dispose();
      }
    }

    it('accumulates every ancestor predicate down the chain', async () => {
      await withChain(async (harness) => {
        const snapshot = await harness.settle(
          probe({
            '@expr/query': {
              from: 'server_errors',
              select: [{ as: { Cnt: 'count()' } }],
            },
          }),
        );
        expect(harness.errors).toEqual([]);
        expect(tableToRows(readProbeValue<Table>(snapshot), { columns: ['Cnt'] })).toEqual([
          { Cnt: SERVER_ERRORS.length },
        ]);
      });
      // The fixture is only meaningful if each level actually narrows.
      expect(SERVER_ERRORS.length).toBeGreaterThan(0);
      expect(SERVER_ERRORS.length).toBeLessThan(SERVER_SPANS.length);
      expect(SERVER_SPANS.length).toBeLessThan(SPANS.length);
    });

    it('exposes each level as its own queryable table', async () => {
      await withChain(async (harness) => {
        const snapshot = await harness.settle(
          probe({
            '@expr/query':
              'SELECT 1 AS ord, Rows AS cnt FROM spans ' +
              'UNION ALL SELECT 2 AS ord, ServerRows AS cnt FROM server_spans ' +
              'UNION ALL SELECT 3 AS ord, ServerRows AS cnt FROM server_errors ' +
              'ORDER BY ord',
          }),
        );
        expect(harness.errors).toEqual([]);
        expect(
          tableToRows(readProbeValue<Table>(snapshot), {
            columns: ['ord', 'cnt'],
            sortBy: ['ord'],
          }),
        ).toEqual([
          { ord: 1, cnt: SPANS.length },
          { ord: 2, cnt: SERVER_SPANS.length },
          { ord: 3, cnt: SERVER_ERRORS.length },
        ]);
      });
    });

    it('reads the inherited scalars next to the ones each level adds', async () => {
      await withChain(async (harness) => {
        const snapshot = await harness.settle(
          probe({
            '@expr/query':
              "SELECT DISTINCT 'root' AS src, Level AS lvl FROM spans " +
              "UNION ALL SELECT DISTINCT 'mid' AS src, Level AS lvl FROM server_spans " +
              "UNION ALL SELECT DISTINCT 'leaf' AS src, concat(Level, '/', ErrorLevel) AS lvl " +
              'FROM server_errors ORDER BY src',
          }),
        );
        expect(harness.errors).toEqual([]);
        expect(
          tableToRows(readProbeValue<Table>(snapshot), {
            columns: ['src', 'lvl'],
            sortBy: ['src'],
          }),
        ).toEqual([
          // Only the leaf declares `ErrorLevel`; every level reads the root's `Level`.
          { src: 'leaf', lvl: 'all/errors' },
          { src: 'mid', lvl: 'all' },
          { src: 'root', lvl: 'all' },
        ]);
      });
    });

    it('inherits the timestamp, so the active window scopes a derived table', async () => {
      // The window filter the runtime auto-injects is built from the binding's
      // `timestamp` — which only `spans` declares — so a narrowed window must
      // reach `server_spans` for this count to drop.
      const start = WINDOW_START_MS;
      const end = WINDOW_START_MS + 11 * MINUTE_MS;
      const expected = SERVER_SPANS.filter(
        (span) => span.startMs >= start && span.startMs < end,
      ).length;

      await withChain(async (harness) => {
        const snapshot = await harness.settle({
          '@block/context': {
            extend: { _timerange: { '@expr/literal': { start, end } } },
            block: probe({
              '@expr/query': { from: 'server_spans', select: [{ as: { Cnt: 'count()' } }] },
            }),
          },
        });
        expect(harness.errors).toEqual([]);
        expect(tableToRows(readProbeValue<Table>(snapshot), { columns: ['Cnt'] })).toEqual([
          { Cnt: expected },
        ]);
      });
      // Only meaningful if the window actually excludes some server spans.
      expect(expected).toBeGreaterThan(0);
      expect(expected).toBeLessThan(SERVER_SPANS.length);
    });

    it('imports a derived table without its parents', async () => {
      await withChain(
        async (harness) => {
          const snapshot = await harness.settle(
            probe({
              '@expr/query': { from: 'server_errors', select: [{ as: { Cnt: 'count()' } }] },
            }),
          );
          expect(harness.errors).toEqual([]);
          // The importer never sees `spans` or `server_spans`, yet the alias it
          // did select still carries both of their predicates.
          expect(tableToRows(readProbeValue<Table>(snapshot), { columns: ['Cnt'] })).toEqual([
            { Cnt: SERVER_ERRORS.length },
          ]);
        },
        { importSubset: ['server_errors'] },
      );
    });
  });
}
