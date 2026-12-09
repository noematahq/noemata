import { describe, expect, test } from 'vitest';
import * as Plot from '@observablehq/plot';
import { Table } from '@noemata/table/table.ts';
import type { MarkWithDataTable } from '@noemata/frames/shared/blocks/nodes/blocks/plot/mark_with_data_table.ts';
import { barBandsForMarks } from './bar_bands.ts';
import { buildBarGeometry, hitTestBars, indexBarBands, type BarScales } from './bar_hit_test.ts';
import { toPlotMark } from './to_plot_mark.ts';

// @vitest-environment jsdom

function barX(props: Record<string, unknown>, table: Table): MarkWithDataTable {
  return { mark: { barX: props } as never, table };
}

/** A linear value scale over `[0, 100]` → `[0, 200]px`, so a unit is 2px. */
function valueScale(): Plot.Scale {
  return {
    type: 'linear',
    domain: [0, 100],
    range: [0, 200],
    apply: (value) => Number(value) * 2,
  } as Plot.Scale;
}

/** A band scale: `domain.length` slots of 20px, from `start`, with no padding. */
function bandScale(domain: string[], start = 0): Plot.Scale {
  return {
    type: 'band',
    domain,
    range: [start, start + domain.length * 20],
    bandwidth: 20,
    step: 20,
    apply: (value) => start + domain.indexOf(String(value)) * 20,
  } as Plot.Scale;
}

/** The hit at `(px, py)` as a readable line, or `'—'` for a miss. */
function hitAt(scales: BarScales, marks: MarkWithDataTable[], px: number, py: number): string {
  const bands = barBandsForMarks(marks, String);
  const hit = hitTestBars(indexBarBands(bands), buildBarGeometry(scales), px, py);
  if (hit === null) {
    return '—';
  }
  const facet = [hit.band.fx, hit.band.fy].filter((value) => value !== undefined).join('/');
  return `${facet ? `${facet} ` : ''}${hit.band.text} ${
    hit.segment === null ? 'past-end' : String(hit.segment.fill)
  }`;
}

describe('hitTestBars', () => {
  const table = Table.fromDocuments([
    { Service: 'api', Outcome: 'ok', Count: 60 },
    { Service: 'api', Outcome: 'error', Count: 30 },
    { Service: 'db', Outcome: 'ok', Count: 4 },
  ]);
  const marks = [barX({ x: 'Count', y: 'Service', fill: 'Outcome' }, table)];
  const scales: BarScales = { value: valueScale(), band: bandScale(['api', 'db']) };

  test('resolves the band from the pointer row and the segment from its column', () => {
    // `api` occupies y 0–20; its stack runs ok 0–120px then error 120–180px.
    expect(hitAt(scales, marks, 40, 10)).toBe('api ok');
    expect(hitAt(scales, marks, 150, 10)).toBe('api error');
  });

  test('the whole row hits, so a bar too short to aim at is still readable', () => {
    // `db` is 8px long. Anywhere in its row reads out the band; past the bar's
    // end there is no segment to single out.
    expect(hitAt(scales, marks, 4, 30)).toBe('db ok');
    expect(hitAt(scales, marks, 190, 30)).toBe('db past-end');
  });

  test('misses outside the plot frame', () => {
    expect(hitAt(scales, marks, 40, -5)).toBe('—');
    expect(hitAt(scales, marks, 40, 45)).toBe('—');
    expect(hitAt(scales, marks, 220, 10)).toBe('—');
  });

  test('misses a band no mark drew', () => {
    const sparse = [
      barX({ x: 'Count', y: 'Service' }, Table.fromDocuments([{ Service: 'api', Count: 10 }])),
    ];
    const threeBands: BarScales = { value: valueScale(), band: bandScale(['api', 'db', 'web']) };
    expect(hitAt(threeBands, sparse, 10, 10)).toBe('api null');
    expect(hitAt(threeBands, sparse, 10, 30)).toBe('—');
  });

  test('a facet shifts the frame, so each subplot hit-tests its own bands', () => {
    const faceted = Table.fromDocuments([
      { Service: 'api', Region: 'eu', Count: 90 },
      { Service: 'api', Region: 'us', Count: 20 },
    ]);
    // Two 220px-wide facet columns; the shared value scale spans one of them.
    const withFacets: BarScales = {
      value: valueScale(),
      band: bandScale(['api']),
      fx: bandScale(['eu', 'us']) as Plot.Scale,
    };
    // Widen the facet bands to the facet's own pitch.
    withFacets.fx = {
      type: 'band',
      domain: ['eu', 'us'],
      range: [0, 440],
      bandwidth: 220,
      step: 220,
      apply: (value) => (String(value) === 'eu' ? 0 : 220),
    } as Plot.Scale;
    const facetMarks = [barX({ x: 'Count', y: 'Service', fx: 'Region' }, faceted)];

    expect(hitAt(withFacets, facetMarks, 100, 10)).toBe('eu api null');
    // 220 + 20px into the second facet: inside `us`'s 40px bar.
    expect(hitAt(withFacets, facetMarks, 240, 10)).toBe('us api null');
    // …and past its end, but still in its row.
    expect(hitAt(withFacets, facetMarks, 400, 10)).toBe('us api past-end');
  });
});

