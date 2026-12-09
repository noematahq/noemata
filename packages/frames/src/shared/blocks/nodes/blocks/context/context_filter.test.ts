import { describe, expect, test } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import {
  contextFilterToFilter,
  filterToContextFilter,
} from '@noemata/frames/shared/blocks/nodes/blocks/context/context_filter.ts';
import { type ContextFilter } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_filter.ts';
import { filterFromSQL } from '../../../runtime/filter_context.ts';
import { buildFieldFilter } from '../../../runtime/use_field_filter.ts';

describe('contextFilterToFilter', () => {
  test('a SQL predicate is labelled with its SQL', () => {
    expect(contextFilterToFilter('Duration > 100')).toEqual({
      expression: 'Duration > 100',
      label: 'Duration > 100',
    });
    expect(
      contextFilterToFilter({ sql: 'Duration > {min:UInt64}', parameters: { min: 100 } }),
    ).toEqual({
      expression: { sql: 'Duration > {min:UInt64}', parameters: { min: 100 } },
      label: 'Duration > {min:UInt64}',
    });
  });

  test('an expression filter keeps its label and tables', () => {
    expect(
      contextFilterToFilter({ expression: 'Duration > 100', label: 'slow', tables: ['traces'] }),
    ).toEqual({ expression: 'Duration > 100', label: 'slow', tables: ['traces'] });
  });

  test('a field filter builds the same filter a cell menu adds', () => {
    expect(contextFilterToFilter({ field: { column: 'env', value: 'prod' } })).toEqual(
      buildFieldFilter({ column: 'env', value: 'prod', operator: 'eq' }),
    );
    expect(
      contextFilterToFilter({
        field: { column: 'code', value: 500, operator: 'neq', type: 'int64', tables: ['logs'] },
      }),
    ).toEqual(
      buildFieldFilter({
        column: 'code',
        value: 500,
        operator: 'neq',
        type: 'int64',
        tables: ['logs'],
      }),
    );
  });
});

describe('filterToContextFilter', () => {
  test.each<ContextFilter>([
    'Duration > 100',
    { sql: 'Duration > {min:UInt64}', parameters: { min: 100 } },
    { expression: 'Duration > 100', label: 'slow' },
    { expression: 'Duration > 100', tables: ['traces'] },
    { field: { column: 'env', value: 'prod', operator: 'eq' } },
    { field: { column: 'code', value: 500, operator: 'neq', type: 'int64', tables: ['logs'] } },
  ])('round-trips %j', (authored) => {
    expect(filterToContextFilter(contextFilterToFilter(authored))).toEqual(authored);
  });

  test('a filter typed in the filter bar becomes its SQL', () => {
    expect(filterToContextFilter(filterFromSQL('Duration > 100'))).toBe('Duration > 100');
  });

  test('a node expression that is not a column comparison has no authored form', () => {
    expect(filterToContextFilter({ expression: q.uncached.bool(true) })).toBeUndefined();
    expect(
      filterToContextFilter({
        expression: q.uncached.binary(q.uncached.ident('a'), { equal: {} }, q.uncached.ident('b')),
      }),
    ).toBeUndefined();
  });
});
