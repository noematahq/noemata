import { expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { encodeArrowIPC } from '@noemata/table/arrow_ipc.ts';
import { q } from '@noemata/sql/query_node.ts';
import type { DBSendOptions } from '@noemata/frames/shared/db/db_driver.ts';
import { driverFor } from '../database.ts';
import { fingerprint, requestKey } from '../replay.ts';
import { digestOutcome, occurrenceDriver, type Packet } from './replay.ts';

test.each(['workflow', 'panel'] as const)(
  'concurrent %s occurrences isolate responses and enforce their work kind',
  async (kind) => {
    const controller = new AbortController();
    const transport = occurrenceDriver(await driverFor(null, new Map()), false, false, [kind]);
    try {
      const statement = { sql: 'SELECT 1' };
      const options: DBSendOptions & { format: 'json' } = {
        format: 'json',
        work: { kind },
        signal: controller.signal,
        settings: {},
        data: undefined,
        text: statement.sql,
      };
      const key = fingerprint(requestKey(statement, options));
      const results = await Promise.all(
        [1, 2].map(async (value) => {
          const packet: Packet = {
            responses: new Map([[key, { json: [{ value }] }]]),
            requests: [key],
            outcome: '',
          };
          const requests: string[] = [];
          return transport.active.run({ packet, requests }, async () => {
            await new Promise<void>((resolve) => setImmediate(resolve));
            await expect(
              transport.driver.send(statement, { ...options, work: { kind: 'admin' } }),
            ).rejects.toThrow('Unexpected query work kind');
            const first = await transport.driver.send<{ value: number }>(statement, options);
            first[0]!.value = 99;
            const second = await transport.driver.send(statement, options);
            await expect(transport.driver.send({ sql: 'SELECT 2' }, options)).rejects.toThrow(
              'Unrecorded request',
            );
            return { second, requests: requests.length };
          });
        }),
      );
      expect(results).toEqual([
        { second: [{ value: 1 }], requests: 3 },
        { second: [{ value: 2 }], requests: 3 },
      ]);
      await expect(transport.driver.send(statement, options)).rejects.toThrow(
        'Query outside an occurrence',
      );
    } finally {
      controller.abort();
      transport.active.disable();
    }
  },
);

test('outcome verification includes binary state and bound expression values', () => {
  const outcome = (value: number) => ({
    state: new Uint8Array([value]),
    predicate: q.uncached.param('n', value, 'int64'),
  });
  expect(digestOutcome(outcome(1))).toBe(digestOutcome(outcome(1)));
  expect(digestOutcome(outcome(1))).not.toBe(
    digestOutcome({ ...outcome(1), state: new Uint8Array([2]) }),
  );
  expect(digestOutcome(outcome(1))).not.toBe(
    digestOutcome({ ...outcome(1), predicate: outcome(2).predicate }),
  );
});

test('empty preparation preserves Arrow schema and records only a zero-row payload', async () => {
  const controller = new AbortController();
  const transport = occurrenceDriver(await driverFor(null, new Map()), false, true);
  try {
    const statement = { sql: 'SELECT value, name' };
    const options: DBSendOptions & { format: 'arrow' } = {
      format: 'arrow',
      work: { kind: 'workflow' },
      signal: controller.signal,
      settings: {},
      data: undefined,
      text: statement.sql,
    };
    const table = Table.fromArrays({ value: [1, 2], name: ['a', 'b'] });
    const encoded = encodeArrowIPC(table.toArrow());
    const unaligned = new Uint8Array(encoded.length + 1).subarray(1);
    unaligned.set(encoded);
    const key = fingerprint(requestKey(statement, options));
    const packet: Packet = {
      responses: new Map([[key, { arrow: unaligned, source: undefined }]]),
      requests: [key],
      outcome: '',
    };
    await transport.active.run({ packet, requests: [] }, async () => {
      const empty = await transport.driver.send(statement, options);
      expect({ schema: empty.toArrow().schema.fields, rows: empty.toRecords() }).toEqual({
        schema: table.toArrow().schema.fields,
        rows: [],
      });
      const saved = packet.responses.get(key)!;
      expect('arrow' in saved && Table.fromArrowIPC(saved.arrow).toRecords()).toEqual([]);
    });
  } finally {
    transport.active.disable();
    controller.abort();
  }
});

test('recording reuses a tick response but still counts and decodes every occurrence request', async () => {
  const controller = new AbortController();
  const transport = occurrenceDriver(await driverFor(null, new Map()), true);
  const statement = { sql: 'SELECT 1' };
  const options: DBSendOptions & { format: 'json' } = {
    format: 'json',
    work: { kind: 'workflow' },
    signal: controller.signal,
    settings: {},
    data: undefined,
    text: statement.sql,
  };
  const key = fingerprint(requestKey(statement, options));
  const packet: Packet = {
    responses: new Map([[key, { json: [{ value: 1 }] }]]),
    requests: [],
    outcome: '',
  };
  try {
    const results = [];
    for (let index = 0; index < 2; index++) {
      const requests: string[] = [];
      const rows = await transport.active.run({ packet, requests }, () =>
        transport.driver.send<{ value: number }>(statement, options),
      );
      results.push({ value: rows[0]!.value, requests });
      rows[0]!.value = 99;
    }
    expect(results).toEqual([
      { value: 1, requests: [key] },
      { value: 1, requests: [key] },
    ]);
  } finally {
    controller.abort();
    transport.active.disable();
  }
});
