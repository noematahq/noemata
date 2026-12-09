import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import {
  adaptNoemataTable,
  getPlotMarkFn,
  renameOptionsForPlot,
  unwrapChannelValues,
  withDefaultColor,
} from './to_plot_mark.ts';

describe('unwrapChannelValues', () => {
  test('passes through column-reference strings and primitives', () => {
    expect(unwrapChannelValues({ x: 'col', y: 'other', r: 5 })).toEqual({
      x: 'col',
      y: 'other',
      r: 5,
    });
  });

  test('unwraps `{ literal: value }` to the inner value', () => {
    expect(
      unwrapChannelValues({
        stroke: { literal: 'steelblue' },
        fillOpacity: { literal: 0.5 },
      }),
    ).toEqual({ stroke: 'steelblue', fillOpacity: 0.5 });
  });

  test('mixes wrapped and unwrapped values', () => {
    expect(unwrapChannelValues({ x: 'col', fill: { literal: 'red' } })).toEqual({
      x: 'col',
      fill: 'red',
    });
  });

  test('preserves null channel values without crashing', () => {
    expect(unwrapChannelValues({ stroke: null, fill: 'col' })).toEqual({
      stroke: null,
      fill: 'col',
    });
  });

  test('unwraps `{ literal: null }` to null', () => {
    expect(unwrapChannelValues({ stroke: { literal: null } })).toEqual({ stroke: null });
  });
});

describe('renameOptionsForPlot', () => {
  test('renames authored snake_case options to Observable Plot camelCase', () => {
    expect(
      renameOptionsForPlot({
        x: 'col',
        fill_opacity: 0.5,
        stroke_opacity: 0.2,
        stroke_width: 1.5,
        stroke_dasharray: '4,2',
        border_radius: 2,
        positive_fill: 'green',
        negative_fill: 'blue',
      }),
    ).toEqual({
      x: 'col',
      fillOpacity: 0.5,
      strokeOpacity: 0.2,
      strokeWidth: 1.5,
      strokeDasharray: '4,2',
      rx: 2,
      positiveFill: 'green',
      negativeFill: 'blue',
    });
  });

  test('passes through keys that need no rename', () => {
    expect(renameOptionsForPlot({ x: 'a', y: 'b', fill: 'c', opacity: 0.4 })).toEqual({
      x: 'a',
      y: 'b',
      fill: 'c',
      opacity: 0.4,
    });
  });
});

describe('getPlotMarkFn', () => {
  test('returns a callable Plot mark constructor for a known type', () => {
    expect(typeof getPlotMarkFn('line')).toBe('function');
    expect(typeof getPlotMarkFn('barY')).toBe('function');
    expect(typeof getPlotMarkFn('dot')).toBe('function');
  });

  test('throws for an unknown mark type', () => {
    expect(() => getPlotMarkFn('definitelyNotAMark')).toThrow(/Unknown Observable Plot mark type/);
  });
});

describe('adaptNoemataTable', () => {
  test('routes codec column reads through the decode boundary', () => {
    const table = Table.fromArrays(
      { id: [1, 2], payload: [{ k: 1 }, { k: 2 }] },
      {
        columnMeta: {
          payload: { codec: 'json' },
        },
      },
    );
    const adapted = adaptNoemataTable(table);
    expect(adapted.getChild('payload')?.toArray()).toEqual([{ k: 1 }, { k: 2 }]);
    expect(Array.from(adapted.getChild('id')?.toArray() as Iterable<number>)).toEqual([1, 2]);
    expect(adapted.getChild('missing')).toBeNull();
    expect(adapted.numRows).toBe(2);
  });
});

describe('withDefaultColor', () => {
  // The first categorical slot — what series #1 gets from the colour scale.
  const DEFAULT = 'var(--chakra-colors-chart-categorical-1)';

  test('strokes a path mark that carries no colour', () => {
    expect(withDefaultColor('line', { x: 'ts', y: 'value' })).toEqual({
      x: 'ts',
      y: 'value',
      stroke: DEFAULT,
    });
  });

  test('fills a filled mark that carries no colour', () => {
    expect(withDefaultColor('barY', { x: 'ts', y: 'value' })).toEqual({
      x: 'ts',
      y: 'value',
      fill: DEFAULT,
    });
  });

  test('leaves a mark that already has its channel — the series column included', () => {
    expect(withDefaultColor('line', { y: 'value', stroke: '__series' })).toEqual({
      y: 'value',
      stroke: '__series',
    });
    expect(withDefaultColor('barY', { y: 'value', fill: 'steelblue' })).toEqual({
      y: 'value',
      fill: 'steelblue',
    });
  });

  test('leaves the self-colouring marks alone', () => {
    // A grid mark's measure *is* its colour channel; a difference paints by sign.
    expect(withDefaultColor('cell', { x: 'day', y: 'hour' })).toEqual({ x: 'day', y: 'hour' });
    expect(withDefaultColor('heatmap', { x: 'ts' })).toEqual({ x: 'ts' });
    expect(withDefaultColor('differenceY', { x: 'ts', y1: 'a', y2: 'b' })).toEqual({
      x: 'ts',
      y1: 'a',
      y2: 'b',
    });
  });
});
