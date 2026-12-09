import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { GroupingLabelMissingError } from './grouping_set_errors.ts';
import { groupingSetPredicate, requireGroupingLabel } from './grouping_set_query.ts';

describe('requireGroupingLabel', () => {
  test('returns the table when it has the label column', () => {
    const table = Table.fromArrays({ grouping: ['totals'], runs: [1] });
    expect(requireGroupingLabel(table, 'grouping')).toBe(table);
  });

  test('throws GroupingLabelMissingError listing the table columns when the label column is missing', () => {
    const plain = Table.fromArrays({ ServiceName: ['checkout'], total: [1] });
    expect(() => requireGroupingLabel(plain, 'grouping')).toThrow(GroupingLabelMissingError);
    expect(() => requireGroupingLabel(plain, 'grouping')).toThrow(/the columns ServiceName, total/);
  });
});

describe('groupingSetPredicate', () => {
  test('compares the label column with the set name as text', () => {
    expect(groupingSetPredicate('grouping', '1')).toEqual({
      kind: 'binary',
      body: {
        left: { kind: 'identifier', body: 'grouping' },
        operator: { equal: {} },
        right: { kind: 'literal', body: { string: { value: '1' } } },
      },
    });
  });
});
