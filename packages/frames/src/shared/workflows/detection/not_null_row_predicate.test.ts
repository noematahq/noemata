import { describe, expect, it } from 'vitest';
import { utf8 } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { Table } from '@noemata/table/table.ts';
import { NotNullRowPredicate } from './not_null_row_predicate.ts';

const predicate = new NotNullRowPredicate(q.cached, 'kind');

describe('NotNullRowPredicate.mayHoldIn', () => {
  it.each([
    { name: 'every value is null', kind: [null, null], holds: false },
    { name: 'the table has no rows', kind: [], holds: false },
    { name: 'one value is not null', kind: [null, 'fired'], holds: true },
  ])('is $holds when $name', ({ kind, holds }) => {
    const table = Table.fromArrays({ kind, value: kind.map(() => 1) }, { types: { kind: utf8() } });
    expect(predicate.mayHoldIn(table)).toBe(holds);
  });
});
