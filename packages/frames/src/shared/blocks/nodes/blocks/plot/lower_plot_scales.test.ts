import { dictionary, uint8, utf8 } from '@uwdata/flechette';
import { describe, expect, it } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import type { Format } from '@noemata/format/format.ts';
import { lowerPlotScales, markScaleInfo } from './lower_plot_scales.ts';
import { BlockPlotScaleError } from './plot_scale_errors.ts';

/** The bucket axis, and the window a bucketed result reports. */
const BUCKET = '_time_bucket';
const WINDOW = { start: 0, end: 7_200_000 };

/** A table stamped as an hourly-bucketed result over {@link WINDOW}. */
function bucketedTable(columns: Record<string, unknown[]>): Table {
  return Table.fromArrays(columns).withTimeContext({
    window: WINDOW,
    effective: WINDOW,
    shiftMs: 0,
    timezone: 'UTC',
    buckets: { column: BUCKET, interval: { value: 1, unit: 'hours' } },
  });
}

describe('lowerPlotScales colour', () => {
  it('forwards an authored colour scale (scheme + per-series overrides + reverse)', () => {
    const out = lowerPlotScales(
      [
        {
          type: 'bar_y',
          element: 'barY',
          facets: { fx: false, fy: false },
          bound: { color: 'categorical' },
        },
      ],
      {
        color: {
          scheme: 'tableau10',
          domain: ['2xx', '5xx'],
          range: ['green', 'red'],
          reverse: true,
        },
      },
    );
    expect(out.color).toEqual({
      scheme: 'tableau10',
      domain: ['2xx', '5xx'],
      range: ['green', 'red'],
      reverse: true,
    });
  });

  it('omits the colour scale when none is authored', () => {
    const out = lowerPlotScales([
      {
        type: 'dot',
        element: 'dot',
        facets: { fx: false, fy: false },
        bound: { color: 'categorical' },
      },
    ]);
    expect(out.color).toBeUndefined();
  });

  it('forwards `unknown` — the fill for null-valued (gap-filled) heatmap cells', () => {
    const out = lowerPlotScales(
      [
        {
          type: 'cell',
          element: 'cell',
          facets: { fx: false, fy: false },
          bound: { color: 'quantitative' },
        },
      ],
      {
        color: { scheme: 'blues', unknown: '#ebedf0' },
      },
    );
    expect(out.color).toEqual({ scheme: 'blues', unknown: '#ebedf0' });
  });

  it('forwards `format` — a colour-encoded measure has no axis to carry it', () => {
    const out = lowerPlotScales(
      [
        {
          type: 'cell',
          element: 'cell',
          facets: { fx: false, fy: false },
          bound: { color: 'quantitative' },
        },
      ],
      {
        color: { scheme: 'blues', format: { duration: { input: 'milliseconds' } } },
      },
    );
    expect(out.color).toEqual({
      scheme: 'blues',
      format: { duration: { input: 'milliseconds' } },
    });
  });

  it('resolves a named-palette range against the authored domain by entry name', () => {
    const out = lowerPlotScales(
      [
        {
          type: 'bar_y',
          element: 'barY',
          facets: { fx: false, fy: false },
          bound: { color: 'categorical' },
        },
      ],
      {
        color: { domain: ['5xx', '2xx'], range: { palette: 'http_status' } },
      },
    );
    expect(out.color).toEqual({
      domain: ['5xx', '2xx'],
      range: [
        'var(--chakra-colors-chart-http_status-5xx)',
        'var(--chakra-colors-chart-http_status-2xx)',
      ],
    });
  });

  it('implies the palette’s canonical domain when none is authored', () => {
    const out = lowerPlotScales(
      [
        {
          type: 'bar_y',
          element: 'barY',
          facets: { fx: false, fy: false },
          bound: { color: 'categorical' },
        },
      ],
      {
        color: { range: { palette: 'severity' } },
      },
    );
    expect(out.color).toEqual({
      domain: ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'unspecified'],
      range: [
        'var(--chakra-colors-chart-severity-fatal)',
        'var(--chakra-colors-chart-severity-error)',
        'var(--chakra-colors-chart-severity-warn)',
        'var(--chakra-colors-chart-severity-info)',
        'var(--chakra-colors-chart-severity-debug)',
        'var(--chakra-colors-chart-severity-trace)',
        'var(--chakra-colors-chart-severity-unspecified)',
      ],
    });
  });

  it('throws on a domain value the named palette does not define', () => {
    expect(() =>
      lowerPlotScales(
        [
          {
            type: 'area_y',
            element: 'areaY',
            facets: { fx: false, fy: false },
            bound: { color: 'categorical' },
          },
        ],
        {
          color: { domain: ['Ok', 'failed'], range: { palette: 'outcome' } },
        },
      ),
    ).toThrowError(/palette 'outcome' has no entry for 'failed'/);
  });

  it('forwards the legend placement and only hides on `legend: false`', () => {
    const placed = lowerPlotScales(
      [{ type: 'area_y', element: 'areaY', facets: { fx: false, fy: false } }],
      {
        color: { legend: { position: 'right' } },
      },
    );
    expect(placed.legend).toEqual({ position: 'right' });

    const hidden = lowerPlotScales(
      [{ type: 'area_y', element: 'areaY', facets: { fx: false, fy: false } }],
      {
        color: { legend: false },
      },
    );
    expect(hidden.color?.legend).toBe(false);

    const shown = lowerPlotScales(
      [{ type: 'area_y', element: 'areaY', facets: { fx: false, fy: false } }],
      {
        color: { legend: true },
      },
    );
    expect(shown.color).toBeUndefined();
    expect(shown.legend).toBeUndefined();
  });

  it('hides the y axis of a mark stacked into fy rows unless the author sets it', () => {
    const stacked = lowerPlotScales(
      [{ type: 'line_y', element: 'lineY', facets: { fx: false, fy: true } }],
      { fy: { row_height: '10r' } },
    );
    expect(stacked.fy).toEqual({ row_height: '10r', gap: 0 });
    expect(stacked.y?.axis).toBe(false);

    const authored = lowerPlotScales(
      [{ type: 'area_y', element: 'areaY', facets: { fx: false, fy: true } }],
      { y: { axis: 'right' }, fy: { gap: 0.2 } },
    );
    expect(authored.y?.axis).toBe('right');
    expect(authored.fy?.gap).toBe(0.2);

    // A vertical bar in fy rows is a chart per row too; a horizontal bar's
    // fy groups its bands, so its axes stay.
    const stackedBars = lowerPlotScales([
      { type: 'bar_y', element: 'barY', facets: { fx: false, fy: true } },
    ]);
    expect(stackedBars.y?.axis).toBe(false);
    expect(stackedBars.fy?.gap).toBe(0);
    const groupedBars = lowerPlotScales([
      { type: 'bar_x', element: 'barX', facets: { fx: false, fy: true } },
    ]);
    expect(groupedBars.y?.axis).toBeUndefined();
    expect(groupedBars.fy).toEqual({});
  });

  it('pins a shared colour assignment onto a categorical colour scale', () => {
    const out = lowerPlotScales(
      [
        {
          type: 'bar_y',
          element: 'barY',
          facets: { fx: false, fy: false },
          bound: { color: 'categorical' },
        },
      ],
      undefined,
      { domain: ['fable', 'opus'], range: ['--c1', '--c2'] },
    );
    expect(out.color).toEqual({ domain: ['fable', 'opus'], range: ['--c1', '--c2'] });
  });

  it('keeps a shared assignment off a continuous colour scale', () => {
    // A numeric measure on `fill` has no categories for charts to agree on, and
    // a zipped domain → range would silently turn the ramp discrete.
    const out = lowerPlotScales(
      [
        {
          type: 'dot',
          element: 'dot',
          facets: { fx: false, fy: false },
          bound: { color: 'quantitative' },
        },
      ],
      undefined,
      { domain: ['1', '2'], range: ['--c1', '--c2'] },
    );
    expect(out.color).toBeUndefined();
  });

  it('merges a shared assignment over the authored options it leaves open', () => {
    const out = lowerPlotScales(
      [
        {
          type: 'bar_y',
          element: 'barY',
          facets: { fx: false, fy: false },
          bound: { color: 'categorical' },
        },
      ],
      { color: { legend: { position: 'bottom' }, unknown: 'grey' } },
      { domain: ['fable'], range: ['--c1'] },
    );
    expect(out.color).toEqual({ unknown: 'grey', domain: ['fable'], range: ['--c1'] });
    // Placement still rides the separate legend output, untouched by the pin.
    expect(out.legend).toEqual({ position: 'bottom' });
  });
});

