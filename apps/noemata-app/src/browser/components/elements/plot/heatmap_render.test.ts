import { describe, expect, test } from 'vitest';
import * as Plot from '@observablehq/plot';
import { Table } from '@noemata/table/table.ts';
import { BUCKET_END } from '@noemata/frames/shared/blocks/nodes/blocks/plot/marks/mark.ts';
import type { MarkWithDataTable } from '@noemata/frames/shared/blocks/nodes/blocks/plot/mark_with_data_table.ts';
import { toPlotMark } from './to_plot_mark.ts';

// @vitest-environment jsdom
// End-to-end Plot render assertion for the heatmap-over-time path.
// `Plot.rectX` + numeric `interval` on a utc x scale inflates the
// auto-domain to ~140 years (Plot quirk: `maybeInterval(number)`
// routes to `numberInterval`, which feeds the scale a domain in raw
// ms units rather than time-aware floor/offset). The reducer
// sidesteps this by materializing an end-of-bucket column under
// `BUCKET_END`; `toPlotMark` rewrites `{ x, interval }` into
// `{ x1, x2 }` before handing it to `Plot.rectX`.

describe('heatmap render (rectX dispatch)', () => {
  test('toPlotMark with interval set renders rects on a tight utc domain', () => {
    const t0 = Date.UTC(2026, 4, 15, 12, 0, 0);
    const table = Table.fromDocuments([
      {
        _time_bucket: new Date(t0),
        [BUCKET_END]: new Date(t0 + 30_000),
        LatencyBucketMs: 10,
        Count: 5,
      },
      {
        _time_bucket: new Date(t0 + 30_000),
        [BUCKET_END]: new Date(t0 + 60_000),
        LatencyBucketMs: 100,
        Count: 7,
      },
      {
        _time_bucket: new Date(t0 + 60_000),
        [BUCKET_END]: new Date(t0 + 90_000),
        LatencyBucketMs: 1000,
        Count: 11,
      },
    ]);

    const entry: MarkWithDataTable = {
      mark: {
        heatmap: {
          x: '_time_bucket',
          y: 'LatencyBucketMs',
          fill: 'Count',
          interval: 30_000,
        },
      } as never,
      table,
    };

    const mark = toPlotMark(entry);
    const plot = Plot.plot({
      marks: [mark],
      x: { type: 'utc' },
      y: { type: 'band', domain: [1, 10, 100, 1000] },
    });

    const tickLabels: string[] = [];
    plot.querySelectorAll('g[aria-label="x-axis tick label"] text').forEach((t) => {
      tickLabels.push(t.textContent ?? '');
    });
    // Year-format ticks (e.g. "1980", "2120") = inflated-domain bug.
    // Time-format ticks (e.g. ":00 12:00") = working render.
    const looksLikeYear = (s: string) => /^1\d{3}$|^2[01]\d{2}$/.test(s.trim());
    expect(tickLabels.length).toBeGreaterThan(0);
    expect(tickLabels.filter(looksLikeYear)).toEqual([]);
  });
});
