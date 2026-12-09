import { describe, expect, test } from 'vitest';
import type { BarBand, MarkBarBands } from './bar_bands.ts';
import type { BarHit } from './bar_hit_test.ts';
import { barTooltipReadout, type BarTooltipContext } from './bar_tooltip_rows.ts';

const COLORS: Record<string, string> = { ok: '#4269d0', error: '#efb118', warn: '#ff725c' };

function context(overrides: Partial<BarTooltipContext> = {}): BarTooltipContext {
  return {
    formatValue: (value) => `${value}ms`,
    applyColor: (category) => COLORS[String(category)],
    valueLabel: 'Latency',
    topN: 8,
    ...overrides,
  };
}

/** A band whose segments are `[fill, value]` pairs, stacked in order. */
function band(text: string, segments: [string | null, number][]): BarBand {
  let end = 0;
  return {
    band: text,
    text,
    total: segments.reduce((sum, [, value]) => sum + value, 0),
    segments: segments.map(([fill, value]) => {
      const start = end;
      end += value;
      return { fill, value, start, end };
    }),
  };
}

function hit(
  target: BarBand,
  options: { fillColumn?: string | null; constantFill?: string | null; hovered?: number } = {},
): BarHit {
  const mark: MarkBarBands = {
    bands: [target],
    constantFill: options.constantFill ?? null,
    valueColumn: 'Duration',
    fillColumn: options.fillColumn === undefined ? 'Outcome' : options.fillColumn,
  };
  return {
    band: target,
    mark,
    segment: options.hovered === undefined ? null : target.segments[options.hovered],
  };
}

/** The readout as readable lines, so a diff shows the card itself. */
function serialize(readout: ReturnType<typeof barTooltipReadout>): string[] {
  return [
    readout.header,
    ...readout.rows.map(
      (row) =>
        `${row.emphasized ? '*' : ' '} ${row.key} ${row.value}${row.color ? ` ${row.color}` : ''}`,
    ),
    ...(readout.footer === undefined ? [] : [`— ${readout.footer}`]),
  ];
}

describe('barTooltipReadout', () => {
  test('a plain bar reads as one row titled by the value axis', () => {
    expect(
      serialize(barTooltipReadout(hit(band('api', [[null, 90]]), { fillColumn: null }), context())),
    ).toEqual(['api', '  Latency 90ms']);
  });

  test("a plain bar's swatch is the mark's own constant colour", () => {
    const readout = barTooltipReadout(
      hit(band('api', [[null, 90]]), { fillColumn: null, constantFill: 'steelblue' }),
      context(),
    );
    expect(serialize(readout)).toEqual(['api', '  Latency 90ms steelblue']);
  });

  test('a stack reads the whole band, emphasizing the hovered segment', () => {
    const readout = barTooltipReadout(
      hit(
        band('api', [
          ['ok', 60],
          ['error', 30],
        ]),
        { hovered: 1 },
      ),
      context(),
    );
    expect(serialize(readout)).toEqual([
      'api',
      '  ok 60ms #4269d0',
      '* error 30ms #efb118',
      '— Total 90ms',
    ]);
  });

  test('hovering past the end of a stack still reads it out, with nothing emphasized', () => {
    const readout = barTooltipReadout(
      hit(
        band('api', [
          ['ok', 60],
          ['error', 30],
        ]),
      ),
      context(),
    );
    expect(readout.rows.some((row) => row.emphasized)).toBe(false);
    expect(readout.footer).toBe('Total 90ms');
  });

  test('a band split into one category is a single row, not a total', () => {
    const readout = barTooltipReadout(hit(band('api', [['ok', 90]]), { hovered: 0 }), context());
    expect(serialize(readout)).toEqual(['api', '  ok 90ms #4269d0']);
  });

  test('a bar coloured by its own band names the value axis, not the band twice', () => {
    const readout = barTooltipReadout(hit(band('api', [['api', 90]]), { hovered: 0 }), context());
    expect(serialize(readout)).toEqual(['api', '  Latency 90ms']);
  });

  test('past topN the largest segments are kept, the hovered one always among them', () => {
    const stack = band('api', [
      ['ok', 60],
      ['warn', 5],
      ['error', 30],
    ]);
    expect(serialize(barTooltipReadout(hit(stack, { hovered: 1 }), context({ topN: 2 })))).toEqual([
      'api',
      '  ok 60ms #4269d0',
      '* warn 5ms #ff725c',
      '— Total 95ms · +1 more',
    ]);
  });

  test('the value axis format governs every reading', () => {
    const readout = barTooltipReadout(
      hit(
        band('api', [
          ['ok', 0.6],
          ['error', 0.4],
        ]),
        { hovered: 0 },
      ),
      context({ formatValue: (value) => `${Math.round(value * 100)}%` }),
    );
    expect(serialize(readout)).toEqual([
      'api',
      '* ok 60% #4269d0',
      '  error 40% #efb118',
      '— Total 100%',
    ]);
  });
});
