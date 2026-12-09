import { expect, it } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { sortInMemoryTable } from './in_memory_sort.ts';

it('uses the planned string ordering and keeps NULLs last in both directions', () => {
  const table = Table.fromArrays({ value: ['𐀀', '\uE000', 'a', null] });
  const run = (strings: 'utf8' | 'utf16', desc: boolean) =>
    sortInMemoryTable(table, { strings, items: [{ column: 0, desc }] }).toRecords();
  expect(run('utf8', false)).toEqual([
    { value: 'a' },
    { value: '\uE000' },
    { value: '𐀀' },
    { value: null },
  ]);
  expect(run('utf16', false)).toEqual([
    { value: 'a' },
    { value: '𐀀' },
    { value: '\uE000' },
    { value: null },
  ]);
  expect(run('utf8', true)).toEqual([
    { value: '𐀀' },
    { value: '\uE000' },
    { value: 'a' },
    { value: null },
  ]);
});
