import { describe, expect, it } from 'vitest';
import type { TimeContext } from '@noemata/table/time_context.ts';
import { lowerPlotMark } from './lower_plot_mark.ts';
import { MarkTimeAxisMissingError } from './plot_errors.ts';

/** The bucket axis a bucketed timeseries result's context points at. */
const BUCKET = '_time_bucket';

const WINDOW = { start: 0, end: 3_600_000 };

/** The context an hourly-bucketed result carries. */
const BUCKETED: TimeContext = {
  window: WINDOW,
  effective: WINDOW,
  shiftMs: 0,
  timezone: 'UTC',
  buckets: { column: BUCKET, interval: { value: 1, unit: 'hours' } },
};

/** A result that ran under a window whose projection kept no time column. */
const AXISLESS: TimeContext = { ...BUCKETED, buckets: undefined };

describe('lowerPlotMark', () => {
  it('defaults an implicit domain axis to the time bucket', () => {
    expect(lowerPlotMark('line_y', { y: 'avg(Duration)' }, BUCKETED)).toEqual({
      marks: [{ lineY: { x: BUCKET, y: 'avg(Duration)', curve: 'monotone-x' } }],
    });
  });

  it('routes color to stroke on a line', () => {
    expect(lowerPlotMark('line_y', { y: 'avg(Duration)', color: 'ServiceName' }, BUCKETED)).toEqual(
      {
        marks: [
          {
            lineY: {
              x: BUCKET,
              stroke: 'ServiceName',
              y: 'avg(Duration)',
              curve: 'monotone-x',
            },
          },
        ],
      },
    );
  });

  it('routes color to fill on a filled mark and keeps an explicit domain', () => {
    expect(
      lowerPlotMark('bar_y', { y: 'count()', x: 'ServiceName', color: 'Region' }, BUCKETED),
    ).toEqual({
      marks: [{ barY: { x: 'ServiceName', fill: 'Region', y: 'count()' } }],
    });
  });

  it('passes the facet channels through, keeping the inner domain as the series band', () => {
    expect(
      lowerPlotMark(
        'bar_y',
        {
          y: 'count()',
          x: 'ServiceName',
          fx: 'Region',
          color: 'ServiceName',
        },
        BUCKETED,
      ),
    ).toEqual({
      marks: [{ barY: { x: 'ServiceName', fx: 'Region', fill: 'ServiceName', y: 'count()' } }],
    });
  });

  it('defaults a faceted bar with no explicit domain to the time bucket', () => {
    expect(lowerPlotMark('bar_x', { x: 'count()', fy: 'Region' }, BUCKETED)).toEqual({
      marks: [{ barX: { y: BUCKET, fy: 'Region', x: 'count()' } }],
    });
  });

  it('folds a ≥2-column value list to one series-coloured mark, labelled by the expr', () => {
    expect(lowerPlotMark('line_y', { y: ['avg(Duration)', 'p95(Duration)'] }, BUCKETED)).toEqual({
      marks: [{ lineY: { x: BUCKET, y: '__value', stroke: '__series', curve: 'monotone-x' } }],
      fold: {
        exprs: ['avg(Duration)', 'p95(Duration)'],
        labels: ['avg(Duration)', 'p95(Duration)'],
      },
    });
  });

  it('names the folded series from a parallel label list', () => {
    expect(
      lowerPlotMark(
        'line_y',
        { y: ['avg(Duration)', 'p95(Duration)'], label: ['avg', 'p95'] },
        BUCKETED,
      ),
    ).toEqual({
      marks: [{ lineY: { x: BUCKET, y: '__value', stroke: '__series', curve: 'monotone-x' } }],
      fold: { exprs: ['avg(Duration)', 'p95(Duration)'], labels: ['avg', 'p95'] },
    });
  });

  it('lowers a cell with color as the value and the secondary axis as a band', () => {
    // No default corner rounding — a plain heatmap cell stays square.
    expect(lowerPlotMark('cell', { y: 'StatusCode', color: 'count()' }, BUCKETED)).toEqual({
      marks: [{ cell: { x: BUCKET, y: 'StatusCode', fill: 'count()' } }],
    });
  });

  it('forwards an authored border_radius on a cell (how the calendar rounds its corners)', () => {
    expect(
      lowerPlotMark('cell', { y: 'StatusCode', color: 'count()', border_radius: 2 }, BUCKETED),
    ).toEqual({
      marks: [{ cell: { x: BUCKET, y: 'StatusCode', fill: 'count()', border_radius: 2 } }],
    });
  });

  it('lowers a rect to explicit edges with colour as the fill', () => {
    expect(
      lowerPlotMark(
        'rect',
        {
          x1: 'x1',
          x2: 'x2',
          y1: 'y1',
          y2: 'y2',
          color: 'status',
          opacity: 'count',
        },
        BUCKETED,
      ),
    ).toEqual({
      marks: [
        { rect: { x1: 'x1', x2: 'x2', y1: 'y1', y2: 'y2', fill: 'status', opacity: 'count' } },
      ],
    });
  });

  it('promotes a bare label to the series colour with a constant column', () => {
    expect(lowerPlotMark('line_y', { y: 'avg(Duration)', label: 'p99 latency' }, BUCKETED)).toEqual(
      {
        marks: [
          {
            lineY: { x: BUCKET, stroke: '__series', y: 'avg(Duration)', curve: 'monotone-x' },
          },
        ],
        labelConstant: 'p99 latency',
      },
    );
  });

  it('passes a constant colour through as the mark’s stroke', () => {
    expect(
      lowerPlotMark(
        'rule_y',
        { y: 'Limit', color: { literal: 'var(--chakra-colors-fg-error)' } },
        BUCKETED,
      ),
    ).toEqual({
      marks: [{ ruleY: { y: 'Limit', stroke: { literal: 'var(--chakra-colors-fg-error)' } } }],
    });
  });

  it('pins a labelled mark’s constant colour as its series colour', () => {
    expect(
      lowerPlotMark(
        'rule_y',
        {
          y: 'Cores',
          label: 'capacity',
          color: { literal: 'var(--chakra-colors-fg-muted)' },
          stroke_dasharray: '6,3',
        },
        BUCKETED,
      ),
    ).toEqual({
      marks: [{ ruleY: { y: 'Cores', stroke: '__series', stroke_dasharray: '6,3' } }],
      labelConstant: 'capacity',
      seriesColor: 'var(--chakra-colors-fg-muted)',
    });
  });

  it('pins a labelled mark’s literal colour too', () => {
    expect(
      lowerPlotMark(
        'line_y',
        { y: 'Rate', label: 'polls', color: { literal: '#9ca3af' } },
        BUCKETED,
      ),
    ).toEqual({
      marks: [{ lineY: { x: BUCKET, stroke: '__series', y: 'Rate', curve: 'monotone-x' } }],
      labelConstant: 'polls',
      seriesColor: '#9ca3af',
    });
  });

  it('passes a raw dot through with size as the radius channel', () => {
    expect(
      lowerPlotMark('dot', { x: 'Duration', y: 'SpanCount', size: 'count()' }, BUCKETED),
    ).toEqual({
      marks: [{ dot: { x: 'Duration', y: 'SpanCount', r: 'count()' } }],
    });
  });

  it('forwards an authored curve and stroke_dasharray to a line, overriding the default', () => {
    expect(
      lowerPlotMark('line_y', { y: 'avg(d)', curve: 'step', stroke_dasharray: '4 2' }, BUCKETED),
    ).toEqual({
      marks: [{ lineY: { x: BUCKET, curve: 'step', stroke_dasharray: '4 2', y: 'avg(d)' } }],
    });
  });

  it('defaults a data-bearing area to a smooth monotone curve', () => {
    expect(lowerPlotMark('area_y', { y: 'avg(d)' }, BUCKETED)).toEqual({
      marks: [{ areaY: { x: BUCKET, y: 'avg(d)', curve: 'monotone-x' } }],
    });
  });

  it('does not default a curve on a non-path mark', () => {
    expect(lowerPlotMark('bar_y', { y: 'count()', x: 'svc' }, BUCKETED)).toEqual({
      marks: [{ barY: { x: 'svc', y: 'count()' } }],
    });
  });

  it('keeps an authored curve on a constant line but applies no default', () => {
    expect(lowerPlotMark('line_y', { y: 100, curve: 'step' }, BUCKETED)).toEqual({
      marks: [{ lineY: { y: 100, curve: 'step' } }],
    });
  });

  it('forwards symbol and rotate to a dot', () => {
    expect(
      lowerPlotMark('dot', { x: 'a', y: 'b', symbol: 'kind', rotate: 'deg' }, BUCKETED),
    ).toEqual({
      marks: [{ dot: { x: 'a', y: 'b', symbol: 'kind', rotate: 'deg' } }],
    });
  });

  it('lowers a constant threshold rule with no domain axis', () => {
    expect(lowerPlotMark('rule_y', { y: 100 }, BUCKETED)).toEqual({
      marks: [{ ruleY: { y: 100 } }],
    });
  });

  it('does not inject a time bucket for a constant-only mark (no data, no dangling column)', () => {
    expect(lowerPlotMark('line_y', { y: 100 }, BUCKETED)).toEqual({
      marks: [{ lineY: { y: 100 } }],
    });
  });

  it('leaves the domain axis unbound when the source has no time semantics', () => {
    expect(lowerPlotMark('line_y', { y: 'avg(Duration)' }, undefined)).toEqual({
      marks: [{ lineY: { y: 'avg(Duration)', curve: 'monotone-x' } }],
    });
  });
});

describe('lowerPlotMark over a source with a window but no time column', () => {
  it('refuses to leave the domain axis to the row index', () => {
    expect(() => lowerPlotMark('line_y', { y: 'avg(Duration)' } as never, AXISLESS)).toThrowError(
      MarkTimeAxisMissingError,
    );
  });

  it('names the channel and what the mark could bind instead', () => {
    expect(() => lowerPlotMark('line_y', { y: 'avg(Duration)' } as never, AXISLESS)).toThrowError(
      /`x` channel to the source[\s\S]*"avg\(Duration\)"/,
    );
  });

  it('accepts an explicitly bound axis', () => {
    expect(lowerPlotMark('line_y', { x: 'Started', y: 'avg(d)' } as never, AXISLESS)).toEqual({
      marks: [{ lineY: { x: 'Started', y: 'avg(d)', curve: 'monotone-x' } }],
    });
  });

  it('leaves a constant-only mark alone', () => {
    expect(lowerPlotMark('line_y', { y: 100 } as never, AXISLESS)).toEqual({
      marks: [{ lineY: { y: 100 } }],
    });
  });
});
