import { describe, expect, it } from 'vitest';
import type { Table } from '@noemata/table/table.ts';
import { CANONICAL_DATASET, serviceDataset } from '../fixtures/datasets.ts';
import { tracesViewFrame } from '../fixtures/frames.ts';
import { probe, readProbeValue } from '../../../runner/probe_block.ts';
import { filterByService } from '../helpers/reference.ts';
import { withFrame } from '../helpers/scenario.ts';
import { tableToRows } from '../helpers/serialize_table.ts';
import type { GetSuiteContext } from '../suite_context.ts';

/**
 * Dataset-shape robustness: the render engine must handle no data, partial
 * data, and unexpected schemas (a query referencing a missing column) without
 * crashing — surfacing an error node instead.
 */
export function runScenariosSuite(get: GetSuiteContext): void {
  describe('data scenarios', () => {
    it('renders zero rows when no data is ingested', async () => {
      await withFrame(
        get,
        (data) => tracesViewFrame(data.tableName('traces')),
        async ({ harness, data }) => {
          const snapshot = await harness.settle(
            probe({ '@expr/query': `SELECT count(*) AS cnt FROM ${data.tableName('traces')}` }),
          );
          expect(harness.errors).toEqual([]);
          expect(tableToRows(readProbeValue<Table>(snapshot), { columns: ['cnt'] })).toEqual([
            { cnt: 0 },
          ]);
        },
      );
    });

    it('reflects only the ingested partial dataset', async () => {
      await withFrame(
        get,
        (data) => tracesViewFrame(data.tableName('traces')),
        async ({ harness, data }) => {
          await data.ingest(serviceDataset('web'));
          const snapshot = await harness.settle(
            probe({
              '@expr/query': `SELECT ServiceName, count(*) AS cnt FROM ${data.tableName('traces')} GROUP BY ServiceName ORDER BY ServiceName`,
            }),
          );
          expect(harness.errors).toEqual([]);
          const webCount = filterByService(CANONICAL_DATASET.spans, 'web').length;
          expect(
            tableToRows(readProbeValue<Table>(snapshot), { columns: ['ServiceName', 'cnt'] }),
          ).toEqual([{ ServiceName: 'web', cnt: webCount }]);
        },
      );
    });

    it('surfaces an error node for a query against a missing column', async () => {
      await withFrame(
        get,
        (data) => tracesViewFrame(data.tableName('traces')),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const snapshot = await harness.settle(
            probe({ '@expr/query': `SELECT NoSuchColumn FROM ${data.tableName('traces')}` }),
          );
          // The query fails; the engine represents it as an error rather than
          // throwing out of render — and the error must identify the offending
          // column, not just be "some error" (a typo'd table or a silent-NULL
          // database would otherwise pass vacuously).
          expect(snapshot.errorCount).toBeGreaterThanOrEqual(1);
          expect(errorChainMentions(harness.errors, 'NoSuchColumn')).toBe(true);
        },
      );
    });

    it('recovers when a later valid query renders after an error', async () => {
      await withFrame(
        get,
        (data) => tracesViewFrame(data.tableName('traces')),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const traces = data.tableName('traces');

          const bad = await harness.settle(
            probe({ '@expr/query': `SELECT NoSuchColumn FROM ${traces}` }),
          );
          expect(bad.errorCount).toBeGreaterThanOrEqual(1);

          // A subsequent valid render must clear the prior error node — the
          // snapshot's errorCount returns to 0 and the value resolves. (The
          // harness `errors` array is cumulative across settles, so we assert on
          // the snapshot, not on it.)
          const good = await harness.settle(
            probe({ '@expr/query': `SELECT count(*) AS cnt FROM ${traces}` }),
          );
          expect(good.errorCount).toBe(0);
          expect(tableToRows(readProbeValue<Table>(good), { columns: ['cnt'] })).toEqual([
            { cnt: CANONICAL_DATASET.spans.length },
          ]);
        },
      );
    });
  });
}

/** True if any error (walking its `cause` chain) mentions `needle`. */
function errorChainMentions(errors: readonly unknown[], needle: string): boolean {
  return errors.some((error) => {
    let current: { message?: unknown; cause?: unknown } | undefined = error as {
      message?: unknown;
      cause?: unknown;
    };
    for (let depth = 0; current && depth < 6; depth += 1) {
      if (String(current.message ?? '').includes(needle)) {
        return true;
      }
      current = current.cause as { message?: unknown; cause?: unknown } | undefined;
    }
    return false;
  });
}
