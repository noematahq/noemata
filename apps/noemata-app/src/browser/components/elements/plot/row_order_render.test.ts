import { describe, expect, test } from 'vitest';
import * as Plot from '@observablehq/plot';
import { Table } from '@noemata/table/table.ts';
import type { ElementMark } from '@noemata/frames/shared/blocks/nodes/blocks/plot/marks/mark.ts';
import type { MarkWithDataTable } from '@noemata/frames/shared/blocks/nodes/blocks/plot/mark_with_data_table.ts';
import { orderMarkTable } from '@noemata/frames/shared/blocks/nodes/blocks/plot/plot_row_order.ts';
import { toPlotMark } from './to_plot_mark.ts';

// @vitest-environment jsdom
// The geometry `orderMarkTable`'s row order buys, asserted through a real Plot
// render: `plot_row_order.test.ts` pins the order it produces, this pins that
// Plot draws what that order promises — a stacked area whose bands rest on one
// another and paths that sweep their domain axis once.

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 4, 15);

/** Costs per (day, series), deliberately uneven so a wrong layer is visible. */
const COSTS: Record<string, number[]> = {
  alpha: [10, 40, 20],
  beta: [50, 5, 60],
  gamma: [30, 30, 5],
};

/**
 * The (day × series) grid in a scrambled row order — what a `GROUP BY` with no
 * `ORDER BY` hands back. Days interleave and the series order differs per day.
 */
const SCRAMBLED = [
  ['beta', 1],
  ['alpha', 2],
  ['gamma', 0],
  ['beta', 2],
  ['alpha', 0],
  ['gamma', 1],
  ['beta', 0],
  ['gamma', 2],
  ['alpha', 1],
] as const;

function scrambledTable(): Table {
  return Table.fromDocuments(
    SCRAMBLED.map(([Family, day]) => ({
      Day: new Date(T0 + day * DAY),
      Family,
      Cost: COSTS[Family]![day]!,
    })),
  );
}

/** Render a mark over the reducer-ordered form of a scrambled table. */
function render(markInput: object, table = scrambledTable()): SVGSVGElement | HTMLElement {
  const mark = markInput as ElementMark;
  const entry: MarkWithDataTable = { mark, table: orderMarkTable(table, mark) };
  return Plot.plot({ marks: [toPlotMark(entry)] });
}

/** Every coordinate pair of a path's `d`, in the order the path visits them. */
function pathPoints(d: string): Array<[number, number]> {
  return [...d.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)].map(([, x, y]) => [+x, +y]);
}

/**
 * An area band's two edges. Plot traces the top edge left→right and the bottom
 * edge back right→left, one point per row, so the halves split evenly and the
 * bottom reverses into the same left→right order as the top.
 */
function bandEdges(d: string): { top: Array<[number, number]>; bottom: Array<[number, number]> } {
  const points = pathPoints(d);
  const half = points.length / 2;
  return { top: points.slice(0, half), bottom: points.slice(half).reverse() };
}

/** The `d` of every path Plot drew for a mark (one per series). */
function markPaths(svg: SVGSVGElement | HTMLElement, ariaLabel: string): string[] {
  return [...svg.querySelectorAll(`g[aria-label="${ariaLabel}"] path`)].map((path) =>
    path.getAttribute('d')!,
  );
}

describe('row order (areaY over unsorted rows)', () => {
  const bandPaths = () =>
    markPaths(render({ areaY: { x: 'Day', y: 'Cost', fill: 'Family' } }), 'area');

  test('stacks: exactly one band sits on the baseline', () => {
    const paths = bandPaths();
    expect(paths).toHaveLength(3);

    // The zero line is the deepest y any band reaches. In a stack only the
    // bottom band's lower edge lies on it; unstacked, every band would.
    const baseline = Math.max(...paths.flatMap((d) => pathPoints(d).map(([, y]) => y)));
    const onBaseline = paths.filter((d) => pathPoints(d).some(([, y]) => y === baseline));
    expect(onBaseline).toHaveLength(1);
  });

  test('traces each band left to right, then back along its bottom edge', () => {
    // A band's `d` is its top edge left→right, then its bottom edge right→left,
    // so x rises to the widest point and falls back — never oscillating, which
    // is what row order would produce.
    for (const d of bandPaths()) {
      const xs = pathPoints(d).map(([x]) => x);
      const apex = xs.indexOf(Math.max(...xs));
      expect(xs.slice(0, apex + 1)).toEqual([...xs.slice(0, apex + 1)].sort((a, b) => a - b));
      expect(xs.slice(apex)).toEqual([...xs.slice(apex)].sort((a, b) => b - a));
    }
  });

  test('rests each band on the one below it, at every x', () => {
    // The stacking contract, stated geometrically: band k's bottom edge is
    // band k-1's top edge, everywhere. A layer shuffle breaks it at the x where
    // the series swap places.
    const bands = bandPaths()
      .map(bandEdges)
      .sort((a, b) => b.bottom[0]![1] - a.bottom[0]![1]); // baseline (deepest) first
    for (let i = 1; i < bands.length; i++) {
      expect(bands[i]!.bottom).toEqual(bands[i - 1]!.top);
    }
  });
});

describe('row order (lineY over unsorted rows)', () => {
  test('draws each series left to right', () => {
    const paths = markPaths(render({ lineY: { x: 'Day', y: 'Cost', stroke: 'Family' } }), 'line');
    expect(paths).toHaveLength(3);
    for (const d of paths) {
      const xs = pathPoints(d).map(([x]) => x);
      expect(xs).toEqual([...xs].sort((a, b) => a - b));
    }
  });
});

describe('row order (marks without a series channel)', () => {
  test('renders a single-series area (no series for `order: z` to read)', () => {
    const table = Table.fromDocuments(
      [2, 0, 1].map((day) => ({ Day: new Date(T0 + day * DAY), Cost: (day + 1) * 10 })),
    );
    const paths = markPaths(render({ areaY: { x: 'Day', y: 'Cost' } }, table), 'area');
    expect(paths).toHaveLength(1);
    const xs = pathPoints(paths[0]!).map(([x]) => x);
    expect(Math.max(...xs)).toBeGreaterThan(Math.min(...xs));
  });
});