describe('lowerPlotScales axes', () => {
  it('forwards authored positional scale options (symlog / nice / percent / grid / reverse / gap)', () => {
    const out = lowerPlotScales(
      [
        {
          type: 'bar_y',
          element: 'barY',
          facets: { fx: false, fy: false },
          bound: { y: 'quantitative' },
        },
      ],
      {
        y: { type: 'symlog', nice: true, percent: true, grid: true, reverse: true },
        x: { gap: 0.2 },
      },
    );
    expect(out.y).toMatchObject({
      type: 'symlog',
      nice: true,
      percent: true,
      grid: true,
      reverse: true,
    });
    expect(out.x?.gap).toBe(0.2);
  });

  it('forwards an authored x-axis brush', () => {
    const out = lowerPlotScales(
      [
        {
          type: 'line_y',
          element: 'lineY',
          facets: { fx: false, fy: false },
          bound: { x: 'temporal' },
        },
      ],
      {
        x: { brush: { timerange: {} } },
      },
    );
    expect(out.x?.brush).toEqual({ timerange: {} });
  });

  it('forwards an authored zero on a line’s value axis (which infers no zero anchor)', () => {
    const line = {
      type: 'line_y' as const,
      element: 'lineY' as const,
      bound: { y: 'quantitative' } as const,
      facets: { fx: false, fy: false },
    };
    expect(lowerPlotScales([line]).y).toEqual({ type: 'linear' });
    expect(lowerPlotScales([line], { y: { zero: true } }).y).toEqual({
      type: 'linear',
      zero: true,
    });
  });

  it('defaults a cell’s band axes to a small gutter; the author overrides', () => {
    const cell = {
      type: 'cell' as const,
      element: 'cell' as const,
      bound: { x: 'categorical', y: 'categorical' } as const,
      facets: { fx: false, fy: false },
    };
    const out = lowerPlotScales([cell]);
    expect(out.x?.gap).toBe(0.15);
    expect(out.y?.gap).toBe(0.15);

    const overridden = lowerPlotScales([cell], { x: { gap: 0.1 } });
    expect(overridden.x?.gap).toBe(0.1);
  });

  it('does not default a gap for a non-cell mark', () => {
    const out = lowerPlotScales([
      {
        type: 'bar_y',
        element: 'barY',
        facets: { fx: false, fy: false },
        bound: { x: 'categorical', y: 'quantitative' },
      },
    ]);
    expect(out.x?.gap).toBeUndefined();
  });

  it('carries the facet bands across, and lets an authored gap reopen the inner band', () => {
    const faceted = {
      type: 'bar_y' as const,
      element: 'barY' as const,
      bound: { x: 'categorical', y: 'quantitative' } as const,
      facets: { fx: true, fy: false },
    };
    const out = lowerPlotScales([faceted], {
      fx: { label: 'Region', gap: 0.2, axis: false },
    });
    expect(out.fx).toEqual({ label: 'Region', gap: 0.2, axis: false });
    expect(out.fy).toBeUndefined();
    expect(out.x?.gap).toBe(0);

    expect(lowerPlotScales([faceted], { x: { gap: 0.1 } }).x?.gap).toBe(0.1);
  });

  it('carries every authored facet option, not just the positional ones', () => {
    const faceted = {
      type: 'bar_y' as const,
      element: 'barY' as const,
      bound: { x: 'categorical', y: 'quantitative' } as const,
      facets: { fx: true, fy: false },
    };
    // `PlotScaleFacetOptions` extends `PlotScalePositionBase`, so `reverse`,
    // `grid` and `ticks` are authorable and the renderer forwards all three.
    const authored = { label: 'Region', gap: 0.2, reverse: true, grid: true, ticks: 4 };
    expect(lowerPlotScales([faceted], { fx: authored }).fx).toEqual(authored);
  });

  it('emits the facet band from the mark alone, so the axis gets its room', () => {
    // No authored `scales.fx` — presence still has to reach the render layer.
    expect(
      lowerPlotScales([{ type: 'bar_y', element: 'barY', facets: { fx: true, fy: false } }]).fx,
    ).toEqual({});
    expect(
      lowerPlotScales([{ type: 'bar_y', element: 'barY', facets: { fx: false, fy: false } }]).fx,
    ).toBeUndefined();
  });

  it('forwards the axis anchor as authored (`false` hides, a string positions it)', () => {
    const placed = lowerPlotScales(
      [
        {
          type: 'bar_y',
          element: 'barY',
          facets: { fx: false, fy: false },
          bound: { y: 'quantitative' },
        },
      ],
      {
        x: { axis: 'top' },
        y: { axis: 'right' },
      },
    );
    expect(placed.x?.axis).toBe('top');
    expect(placed.y?.axis).toBe('right');

    const hidden = lowerPlotScales(
      [
        {
          type: 'bar_y',
          element: 'barY',
          facets: { fx: false, fy: false },
          bound: { y: 'quantitative' },
        },
      ],
      {
        y: { axis: false },
      },
    );
    expect(hidden.y?.axis).toBe(false);
  });
});

