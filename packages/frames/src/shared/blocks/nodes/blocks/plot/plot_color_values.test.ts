import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import type { ElementMark } from './marks/mark.ts';
import type { MarkWithDataTable } from './mark_with_data_table.ts';
import { plotColorValues } from './plot_color_values.ts';

function mark(seriesColumn: string, rows: Array<Record<string, unknown>>): MarkWithDataTable {
  return {
    mark: { '@element/line': { stroke: seriesColumn } } as unknown as ElementMark,
    table: Table.fromDocuments(rows),
  };
}

describe('plotColorValues', () => {
  test('collects the distinct values of the single series column', () => {
    const values = plotColorValues([
      mark('Cat', [{ Cat: 'opus' }, { Cat: 'fable' }, { Cat: 'opus' }]),
    ]);
    expect([...values].sort()).toEqual(['fable', 'opus']);
  });

  test('unions distinct values across marks sharing one series column', () => {
    const values = plotColorValues([
      mark('Cat', [{ Cat: 'opus' }]),
      mark('Cat', [{ Cat: 'fable' }, { Cat: 'opus' }]),
    ]);
    expect([...values].sort()).toEqual(['fable', 'opus']);
  });

  test('returns [] when marks disagree on the series column', () => {
    expect(plotColorValues([mark('A', [{ A: 'x' }]), mark('B', [{ B: 'y' }])])).toEqual([]);
  });

  test('skips null/undefined colour values', () => {
    const values = plotColorValues([mark('Cat', [{ Cat: 'opus' }, { Cat: null }])]);
    expect(values).toEqual(['opus']);
  });

  test('returns [] when no mark carries a series column', () => {
    const bare: MarkWithDataTable = {
      mark: { '@element/line': {} } as unknown as ElementMark,
      table: Table.fromDocuments([{ x: 1 }]),
    };
    expect(plotColorValues([bare])).toEqual([]);
  });
});
