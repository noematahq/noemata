import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import type { ElementMark } from './marks/mark.ts';
import { facetRowValues } from './facet_rows.ts';

const rows = {
  mark: { lineY: { x: 'ts', y: 'v', fy: 'service' } } as ElementMark,
  table: Table.fromArrays({ ts: [1, 2, 3], v: [1, 2, 3], service: ['b', 'a', 'b'] }),
};
const unfaceted = {
  mark: { ruleX: { x: 'at' } } as ElementMark,
  table: Table.fromArrays({ at: [1] }),
};

describe('facetRowValues', () => {
  test('collects the distinct fy values across the faceted marks, ascending', () => {
    expect(facetRowValues([rows, unfaceted], undefined)).toEqual(['a', 'b']);
  });

  test('an authored domain decides the rows and their order', () => {
    expect(facetRowValues([rows], ['b', 'a', 'c'])).toEqual(['b', 'a', 'c']);
  });
});