describe('lowerPlotScales band-axis guard', () => {
  it('names the mark and axis when an authored type contradicts a band channel', () => {
    expect(() =>
      lowerPlotScales(
        [
          {
            type: 'bar_y',
            element: 'barY',
            facets: { fx: false, fy: false },
            bound: { x: 'temporal' },
          },
        ],
        { x: { type: 'utc' } },
      ),
    ).toThrowError(
      /"bar_y" renders as Plot's "barY", whose x channel requires a band scale, but scales\.x\.type is "utc"/,
    );
    expect(() =>
      lowerPlotScales([{ type: 'bar_x', element: 'barX', facets: { fx: false, fy: false } }], {
        y: { type: 'linear' },
      }),
    ).toThrow(BlockPlotScaleError);
  });

  it('leaves an authored type alone once the mark accepts it', () => {
    // The over-time rewrite retagged the bar, so `utc` is exactly right.
    const out = lowerPlotScales(
      [
        {
          type: 'bar_y',
          element: 'rectY',
          facets: { fx: false, fy: false },
          bound: { x: 'temporal' },
        },
      ],
      { x: { type: 'utc' } },
    );
    expect(out.x?.type).toBe('utc');
    // An explicit `band` agrees with the channel and passes.
    expect(
      lowerPlotScales([{ type: 'bar_y', element: 'barY', facets: { fx: false, fy: false } }], {
        x: { type: 'band' },
      }).x?.type,
    ).toBe('band');
  });
});

