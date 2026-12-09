import { describe, expect, it } from 'vitest';
import { inferPlotScaleKinds, kindToPositionalScaleType } from './plot_infer_scales.ts';

describe('inferPlotScaleKinds', () => {
  it('pins the value axis quantitative and sets zero for magnitude marks', () => {
    expect(
      inferPlotScaleKinds([{ type: 'area_y', element: 'areaY', facets: { fx: false, fy: false } }]),
    ).toEqual({
      y: { kind: 'quantitative', zero: true },
    });
    expect(
      inferPlotScaleKinds([{ type: 'bar_y', element: 'barY', facets: { fx: false, fy: false } }]),
    ).toEqual({
      x: { kind: 'categorical', zero: false },
      y: { kind: 'quantitative', zero: true },
    });
  });

  it('does not set zero for line/dot/rule', () => {
    expect(
      inferPlotScaleKinds([{ type: 'line_y', element: 'lineY', facets: { fx: false, fy: false } }]),
    ).toEqual({
      y: { kind: 'quantitative', zero: false },
    });
    expect(
      inferPlotScaleKinds([{ type: 'rule_y', element: 'ruleY', facets: { fx: false, fy: false } }]),
    ).toEqual({
      y: { kind: 'quantitative', zero: false },
    });
  });

  it('resolves an auto domain axis from the bound column kind', () => {
    expect(
      inferPlotScaleKinds([
        {
          type: 'line_y',
          element: 'lineY',
          facets: { fx: false, fy: false },
          bound: { x: 'temporal' },
        },
      ]),
    ).toEqual({
      x: { kind: 'temporal', zero: false },
      y: { kind: 'quantitative', zero: false },
    });
    // Unbound auto axis stays absent (Plot infers it at render).
    expect(
      inferPlotScaleKinds([{ type: 'line_y', element: 'lineY', facets: { fx: false, fy: false } }]),
    ).toEqual({
      y: { kind: 'quantitative', zero: false },
    });
  });

  it('infers color and size kinds from bound columns', () => {
    expect(
      inferPlotScaleKinds([
        {
          type: 'dot',
          element: 'dot',
          facets: { fx: false, fy: false },
          bound: { x: 'quantitative', y: 'quantitative', size: 'quantitative' },
        },
      ]),
    ).toEqual({
      x: { kind: 'quantitative', zero: false },
      y: { kind: 'quantitative', zero: false },
      size: 'quantitative',
    });
    // A cell is a heatmap: both axes default to band with a small GitHub-style gutter.
    expect(
      inferPlotScaleKinds([
        {
          type: 'cell',
          element: 'cell',
          facets: { fx: false, fy: false },
          bound: { color: 'quantitative' },
        },
      ]),
    ).toEqual({
      x: { kind: 'categorical', zero: false, gap: 0.15 },
      y: { kind: 'categorical', zero: false, gap: 0.15 },
      color: 'quantitative',
    });
  });

  it('abuts a faceted bar’s inner domain band (the facet scale spaces the groups)', () => {
    expect(
      inferPlotScaleKinds([
        {
          type: 'bar_y',
          element: 'barY',
          bound: { x: 'categorical', y: 'quantitative' },
          facets: { fx: true, fy: false },
        },
      ]),
    ).toEqual({
      x: { kind: 'categorical', zero: false, gap: 0 },
      y: { kind: 'quantitative', zero: true },
    });
    // A bar_x measures along x, so its domain is y and `fy` is what groups it.
    expect(
      inferPlotScaleKinds([
        {
          type: 'bar_x',
          element: 'barX',
          bound: { x: 'quantitative', y: 'categorical' },
          facets: { fx: false, fy: true },
        },
      ]),
    ).toEqual({
      x: { kind: 'quantitative', zero: true },
      y: { kind: 'categorical', zero: false, gap: 0 },
    });
  });

  it('keeps the domain padding when the facet is on the other axis (small multiples)', () => {
    // `fy` on a bar_y stacks subplots vertically; each keeps a normal x band.
    expect(
      inferPlotScaleKinds([
        {
          type: 'bar_y',
          element: 'barY',
          bound: { x: 'categorical', y: 'quantitative' },
          facets: { fx: false, fy: true },
        },
      ]),
    ).toEqual({
      x: { kind: 'categorical', zero: false },
      y: { kind: 'quantitative', zero: true },
    });
  });

  it('ORs zero across marks sharing an axis in a multi plot', () => {
    expect(
      inferPlotScaleKinds([
        { type: 'area_y', element: 'areaY', facets: { fx: false, fy: false } },
        { type: 'line_y', element: 'lineY', facets: { fx: false, fy: false } },
      ]),
    ).toEqual({
      y: { kind: 'quantitative', zero: true },
    });
    expect(
      inferPlotScaleKinds([
        { type: 'line_y', element: 'lineY', facets: { fx: false, fy: false } },
        { type: 'line_y', element: 'lineY', facets: { fx: false, fy: false } },
      ]),
    ).toEqual({
      y: { kind: 'quantitative', zero: false },
    });
  });

  it('lets a temporal bound override the categorical bar/cell default', () => {
    // A bar over time was retagged to bucket-wide rects, so its x is a time scale.
    expect(
      inferPlotScaleKinds([
        {
          type: 'bar_y',
          element: 'rectY',
          facets: { fx: false, fy: false },
          bound: { x: 'temporal', y: 'quantitative' },
        },
      ]),
    ).toEqual({
      x: { kind: 'temporal', zero: false },
      y: { kind: 'quantitative', zero: true },
    });
    // A ranked categorical bar (non-temporal bound) stays a band.
    expect(
      inferPlotScaleKinds([
        {
          type: 'bar_y',
          element: 'barY',
          facets: { fx: false, fy: false },
          bound: { x: 'categorical' },
        },
      ]),
    ).toEqual({
      x: { kind: 'categorical', zero: false },
      y: { kind: 'quantitative', zero: true },
    });
  });

  it('holds a band-pinned axis at categorical however the column is typed', () => {
    // A temporal column under a mark the over-time rewrite did NOT retag (a
    // source whose rows are not bucketed, so `barY` stays `barY`): Plot's bar
    // channel is `band`, and a `utc` axis beside it throws
    // `scale incompatible with channel` from inside `Plot.plot`.
    expect(
      inferPlotScaleKinds([
        {
          type: 'bar_y',
          element: 'barY',
          facets: { fx: false, fy: false },
          bound: { x: 'temporal', y: 'quantitative' },
        },
      ]),
    ).toEqual({
      x: { kind: 'categorical', zero: false },
      y: { kind: 'quantitative', zero: true },
    });
    // Same for an un-retagged heatmap cell — both of a cell's axes are bands.
    expect(
      inferPlotScaleKinds([
        {
          type: 'cell',
          element: 'cell',
          facets: { fx: false, fy: false },
          bound: { x: 'temporal', y: 'categorical', color: 'quantitative' },
        },
      ]),
    ).toEqual({
      x: { kind: 'categorical', zero: false, gap: 0.15 },
      y: { kind: 'categorical', zero: false, gap: 0.15 },
      color: 'quantitative',
    });
    // The retagged heatmap is a continuous `rectX`: only its series axis bands.
    expect(
      inferPlotScaleKinds([
        {
          type: 'cell',
          element: 'heatmap',
          facets: { fx: false, fy: false },
          bound: { x: 'temporal', y: 'categorical', color: 'quantitative' },
        },
      ]),
    ).toEqual({
      x: { kind: 'temporal', zero: false, gap: 0.15 },
      y: { kind: 'categorical', zero: false, gap: 0.15 },
      color: 'quantitative',
    });
  });

  it('reconciles conflicting kinds on a shared axis by precedence', () => {
    // bar wants a band x, line a temporal x — categorical wins.
    expect(
      inferPlotScaleKinds([
        { type: 'bar_y', element: 'barY', facets: { fx: false, fy: false } },
        {
          type: 'line_y',
          element: 'lineY',
          facets: { fx: false, fy: false },
          bound: { x: 'temporal' },
        },
      ]),
    ).toEqual({
      x: { kind: 'categorical', zero: false },
      y: { kind: 'quantitative', zero: true },
    });
  });
});

describe('kind mapping helpers', () => {
  it('maps kinds to positional scale types', () => {
    expect(kindToPositionalScaleType('quantitative')).toBe('linear');
    expect(kindToPositionalScaleType('temporal')).toBe('utc');
    expect(kindToPositionalScaleType('categorical')).toBe('band');
  });
});
