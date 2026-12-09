import { describe, expect, test } from 'vitest';
import * as Plot from '@observablehq/plot';
import { Table } from '@noemata/table/table.ts';
import type { MarkWithDataTable } from '@noemata/frames/shared/blocks/nodes/blocks/plot/mark_with_data_table.ts';
import type { ContrastInks } from '../util/contrast_text.ts';
import { barBandsFor, type MarkBarBands } from './bar_bands.ts';
import {
  buildBandLabelMarks,
  placeBandLabel,
  type BandLabelContext,
  type BandLabelGeometry,
} from './bar_band_labels.ts';
import { toPlotMark } from './to_plot_mark.ts';

// @vitest-environment jsdom

const INKS: ContrastInks = { fg: '#000000', bg: '#ffffff' };

/** The value scale: `[0, 100]` over `[0, 200]px`, so a unit is 2px. */
function valueScale(domain: [number, number] = [0, 100]): Plot.Scale {
  return {
    type: 'linear',
    domain,
    range: [0, 200],
    apply: (value) => Number(value) * 2,
  } as Plot.Scale;
}

/** A categorical colour scale: the fill column's values mapped to their colours. */
function colorScale(colors: Record<string, string>): Plot.Scale {
  return {
    type: 'categorical',
    domain: Object.keys(colors),
    range: Object.values(colors),
    apply: (value) => colors[String(value)] ?? null,
  } as Plot.Scale;
}

function context(overrides: Partial<BandLabelContext> = {}): BandLabelContext {
  return {
    placement: 'prefer_outside',
    inks: INKS,
    // A predictable 6px per character, so a fit is arithmetic rather than a font.
    measureText: (text) => text.length * 6,
    resolveColor: (color) => color,
    ...overrides,
  };
}

function barX(props: Record<string, unknown>, table: Table): MarkWithDataTable {
  return { mark: { barX: props } as never, table };
}

/** Every band of a mark, placed and serialized as a readable line. */
function place(
  entry: MarkWithDataTable,
  ctx: BandLabelContext,
  geometry: BandLabelGeometry = { value: valueScale() },
): string[] {
  const mark = bandsOf(entry);
  return mark.bands.map((band) => {
    const placed = placeBandLabel(band, mark.constantFill, geometry, ctx);
    return placed === null
      ? `${band.text} unplaced`
      : `${band.text} total=${band.total} ${placed.inside ? 'inside' : 'outside'} ${
          placed.endsPastOrigin ? 'forward' : 'backward'
        } ${placed.knockout ? 'knockout' : 'foreground'}`;
  });
}

function bandsOf(entry: MarkWithDataTable): MarkBarBands {
  const mark = barBandsFor(entry, String);
  if (mark === null) {
    throw new Error('expected a horizontal bar mark');
  }
  return mark;
}

describe('placeBandLabel', () => {
  const table = Table.fromDocuments([
    { Service: 'api', Count: 90 },
    { Service: 'db', Count: 4 },
  ]);

  test('prefer_inside: on the bar when the text fits there, beside it when it does not', () => {
    // 'api' spans 180px and needs 18 + 2×6; 'db' spans 8px and needs 12 + 2×6.
    expect(
      place(barX({ x: 'Count', y: 'Service' }, table), context({ placement: 'prefer_inside' })),
    ).toEqual(['api total=90 inside forward knockout', 'db total=4 outside forward foreground']);
  });

  test('prefer_outside (the default): beside the bar unless the frame is too close', () => {
    const mid = Table.fromDocuments([
      // 90 ends 20px from the frame, too little for an 18px label + padding;
      // 50 leaves 100px, so its label sits beside the bar instead.
      { Service: 'api', Count: 90 },
      { Service: 'db', Count: 50 },
    ]);
    expect(place(barX({ x: 'Count', y: 'Service' }, mid), context())).toEqual([
      'api total=90 inside forward knockout',
      'db total=50 outside forward foreground',
    ]);
    expect(
      place(barX({ x: 'Count', y: 'Service' }, mid), context({ placement: 'prefer_inside' })),
    ).toEqual(['api total=90 inside forward knockout', 'db total=50 inside forward knockout']);
  });

  test('a bar running the other way places its label from the other side', () => {
    const negative = Table.fromDocuments([
      { Service: 'api', Delta: -90 },
      { Service: 'db', Delta: 90 },
    ]);
    expect(
      place(barX({ x: 'Delta', y: 'Service' }, negative), context(), {
        value: valueScale([-100, 100]),
      }),
    ).toEqual(['api total=-90 inside backward knockout', 'db total=90 inside forward knockout']);
  });

  test('an inside label contrasts with the colour its outermost segment renders as', () => {
    const stacked = Table.fromDocuments([
      // The `api` stack totals 90, which leaves no room beside it — so its label
      // lands on the bar, where the outer segment's colour decides the ink.
      { Service: 'api', Outcome: 'ok', Count: 60 },
      { Service: 'api', Outcome: 'error', Count: 30 },
    ]);
    expect(
      place(barX({ x: 'Count', y: 'Service', fill: 'Outcome' }, stacked), context(), {
        value: valueScale(),
        color: colorScale({ ok: '#4269d0', error: '#efb118' }),
      }),
    ).toEqual(['api total=90 inside forward foreground']);
  });
});

describe('rendered with Observable Plot', () => {
  const table = Table.fromDocuments([
    { Service: 'api', Count: 90 },
    { Service: 'db', Count: 4 },
  ]);
  const entry = barX({ x: 'Count', y: 'Service' }, table);

  /**
   * A rendered label's x in the plot's own pixel space: Plot positions a text
   * datum with `transform="translate(x,y)"` and hangs the mark's `dx`/`dy` off
   * the group above it.
   */
  function absoluteX(node: Element): number {
    let total = 0;
    for (let element: Element | null = node; element; element = element.parentElement) {
      const translate = /translate\(([-\d.]+)[\s,]/.exec(element.getAttribute('transform') ?? '');
      if (translate) {
        total += Number(translate[1]);
      }
    }
    return total;
  }

  function render(ctx: BandLabelContext) {
    const marks = [toPlotMark(entry), ...buildBandLabelMarks([bandsOf(entry)], ctx)];
    const plot = Plot.plot({
      marks,
      width: 240,
      height: 120,
      x: { type: 'linear' },
      y: { type: 'band', axis: null },
    });
    return {
      plot,
      labels: [...plot.querySelectorAll('text')]
        .filter((node) => ['api', 'db'].includes(node.textContent ?? ''))
        .map((node) => ({
          text: node.textContent ?? '',
          x: absoluteX(node),
          anchor: node.closest('[text-anchor]')?.getAttribute('text-anchor'),
        })),
    };
  }

  test('one pass places each band on the side its own geometry allows', () => {
    const { plot, labels } = render(context({ placement: 'prefer_inside' }));
    const xScale = plot.scale('x')!;
    const api = labels.find((l) => l.text === 'api');
    const db = labels.find((l) => l.text === 'db');

    // The long bar takes its label; the short one can't, so it flips out.
    expect(api?.anchor).toBe('end');
    expect(db?.anchor).toBe('start');
    expect(api!.x).toBeLessThan(Number(xScale.apply(90)));
    expect(db!.x).toBeGreaterThan(Number(xScale.apply(4)));
  });

  test('every band is drawn exactly once, whichever slot it resolves to', () => {
    for (const placement of ['prefer_inside', 'prefer_outside'] as const) {
      expect(
        render(context({ placement }))
          .labels.map((l) => l.text)
          .sort(),
      ).toEqual(['api', 'db']);
    }
  });
});
