import { describe, expect, test } from 'vitest';
import type { MarkWithDataTable } from '@noemata/frames/shared/blocks/nodes/blocks/plot/mark_with_data_table.ts';
import type { ElementMark } from '@noemata/frames/shared/blocks/nodes/blocks/plot/marks/mark.ts';
import { Table } from '@noemata/table/table.ts';
import {
  extractPlotSeries,
  nearestSampleIndex,
  readSampleIndex,
  type PlotSeries,
} from './plot_series_accessor.ts';

function makeMark(mark: ElementMark, columns: Record<string, unknown[]> = {}): MarkWithDataTable {
  return { mark, table: Table.fromArrays(columns) };
}

const noColor = (): string | undefined => undefined;

/** Sort series by key so `.toEqual` produces a stable, readable diff. */
function serialize(series: PlotSeries[]): Record<string, Pick<PlotSeries, 'color' | 'samples'>> {
  return Object.fromEntries(
    [...series]
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((s) => [s.key, { color: s.color, samples: s.samples }]),
  );
}

describe('extractPlotSeries', () => {
  test('single mark → one series keyed by the value column, sorted by time, literal stroke colour', () => {
    const series = extractPlotSeries(
      [
        makeMark({ line: { x: 'ts', y: 'p99', stroke: { literal: 'tomato' } } } as ElementMark, {
          ts: [3, 1, 2],
          p99: [30, 10, 20],
        }),
      ],
      noColor,
    );
    expect(serialize(series)).toEqual({
      p99: {
        color: 'tomato',
        samples: [
          { time: 1, value: 10 },
          { time: 2, value: 20 },
          { time: 3, value: 30 },
        ],
      },
    });
  });

  test('uses the mark label as the series key when present', () => {
    const series = extractPlotSeries(
      [makeMark({ line: { x: 'ts', y: 'v', label: 'p50' } } as ElementMark, { ts: [1], v: [5] })],
      noColor,
    );
    expect(series.map((s) => s.key)).toEqual(['p50']);
  });

  test('a categorical stroke column splits rows into one series per category', () => {
    const colorForLabel = (label: string): string => (label === 'api' ? '#aaa' : '#bbb');
    const series = extractPlotSeries(
      [
        makeMark({ line: { x: 'ts', y: 'count', stroke: 'service' } } as ElementMark, {
          ts: [2, 1, 2, 1],
          count: [20, 10, 200, 100],
          service: ['api', 'api', 'web', 'web'],
        }),
      ],
      colorForLabel,
    );
    expect(serialize(series)).toEqual({
      api: {
        color: '#aaa',
        samples: [
          { time: 1, value: 10 },
          { time: 2, value: 20 },
        ],
      },
      web: {
        color: '#bbb',
        samples: [
          { time: 1, value: 100 },
          { time: 2, value: 200 },
        ],
      },
    });
  });

  test('an fy column splits rows into one series per facet, keyed by the facet value', () => {
    const series = extractPlotSeries(
      [
        makeMark({ lineY: { x: 'ts', y: 'requests', fy: 'service' } } as ElementMark, {
          ts: [1, 2, 1, 2],
          requests: [10, 11, 20, 21],
          service: ['api', 'api', 'web', 'web'],
        }),
      ],
      noColor,
    );
    expect(serialize(series)).toEqual({
      api: {
        color: '',
        samples: [
          { time: 1, value: 10 },
          { time: 2, value: 11 },
        ],
      },
      web: {
        color: '',
        samples: [
          { time: 1, value: 20 },
          { time: 2, value: 21 },
        ],
      },
    });
    expect(series.map((s) => s.facet).sort()).toEqual(['api', 'web']);
  });

  test('a category column and an fy column split per (facet × category), coloured by category', () => {
    const series = extractPlotSeries(
      [
        makeMark({ areaY: { x: 'ts', y: 'v', fill: 'kind', fy: 'service' } } as ElementMark, {
          ts: [1, 1, 1, 1],
          v: [1, 2, 3, 4],
          kind: ['ok', 'err', 'ok', 'err'],
          service: ['api', 'api', 'web', 'web'],
        }),
      ],
      (label) => (label === 'ok' ? 'green' : 'red'),
    );
    expect(serialize(series)).toEqual({
      'api · err': { color: 'red', samples: [{ time: 1, value: 2 }] },
      'api · ok': { color: 'green', samples: [{ time: 1, value: 1 }] },
      'web · err': { color: 'red', samples: [{ time: 1, value: 4 }] },
      'web · ok': { color: 'green', samples: [{ time: 1, value: 3 }] },
    });
    // Two categories within one facet stack; the facets do not stack on each other.
    expect(series.every((s) => s.stacked)).toBe(true);
  });

  test('parses ISO-string timestamps (literal data) the way a temporal scale does', () => {
    const series = extractPlotSeries(
      [
        makeMark({ line: { x: 'ts', y: 'v' } } as ElementMark, {
          ts: ['1970-01-01T00:00:00.000Z', '1970-01-01T00:00:01.000Z'],
          v: [1, 2],
        }),
      ],
      noColor,
    );
    expect(series[0].samples).toEqual([
      { time: 0, value: 1 },
      { time: 1000, value: 2 },
    ]);
  });

  test('flags series from a stacking mark split into ≥2 series; not lines or single areas', () => {
    const cols = { ts: [1, 1, 2, 2], v: [1, 2, 3, 4], model: ['a', 'b', 'a', 'b'] };

    const stackedArea = extractPlotSeries(
      [makeMark({ areaY: { x: 'ts', y: 'v', fill: 'model' } } as ElementMark, cols)],
      noColor,
    );
    expect(stackedArea.map((s) => s.stacked)).toEqual([true, true]);

    // Lines don't stack, even with a category.
    const lines = extractPlotSeries(
      [makeMark({ line: { x: 'ts', y: 'v', stroke: 'model' } } as ElementMark, cols)],
      noColor,
    );
    expect(lines.every((s) => !s.stacked)).toBe(true);

    // A single-series area is one band from the baseline — not stacked.
    const singleArea = extractPlotSeries(
      [makeMark({ areaY: { x: 'ts', y: 'v' } } as ElementMark, { ts: [1, 2], v: [3, 4] })],
      noColor,
    );
    expect(singleArea[0].stacked).toBe(false);
  });

  test('skips marks without string x/y channels and drops non-finite samples', () => {
    const series = extractPlotSeries(
      [
        makeMark({ barX: { x: { literal: 5 }, y: 'svc' } } as ElementMark, { svc: ['a'] }),
        makeMark({ line: { x: 'ts', y: 'v' } } as ElementMark, { ts: [1, 2], v: [10, null] }),
      ],
      noColor,
    );
    expect(serialize(series)).toEqual({
      v: { color: '', samples: [{ time: 1, value: 10 }] },
    });
  });
});

