import { describe, expect, it } from 'vitest';
import type { Table } from '@noemata/table/table.ts';
import { MINUTE_MS, WINDOW_START_MS } from '../fixtures/clock.ts';
import { spanBatch } from '../fixtures/datasets.ts';
import { tracesViewFrame } from '../fixtures/frames.ts';
import { probe, readProbeValue } from '../../../runner/probe_block.ts';
import { withFrame } from '../helpers/scenario.ts';
import { tableToRows } from '../helpers/serialize_table.ts';
import type { GetSuiteContext } from '../suite_context.ts';

/**
 * Live data updates: data arrives over time and is reflected once the active
 * time range advances to cover it (the realistic re-query path — there is no
 * dedicated refresh trigger).
 */
export function runLiveUpdatesSuite(get: GetSuiteContext): void {
  describe('live data updates', () => {
    it('reflects newly-ingested rows after the timerange advances', async () => {
      const start = WINDOW_START_MS;
      const initialEnd = start + 5 * MINUTE_MS;
      const advancedEnd = start + 15 * MINUTE_MS;

      // Three groups, deliberately straddling the initial window so that a
      // dropped time-range filter is *observable* rather than masked:
      //   inRange      — inside [start, initialEnd): visible from the first query.
      //   aheadOfRange — ingested up front but timestamped after initialEnd, so
      //                  it is present in the table yet must be EXCLUDED at first;
      //                  were the filter dropped, the first count would over-count.
      //   arrivesLater — ingested only after the first settle: the live re-query path.
      const inRange = spanBatch({
        service: 'live',
        startMs: start,
        stepMs: MINUTE_MS,
        durationsMs: [10, 10, 10],
      });
      const aheadOfRange = spanBatch({
        service: 'live',
        startMs: start + 6 * MINUTE_MS,
        stepMs: MINUTE_MS,
        durationsMs: [10, 10],
      });
      const arrivesLater = spanBatch({
        service: 'live',
        startMs: start + 10 * MINUTE_MS,
        stepMs: MINUTE_MS,
        durationsMs: [10, 10],
      });

      await withFrame(
        get,
        (data) => tracesViewFrame(data.tableName('traces')),
        async ({ harness, data }) => {
          const traces = data.tableName('traces');
          await data.ingest(inRange);
          await data.ingest(aheadOfRange);

          const first = await harness.settle({
            '@block/context': {
              id: 'tr',
              extend: {
                _timerange: {
                  '@expr/state': { defaults: { start, end: initialEnd } },
                },
              },
              block: probe({ '@expr/query': `SELECT count(*) AS cnt FROM ${traces}` }),
            },
          });
          expect(harness.errors).toEqual([]);
          // `aheadOfRange` is already in the table but outside the active window,
          // so the count must reflect `inRange` alone — this is what proves the
          // time-range WHERE is actually applied (not just that ingest is visible).
          expect(tableToRows(readProbeValue<Table>(first), { columns: ['cnt'] })).toEqual([
            { cnt: inRange.spans.length },
          ]);

          // More data arrives, then the range widens to cover everything.
          await data.ingest(arrivesLater);
          harness.blockEngine
            .getContextById('tr')
            .setBindingValue('_timerange', { start, end: advancedEnd });
          const second = await harness.resettle();
          // The widened window now admits the originally-excluded `aheadOfRange`
          // rows as well as the newly-ingested `arrivesLater` rows.
          expect(tableToRows(readProbeValue<Table>(second), { columns: ['cnt'] })).toEqual([
            {
              cnt: inRange.spans.length + aheadOfRange.spans.length + arrivesLater.spans.length,
            },
          ]);
        },
      );
    });
  });
}
