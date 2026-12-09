import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import type { MarkWithDataTable } from '@noemata/frames/shared/blocks/nodes/blocks/plot/mark_with_data_table.ts';
import { barBandsFor, barBandsForMarks, outerFillOf, type BarBand } from './bar_bands.ts';

function barX(props: Record<string, unknown>, table: Table): MarkWithDataTable {
  return { mark: { barX: props } as never, table };
}

/** One band as a readable line: its identity, then each segment's extent. */
function serialize(band: BarBand): string {
  const segments = band.segments
    .map((segment) => `${String(segment.fill)}:${segment.start}→${segment.end}`)
    .join(' ');
  const facet = [band.fx, band.fy].filter((value) => value !== undefined).join('/');
  return `${facet ? `${facet} ` : ''}${band.text} total=${band.total} [${segments}]`;
}

describe('barBandsFor', () => {
  test('stacks a band once, in data order, keeping its outermost fill', () => {
    const table = Table.fromDocuments([
      { Service: 'api', Outcome: 'ok', Count: 60 },
      { Service: 'api', Outcome: 'error', Count: 30 },
      { Service: 'db', Outcome: 'ok', Count: 4 },
    ]);
    const mark = barBandsFor(barX({ x: 'Count', y: 'Service', fill: 'Outcome' }, table), String);

    expect(mark?.bands.map(serialize)).toEqual([
      'api total=90 [ok:0→60 error:60→90]',
      'db total=4 [ok:0→4]',
    ]);
    expect(mark?.fillColumn).toBe('Outcome');
    expect(mark?.valueColumn).toBe('Count');
    expect(mark && outerFillOf(mark.bands[0])).toBe('error');
  });

  test('positive and negative segments accumulate away from the origin separately', () => {
    const table = Table.fromDocuments([
      { Service: 'api', Outcome: 'gain', Delta: 40 },
      { Service: 'api', Outcome: 'loss', Delta: -25 },
      { Service: 'api', Outcome: 'gain2', Delta: 10 },
    ]);
    const mark = barBandsFor(barX({ x: 'Delta', y: 'Service', fill: 'Outcome' }, table), String);

    expect(mark?.bands.map(serialize)).toEqual(['api total=25 [gain:0→40 loss:0→-25 gain2:40→50]']);
  });

  test('keys each facet separately, and renders bands through the axis format', () => {
    const table = Table.fromDocuments([
      { Service: 'api', Region: 'eu', Count: 90 },
      { Service: 'api', Region: 'us', Count: 80 },
    ]);
    const mark = barBandsFor(
      barX({ x: 'Count', y: 'Service', fx: 'Region' }, table),
      (band) => `${String(band)}!`,
    );

    expect(mark?.bands.map(serialize)).toEqual([
      'eu api! total=90 [null:0→90]',
      'us api! total=80 [null:0→80]',
    ]);
  });

  test('a bar with a constant fill carries it on the mark, not the segments', () => {
    const table = Table.fromDocuments([{ Service: 'api', Count: 90 }]);
    const mark = barBandsFor(
      barX({ x: 'Count', y: 'Service', fill: { literal: 'steelblue' } }, table),
      String,
    );

    expect(mark?.constantFill).toBe('steelblue');
    expect(mark?.fillColumn).toBeNull();
  });

  test('drops rows with no band or a non-finite value', () => {
    const table = Table.fromDocuments([
      { Service: 'api', Count: 90 },
      { Service: null, Count: 5 },
      { Service: 'db', Count: null },
    ]);

    expect(barBandsFor(barX({ x: 'Count', y: 'Service' }, table), String)?.bands.map(serialize)) //
      .toEqual(['api total=90 [null:0→90]']);
  });

  test('is null for a mark that is not a horizontal bar, or whose band is not a column', () => {
    const table = Table.fromDocuments([{ Service: 'api', Count: 90 }]);
    expect(
      barBandsFor({ mark: { barY: { y: 'Count', x: 'Service' } } as never, table }, String),
    ).toBeNull();
    expect(barBandsFor(barX({ x: 'Count', y: { literal: 'all' } }, table), String)).toBeNull();
  });

  test('across marks, only the horizontal bars contribute', () => {
    const table = Table.fromDocuments([{ Service: 'api', Count: 90 }]);
    expect(
      barBandsForMarks(
        [
          { mark: { line: { x: 'Count', y: 'Service' } } as never, table },
          barX({ x: 'Count', y: 'Service' }, table),
        ],
        String,
      ).map((mark) => mark.valueColumn),
    ).toEqual(['Count']);
  });
});