describe('nearestSampleIndex', () => {
  const samples = [
    { time: 0, value: 0 },
    { time: 10, value: 0 },
    { time: 20, value: 0 },
  ];

  test('returns -1 for an empty series', () => {
    expect(nearestSampleIndex([], 5)).toBe(-1);
  });

  test('clamps to the ends when the target is outside the range', () => {
    expect(nearestSampleIndex(samples, -5)).toBe(0);
    expect(nearestSampleIndex(samples, 99)).toBe(2);
  });

  test('picks the nearest sample; ties resolve to the earlier one', () => {
    expect(nearestSampleIndex(samples, 4)).toBe(0);
    expect(nearestSampleIndex(samples, 6)).toBe(1);
    expect(nearestSampleIndex(samples, 5)).toBe(0);
    expect(nearestSampleIndex(samples, 15)).toBe(1);
  });
});

describe('readSampleIndex', () => {
  const MINUTE = 60_000;
  const WINDOW = { start: 0, end: 5 * MINUTE };

  /** A mark over a minute-bucketed result, `times` naming the bucket starts. */
  function bucketedMark(type: 'lineY' | 'rectY', times: number[], values: number[]) {
    // Dates so the column infers as a temporal one, as a bucketed result's does.
    const table = Table.fromArrays({
      _time_bucket: times.map((t) => new Date(t)),
      v: values,
    }).withTimeContext({
      window: WINDOW,
      effective: WINDOW,
      shiftMs: 0,
      timezone: 'UTC',
      buckets: { column: '_time_bucket', interval: { value: 1, unit: 'minutes' } },
    });
    return { mark: { [type]: { x: '_time_bucket', y: 'v' } } as ElementMark, table };
  }

  test('a point-like mark reads half a bucket either side of its sample', () => {
    const [series] = extractPlotSeries([bucketedMark('lineY', [0, 2 * MINUTE], [1, 3])], noColor);
    expect(series.reach).toEqual({ before: MINUTE / 2, after: MINUTE / 2 });
    expect(readSampleIndex(series, 0.4 * MINUTE)).toBe(0);
    // Mid-gap: the bucket has no reading, so neither neighbour answers for it.
    expect(readSampleIndex(series, MINUTE)).toBe(-1);
    expect(readSampleIndex(series, 1.4 * MINUTE)).toBe(-1);
    expect(readSampleIndex(series, 1.6 * MINUTE)).toBe(1);
  });

  test('a bucket-wide mark reads its own bucket, not the nearest sample', () => {
    // Dense grid: the second half of a bucket sits nearer the NEXT bucket's
    // start, whose zero before-reach rejects it — the owning bucket answers.
    const [series] = extractPlotSeries(
      [bucketedMark('rectY', [0, MINUTE, 2 * MINUTE], [1, 2, 3])],
      noColor,
    );
    expect(series.reach).toEqual({ before: 0, after: MINUTE });
    expect(readSampleIndex(series, 0.6 * MINUTE)).toBe(0);
    expect(readSampleIndex(series, MINUTE)).toBe(1);
    expect(readSampleIndex(series, 2.9 * MINUTE)).toBe(2);
    // Past the last bucket's end, and before the first bucket's start.
    expect(readSampleIndex(series, 3.1 * MINUTE)).toBe(-1);
    expect(readSampleIndex(series, -0.1 * MINUTE)).toBe(-1);
  });

  test('a bucket-wide mark over a sparse grid reads nothing in a gap bucket', () => {
    const [series] = extractPlotSeries([bucketedMark('rectY', [0, 2 * MINUTE], [1, 3])], noColor);
    expect(readSampleIndex(series, 0.9 * MINUTE)).toBe(0);
    expect(readSampleIndex(series, 1.5 * MINUTE)).toBe(-1);
  });

  test('an unbucketed series reads its nearest sample inside the sampled range', () => {
    const [series] = extractPlotSeries(
      [makeMark({ lineY: { x: 'ts', y: 'v' } } as ElementMark, { ts: [0, 100], v: [1, 2] })],
      noColor,
    );
    expect(series.reach).toBeUndefined();
    expect(readSampleIndex(series, 80)).toBe(1);
    expect(readSampleIndex(series, 10_000)).toBe(-1);
  });
});