describe('markScaleInfo', () => {
  it('reads each scale kind from the materialized column it binds', () => {
    const table = bucketedTable({
      [BUCKET]: [new Date(0), new Date(3_600_000)],
      'avg(Duration)': [1.5, 2.5],
      ServiceName: ['a', 'b'],
    });
    const info = markScaleInfo(
      'line_y',
      { lineY: { x: BUCKET, y: 'avg(Duration)', stroke: 'ServiceName' } },
      table,
      BUCKET,
    );
    expect(info).toEqual({
      type: 'line_y',
      element: 'lineY',
      bound: { x: 'temporal', y: 'quantitative', color: 'categorical' },
      facets: { fx: false, fy: false },
      alignedTime: { x: true, window: WINDOW },
    });
  });

  it('flags a mark that binds a facet channel', () => {
    const table = Table.fromArrays({ ServiceName: ['a'], Region: ['eu'], 'count()': [5] });
    const info = markScaleInfo(
      'bar_y',
      { barY: { x: 'ServiceName', y: 'count()', fx: 'Region' } },
      table,
      undefined,
    );
    expect(info).toEqual({
      type: 'bar_y',
      element: 'barY',
      bound: { x: 'categorical', y: 'quantitative' },
      facets: { fx: true, fy: false },
    });
  });

  it('reads a dictionary column by the kind of its values', () => {
    // ClickHouse keeps `LowCardinality` on a function result over such a column,
    // so `length(SpanName)` arrives as a dictionary of integers.
    const table = Table.fromArrays(
      { SpanName: ['GET', 'POST'], NameLength: [3, 4] },
      { types: { SpanName: dictionary(utf8()), NameLength: dictionary(uint8()) } },
    );
    const info = markScaleInfo(
      'bar_y',
      { barY: { x: 'SpanName', y: 'NameLength' } },
      table,
      undefined,
    );
    expect(info.bound).toEqual({ x: 'categorical', y: 'quantitative' });
  });

  it('omits channels that are constants or absent columns', () => {
    const table = Table.fromArrays({ 'count()': [5] });
    // A constant threshold: `y` is a column, `x` is a literal (not in the table).
    const info = markScaleInfo('rule_y', { ruleY: { y: 'count()', x: 100 } }, table, undefined);
    expect(info).toEqual({
      type: 'rule_y',
      element: 'ruleY',
      facets: { fx: false, fy: false },
      bound: { y: 'quantitative' },
    });
  });

  it('accepts a bars-anchored band axis, and rejects one with no bars to draw on', () => {
    const table = Table.fromArrays({ ServiceName: ['a'], 'count()': [5] });
    const bar = markScaleInfo(
      'bar_x',
      { barX: { y: 'ServiceName', x: 'count()' } },
      table,
      undefined,
    );
    expect(lowerPlotScales([bar], { y: { axis: 'bars' } }).y).toEqual({
      type: 'band',
      axis: 'bars',
    });

    const cell = markScaleInfo(
      'cell',
      { cell: { x: 'ServiceName', y: 'ServiceName' } },
      table,
      undefined,
    );
    expect(() => lowerPlotScales([bar, cell], { y: { axis: 'bars' } })).toThrowError(
      /renders as Plot's "cell", not a horizontal bar/,
    );
  });

  it('forwards a bars anchor carrying its placement', () => {
    const table = Table.fromArrays({ ServiceName: ['a'], 'count()': [5] });
    const bar = markScaleInfo(
      'bar_x',
      { barX: { y: 'ServiceName', x: 'count()' } },
      table,
      undefined,
    );
    expect(lowerPlotScales([bar], { y: { axis: { bars: 'prefer_inside' } } }).y).toEqual({
      type: 'band',
      axis: { bars: 'prefer_inside' },
    });
  });

  it('reads the colour kind from a cell value (continuous heatmap fill)', () => {
    const table = bucketedTable({
      [BUCKET]: [new Date(0)],
      StatusCode: ['200'],
      'count()': [5],
    });
    const info = markScaleInfo(
      'cell',
      { cell: { x: BUCKET, y: 'StatusCode', fill: 'count()' } },
      table,
      BUCKET,
    );
    expect(info).toEqual({
      type: 'cell',
      element: 'cell',
      bound: { x: 'temporal', y: 'categorical', color: 'quantitative' },
      facets: { fx: false, fy: false },
      alignedTime: { x: true, window: WINDOW },
    });
  });

  it('pins the time axis to the window its own table reports', () => {
    const table = bucketedTable({ [BUCKET]: [new Date(0)], Rate: [1] });
    const info = markScaleInfo('line_y', { lineY: { x: BUCKET, y: 'Rate' } }, table, BUCKET);
    expect(lowerPlotScales([info]).x).toEqual({ type: 'utc', domain: [WINDOW.start, WINDOW.end] });
  });

  it('spans every mark’s window, whatever order they arrive in', () => {
    // A `multi` whose marks resolve through one `combineLatest` can hold an
    // older window on one of them for a render, so the domain is their union
    // rather than whichever happens to be first.
    const early = markScaleInfo(
      'line_y',
      { lineY: { x: BUCKET, y: 'Rate' } },
      bucketedTable({ [BUCKET]: [new Date(0)], Rate: [1] }),
      BUCKET,
    );
    const late: typeof early = {
      ...early,
      alignedTime: { x: true, window: { start: 3_600_000, end: 10_800_000 } },
    };
    expect(lowerPlotScales([early, late]).x?.domain).toEqual([WINDOW.start, 10_800_000]);
    expect(lowerPlotScales([late, early]).x?.domain).toEqual([WINDOW.start, 10_800_000]);
  });

  it('leaves a temporal axis data-inferred when its table carries no window', () => {
    const table = Table.fromArrays({ [BUCKET]: [new Date(0)], Rate: [1] });
    const info = markScaleInfo('line_y', { lineY: { x: BUCKET, y: 'Rate' } }, table, BUCKET);
    expect(info.alignedTime).toBeUndefined();
    expect(lowerPlotScales([info]).x?.domain).toBeUndefined();
  });
});