/**
 * The geometry above is only right if a facet's translate really is
 * `facetBand.start - valueRange.start`. Render a faceted stacked bar with Plot
 * itself and check every hit against the `<rect>` the browser would paint.
 */
describe('against a rendered plot', () => {
  const table = Table.fromDocuments([
    { Service: 'api', Region: 'eu', Outcome: 'ok', Count: 60 },
    { Service: 'api', Region: 'eu', Outcome: 'error', Count: 30 },
    { Service: 'db', Region: 'eu', Outcome: 'ok', Count: 40 },
    { Service: 'api', Region: 'us', Outcome: 'ok', Count: 15 },
    { Service: 'db', Region: 'us', Outcome: 'error', Count: 70 },
  ]);
  const entry = barX({ x: 'Count', y: 'Service', fill: 'Outcome', fx: 'Region' }, table);

  /** Every painted bar rect, in the plot's own pixel space. */
  function paintedBars(plot: (SVGSVGElement | HTMLElement) & Plot.Plot) {
    return [...plot.querySelectorAll('rect')].flatMap((rect) => {
      const width = Number(rect.getAttribute('width'));
      const height = Number(rect.getAttribute('height'));
      if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
        return [];
      }
      let dx = 0;
      let dy = 0;
      for (let node: Element | null = rect; node; node = node.parentElement) {
        const translate = /translate\(([-\d.]+)[\s,]([-\d.]+)\)/.exec(
          node.getAttribute('transform') ?? '',
        );
        if (translate) {
          dx += Number(translate[1]);
          dy += Number(translate[2]);
        }
      }
      return [
        {
          x: Number(rect.getAttribute('x')) + dx,
          y: Number(rect.getAttribute('y')) + dy,
          width,
          height,
        },
      ];
    });
  }

  test('every painted bar centre resolves to a band and a segment', () => {
    const plot = Plot.plot({
      marks: [toPlotMark(entry)],
      width: 480,
      height: 200,
      y: { type: 'band' },
    });
    const scales: BarScales = {
      value: plot.scale('x')!,
      band: plot.scale('y')!,
      fx: plot.scale('fx')!,
    };
    const index = indexBarBands(barBandsForMarks([entry], String));
    const geometry = buildBarGeometry(scales);

    const rects = paintedBars(plot);
    // One rect per row of the table — every segment of every facet's bars.
    expect(rects).toHaveLength(table.numRows);

    const readings = rects
      .map((rect) => {
        const hit = hitTestBars(index, geometry, rect.x + rect.width / 2, rect.y + rect.height / 2);
        return hit === null
          ? 'miss'
          : `${String(hit.band.fx)}/${hit.band.text}/${String(hit.segment?.fill)}`;
      })
      .sort();

    expect(readings).toEqual(['eu/api/error', 'eu/api/ok', 'eu/db/ok', 'us/api/ok', 'us/db/error']);
  });
});
