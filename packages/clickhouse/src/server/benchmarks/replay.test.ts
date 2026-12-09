import { expect, test } from 'vitest';
import { int32 } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { Table } from '@noemata/table/table.ts';
import type { DBSendOptions } from '@noemata/frames/shared/db/db_driver.ts';
import {
  requestKey,
  ResponseReplay,
  pageValues,
  outcomeFingerprint,
  fingerprint,
} from './replay.ts';
import { driverFor } from './database.ts';

test('replay keys include bound values, execution settings, and intermediate table rows', () => {
  const controller = new AbortController();
  try {
    const options: DBSendOptions = {
      format: 'arrow',
      work: { kind: 'panel' },
      signal: controller.signal,
      settings: {},
      data: new Map([['input', Table.fromArrays({ value: [1] })]]),
      text: 'SELECT value FROM input',
    };
    const statement = { sql: 'SELECT {value:Int32}', parameters: { value: 1 } };
    const keys = [
      requestKey(statement, options),
      requestKey({ ...statement, parameters: { value: 2 } }, options),
      requestKey(statement, { ...options, settings: { max_threads: 1 } }),
      requestKey(statement, {
        ...options,
        data: new Map([['input', Table.fromArrays({ value: [2] })]]),
      }),
    ];
    keys.push(
      requestKey(statement, {
        ...options,
        data: new Map([['input', Table.fromArrays({ value: [1] }, { types: { value: int32() } })]]),
      }),
    );
    expect(new Set(keys).size).toBe(5);
  } finally {
    controller.abort();
  }
});

test('replay rejects unknown requests and returns independent response values', async () => {
  const controller = new AbortController();
  try {
    const options: DBSendOptions & { format: 'json' } = {
      format: 'json',
      work: { kind: 'panel' },
      signal: controller.signal,
      settings: {},
      data: undefined,
      text: 'SELECT 1',
    };
    const statement = { sql: 'SELECT 1' };
    const replay = new ResponseReplay(
      new Map([[requestKey(statement, options), { json: [{ value: 1 }] }]]),
      false,
    );
    const driver = replay.wrap(await driverFor(null, new Map()));
    const first = await driver.send<{ value: number }>(statement, options);
    first[0]!.value = 2;
    expect(await driver.send(statement, options)).toEqual([{ value: 1 }]);
    await expect(driver.send({ sql: 'SELECT 2' }, options)).rejects.toThrow('Unrecorded request');
  } finally {
    controller.abort();
  }
});

test('page verification retains rendered values and repeated children but excludes debug state', () => {
  const child = { type: '@element/text', props: { text: 'host-0' }, debug: { renderCount: 2 } };
  expect(pageValues([child, child, Table.fromArrays({ value: [3] })])).toEqual([
    { type: '@element/text', props: { text: 'host-0' } },
    { type: '@element/text', props: { text: 'host-0' } },
    { columns: ['value'], rows: [{ value: 3 }] },
  ]);
});

test('page filter verification compares SQL and bindings rather than node representation', () => {
  const predicate = q.uncached.binary(
    q.uncached.ident('ServiceName'),
    { equal: {} },
    q.uncached.param('service', 'service-0', 'string'),
  );
  expect(pageValues({ predicate })).toEqual({
    predicate: { sql: 'ServiceName = {qp0:String}', parameters: { qp0: 'service-0' } },
  });
});

test('workflow verification normalizes stored expressions while preserving emitted values and state', () => {
  const stored = { expression: q.uncached.ident('level') };
  const output = { records: [{ value: 3 }], state: { nested: stored }, outputs: [stored] };
  expect(outcomeFingerprint(output)).toBe(
    fingerprint({
      records: [{ value: 3 }],
      state: { nested: { expression: { sql: 'level' } } },
      outputs: [{ expression: { sql: 'level' } }],
    }),
  );
  expect(outcomeFingerprint({ ...output, records: [{ value: 2 }] })).not.toBe(
    outcomeFingerprint(output),
  );
});