// An idle throughput series is zero in every bucket. Plot's domain then
// collapses to [0, 0], and d3 maps an empty domain to the middle of the range,
// so the flat line floats at mid-height under one lone tick. No scale option
// repairs it — `zero` and `nice` both leave [0, 0] — so the lowering supplies
// the domain Plot can't derive.
describe('all-zero axis domain', () => {
  const flat = () => bucketedTable({ [BUCKET]: [new Date(0)], Rate: [0] });
  const varied = () => bucketedTable({ [BUCKET]: [new Date(0), new Date(1)], Rate: [0, 2] });

  const lineOn = (table: Table) =>
    markScaleInfo('line_y', { lineY: { x: BUCKET, y: 'Rate' } }, table, BUCKET);

  it('flags an all-zero value axis, and only that axis', () => {
    expect(lineOn(flat()).allZero).toEqual({ y: true });
  });

  it('does not flag an axis that carries a non-zero value', () => {
    expect(lineOn(varied()).allZero).toBeUndefined();
  });

  it('pins a unit domain so the flat series sits on the baseline', () => {
    expect(lowerPlotScales([lineOn(flat())]).y).toMatchObject({ domain: [0, 1] });
  });

  it('leaves the axis alone once any mark carries real values', () => {
    const mixed = [lineOn(flat()), lineOn(varied())];
    expect(lowerPlotScales(mixed).y?.domain).toBeUndefined();
  });

  it('an authored domain wins', () => {
    const scales = lowerPlotScales([lineOn(flat())], { y: { domain: [0, 100] } });
    expect(scales.y).toMatchObject({ domain: [0, 100] });
  });

  // The time axis's own domain is the window its table reports, and an instant
  // of 0 is a date, not a magnitude — so the rule never reaches a temporal axis.
  it('never pins a temporal axis', () => {
    const info = lineOn(flat());
    expect(info.allZero?.x).toBeUndefined();
    expect(lowerPlotScales([info]).x?.domain).toEqual([WINDOW.start, WINDOW.end]);
  });
});

