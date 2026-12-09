import { describe, expect, test } from 'vitest';
import { Type, float64, utf8 } from '@uwdata/flechette';
import { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import { celSchemaFromTable } from './schema_from_table.ts';
import { isDyn } from './types.ts';

describe('celSchemaFromTable', () => {
  test('a plain column is typed by its Arrow type', () => {
    const table = Table.fromArrays({ x: [1, 2] }, { types: { x: float64() } });
    const type = celSchemaFromTable(table).columns.x;
    expect(isDyn(type)).toBe(false);
    expect((type as { typeId: number }).typeId).toBe(Type.Float);
  });

  test('a json-codec column is typed DYN (its logical type), not its physical Utf8', () => {
    const jc = Column.fromArray(['{"a":1}', '{"a":2}'], utf8()).withMeta({ codec: 'json' });
    const table = Table.fromColumns([['jc', jc]]);
    expect(isDyn(celSchemaFromTable(table).columns.jc)).toBe(true);
  });

  test('an object-valued context var infers to DYN', () => {
    const table = Table.fromArrays({ x: [1] }, { types: { x: float64() } });
    const schema = celSchemaFromTable(table, { obj: { value: { a: 1 } } });
    expect(isDyn(schema.contextVars!.obj)).toBe(true);
  });

  test('a context var with an explicit type keeps it', () => {
    const table = Table.fromArrays({ x: [1] }, { types: { x: float64() } });
    const schema = celSchemaFromTable(table, { p: { value: 'hi', type: utf8() } });
    expect(isDyn(schema.contextVars!.p)).toBe(false);
    expect((schema.contextVars!.p as { typeId: number }).typeId).toBe(Type.Utf8);
  });
});
