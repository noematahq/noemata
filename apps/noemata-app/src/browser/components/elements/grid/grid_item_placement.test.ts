import { describe, expect, it } from 'vitest';
import { GRID_COLUMN_STEPS, gridItemPlacement } from './grid_item_placement.ts';

/** Every step a grid renders, narrowest first, ending at its authored count. */
function everyStep(input: Parameters<typeof gridItemPlacement>[0]) {
  return Object.fromEntries(
    [...GRID_COLUMN_STEPS, input.gridCols].map((step) => [
      `${Math.min(step, input.gridCols)} cols`,
      gridItemPlacement(input, step),
    ]),
  );
}

describe('gridItemPlacement', () => {
  it('scales a span to its share of the row rather than overflowing a narrow grid', () => {
    // A quarter of a 12-column KPI row stays a quarter: 1-up, 2-up, 4-up.
    expect(everyStep({ gridCols: 12, cols: 3, rows: 1 })).toEqual({
      '1 cols': { gridColumn: 'span 1', gridRow: 'span 1' },
      '2 cols': { gridColumn: 'span 1', gridRow: 'span 1' },
      '4 cols': { gridColumn: 'span 1', gridRow: 'span 1' },
      '12 cols': { gridColumn: 'span 3', gridRow: 'span 1' },
    });
  });

  it('keeps the ratio between unequal siblings — an 8/4 split stays 3/1 at four columns', () => {
    expect(everyStep({ gridCols: 12, cols: 8, rows: 4 })['4 cols']).toEqual({
      gridColumn: 'span 3',
      gridRow: 'span 4',
    });
    expect(everyStep({ gridCols: 12, cols: 4, rows: 4 })['4 cols']).toEqual({
      gridColumn: 'span 1',
      gridRow: 'span 4',
    });
  });

  it('never collapses an item to nothing, however small its share', () => {
    expect(gridItemPlacement({ gridCols: 12, cols: 1, rows: 1 }, 2).gridColumn).toBe('span 1');
  });

  it('never spans more columns than the step renders', () => {
    // A `cols: 2` grid tops out at 2 columns, so a full-width item stays 2 —
    // the step count is a ceiling, not the divisor.
    expect(everyStep({ gridCols: 2, cols: 1, rows: 1 })).toEqual({
      '1 cols': { gridColumn: 'span 1', gridRow: 'span 1' },
      '2 cols': { gridColumn: 'span 1', gridRow: 'span 1' },
    });
  });

  it('is what a collapse:false grid asks for at every width — the authored placement', () => {
    // The component skips the container steps entirely in that mode, so the
    // only call it makes is at the grid's own column count.
    expect(gridItemPlacement({ gridCols: 3, cols: 1, rows: 1 }, 3)).toEqual({
      gridColumn: 'span 1',
      gridRow: 'span 1',
    });
  });

  it('applies an x/y pin only where the full authored template exists', () => {
    const pinned = { gridCols: 12, cols: 3, rows: 2, x: 6, y: 0 };
    expect(everyStep(pinned)).toEqual({
      '1 cols': { gridColumn: 'span 1', gridRow: 'span 2' },
      '2 cols': { gridColumn: 'span 1', gridRow: 'span 2' },
      '4 cols': { gridColumn: 'span 1', gridRow: 'span 2' },
      '12 cols': { gridColumn: '7 / span 3', gridRow: '1 / span 2' },
    });
  });

  it('pins as soon as the step reaches a small grid’s own column count', () => {
    expect(gridItemPlacement({ gridCols: 2, cols: 1, rows: 1, x: 1 }, 2).gridColumn).toBe(
      '2 / span 1',
    );
  });
});
