import { expect, it, vi } from 'vitest';
import { tableFromIPC, tableToIPC } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { DeferredArrow } from '@noemata/table/deferred_arrow.ts';

it('keeps metadata operations and row counts lazy, and decodes only once for data access', () => {
  const original = Table.fromArrays({ value: [1, 2] });
  const ipc = tableToIPC(original.toArrow(), { format: 'stream' })! as Uint8Array<ArrayBuffer>;
  const load = vi.fn(() => tableFromIPC(ipc, { useBigInt: true }));
  const table = Table.fromDeferredArrow(
    new DeferredArrow({ schema: original.toArrow().schema, numRows: 2, ipc, load }),
    {},
    {},
  );
  const annotated = table
    .withMeta({ label: 'result' })
    .withColumnMeta({ value: { label: 'Value' } });
  expect({
    names: annotated.names,
    rows: annotated.numRows,
    columns: annotated.numCols,
    schema: annotated.getSchema(),
    decoded: load.mock.calls.length,
  }).toEqual({
    names: ['value'],
    rows: 2,
    columns: 1,
    schema: original.getSchema(),
    decoded: 0,
  });
  expect(annotated.encodedArrow()).toBe(ipc);
  expect(annotated.toRecords()).toEqual([{ value: 1 }, { value: 2 }]);
  expect(table.toRecords()).toEqual(annotated.toRecords());
  expect(load).toHaveBeenCalledTimes(1);
});
