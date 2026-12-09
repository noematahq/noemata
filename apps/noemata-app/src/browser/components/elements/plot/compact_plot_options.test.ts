import { describe, expect, test } from 'vitest';
import type * as Plot from '@observablehq/plot';
import { applyCompactPlotOptions } from './compact_plot_options.ts';

const base: Plot.PlotOptions = {
  marginLeft: 40,
  marginRight: 40,
  axis: true,
  grid: true,
  labelArrow: true,
  y: { domain: [0, 10], tickSize: 4 },
  marks: [],
};

describe('applyCompactPlotOptions', () => {
  test('drops margins, axes and labels, and draws y grid lines without ticks', () => {
    const { marks, y, ...rest } = applyCompactPlotOptions(base, false);
    const { tickFormat, ...yRest } = y ?? {};
    expect(rest).toEqual({
      marginLeft: 0,
      marginRight: 0,
      axis: false,
      label: null,
      labelArrow: false,
      grid: false,
    });
    expect(yRest).toEqual({
      domain: [0, 10],
      axis: 'left',
      grid: true,
      ticks: 2,
      tickSize: 0,
      label: null,
    });
    expect(typeof tickFormat === 'function' ? tickFormat(42, 0) : tickFormat).toBe('');
    expect(marks).toHaveLength(1);
  });

  test('a categorical y axis keeps its scale and draws no grid', () => {
    expect(applyCompactPlotOptions(base, true).y).toEqual(base.y);
  });
});