describe('declared column formats', () => {
  /** A line whose quantitative `y` column declares `format` (or declares nothing). */
  function latencyLine(format: Format | undefined) {
    const table = Table.fromArrays({
      ServiceName: ['a'],
      Latency: [1200],
    }).withColumnMeta(format === undefined ? {} : { Latency: { format } });
    return markScaleInfo('line_y', { lineY: { x: 'ServiceName', y: 'Latency' } }, table, undefined);
  }

  it('reports the format each bound channel declares', () => {
    const table = Table.fromArrays({ Bucket: ['a'], Latency: [1200], Errors: [3] }).withColumnMeta({
      Latency: { format: 'duration' },
      Errors: { format: 'number' },
    });
    const info = markScaleInfo(
      'cell',
      { cell: { x: 'Bucket', y: 'Latency', fill: 'Errors' } },
      table,
      undefined,
    );
    expect(info.formats).toEqual({ y: 'duration', color: 'number' });
  });

  it('defaults the value axis to the format its column declares', () => {
    expect(lowerPlotScales([latencyLine('duration')]).y).toMatchObject({ format: 'duration' });
  });

  it('an authored axis format wins', () => {
    const scales = lowerPlotScales([latencyLine('duration')], { y: { format: 'number' } });
    expect(scales.y).toMatchObject({ format: 'number' });
  });

  it('uses the measure format for a heatmap readout', () => {
    const table = Table.fromArrays({ Bucket: ['a'], Band: ['p95'], Rate: [0.4] }).withColumnMeta({
      Rate: { format: 'percent' },
    });
    const info = markScaleInfo(
      'cell',
      { cell: { x: 'Bucket', y: 'Band', fill: 'Rate' } },
      table,
      undefined,
    );
    expect(lowerPlotScales([info]).color).toEqual({ format: 'percent' });
  });

  it('marks that declare different formats for one axis leave it unformatted', () => {
    const mixed = [latencyLine('duration'), latencyLine('bytes')];
    expect(lowerPlotScales(mixed).y?.format).toBeUndefined();
  });

  it('one mark declaring nothing does not veto the others', () => {
    const partial = [latencyLine('duration'), latencyLine(undefined)];
    expect(lowerPlotScales(partial).y).toMatchObject({ format: 'duration' });
  });

  it('a band axis keeps its category labels', () => {
    // The bands are names; a numeric format would rewrite `'1024'` as `1K`.
    const table = Table.fromArrays({ Bucket: ['1024'], Count: [3] }).withColumnMeta({
      Bucket: { format: 'bytes' },
    });
    const info = markScaleInfo('bar_y', { barY: { x: 'Bucket', y: 'Count' } }, table, undefined);

    expect(info.formats).toEqual({ x: 'bytes' });
    expect(lowerPlotScales([info]).x?.format).toBeUndefined();
    expect(lowerPlotScales([info], { x: { format: 'bytes' } }).x).toMatchObject({
      format: 'bytes',
    });
  });

  it('a categorical colour encoding keeps its series names', () => {
    const table = Table.fromArrays({ Bucket: ['a'], Count: [3], Series: ['1024'] }).withColumnMeta({
      Series: { format: 'bytes' },
    });
    const info = markScaleInfo(
      'line_y',
      { lineY: { x: 'Bucket', y: 'Count', stroke: 'Series' } },
      table,
      undefined,
    );

    expect(info.formats).toEqual({ color: 'bytes' });
    expect(lowerPlotScales([info]).color).toBeUndefined();
  });

  it('a temporal axis keeps the ticks Plot chooses unless the author formats it', () => {
    const table = Table.fromArrays({
      Started: [new Date(0)],
      Count: [1],
    }).withColumnMeta({ Started: { format: { date: 'relative' } } });
    const info = markScaleInfo('dot', { dot: { x: 'Started', y: 'Count' } }, table, undefined);

    expect(info.formats).toEqual({ x: { date: 'relative' } });
    expect(lowerPlotScales([info]).x).toEqual({ type: 'utc' });
    expect(lowerPlotScales([info], { x: { format: { date: 'relative' } } }).x).toMatchObject({
      format: { date: 'relative' },
    });
  });
});
