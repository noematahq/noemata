import {
  Column as ArrowColumn,
  columnFromArray,
  dictionary,
  int64,
  tableFromColumns,
  tableToIPC,
  timestamp,
  TimeUnit,
  utf8,
} from '@uwdata/flechette';
import { describe, expect, it, vi } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { Table } from '@noemata/table/table.ts';
import { DeferredArrow } from '@noemata/table/deferred_arrow.ts';
import type { TimeContext } from '@noemata/table/time_context.ts';
import { executeInMemoryPlan } from './execute_in_memory_plan.ts';
import { inMemorySchemas } from './in_memory_schema.ts';
import {
  appendSQLArenaInput,
  appendSQLInput,
  appendSQLResultBlock,
  decodeSQLTable,
  encodeCopiedSQLResult,
  encodeSQLArenaResult,
  encodeSQLBoundTask,
  encodeSQLTable,
  encodeSQLResult,
  sqlResultBlock,
  sqlTablePacket,
  SQLWireReader,
} from './sql_worker_codec.ts';

/** Decodes a result in a packet, with metadata that derives from `inputs` in task order. */
function decodeResult(output: readonly unknown[], inputs: readonly Table[] = []): Table {
  const reader = new SQLWireReader(output);
  if (reader.arenaPacket() !== null) {
    throw new Error('expected a result in a packet');
  }
  return reader.resultPacketTable((index) => inputs[index]!);
}

function ipcOf(columns: Parameters<typeof tableFromColumns>[0]): Uint8Array<ArrayBuffer> {
  return tableToIPC(tableFromColumns(columns), { format: 'stream' })! as Uint8Array<ArrayBuffer>;
}

it('shares database buffers without detaching the source and reuses published descriptors', () => {
  const bytes = ipcOf({ service: columnFromArray(['cart', 'checkout'], utf8()) });
  const table = Table.fromArrowIPC(bytes);
  const sent = encodeSQLTable(table);
  const packet = sqlTablePacket(sent)!;
  const received = decodeSQLTable(structuredClone(sent));
  expect({
    shared: 'arrow' in packet && packet.arrow.buffers[0] instanceof SharedArrayBuffer,
    reused: sqlTablePacket(encodeSQLTable(table)) === packet,
    originalBytes: [...table.encodedArrow()!],
    records: received.toRecords(),
  }).toEqual({ shared: true, reused: true, originalBytes: [...bytes], records: table.toRecords() });
});

it('plans and forwards a received table without constructing column readers', () => {
  const original = Table.fromArrays({ service: ['cart'] });
  const sent = structuredClone(encodeSQLTable(original));
  const received = decodeSQLTable(sent);
  const read = vi.spyOn(DeferredArrow.prototype, 'arrow', 'get');
  try {
    const { plan: planned } = planInMemoryQuery(
      testDialect.parseOrThrow(q.uncached, "SELECT service FROM t WHERE service = 'cart'"),
      inMemorySchemas(new Map([['t', received]])),
      {},
      testDialect,
    );
    expect(isInMemoryPlan(planned)).toBe(true);
    expect(sqlTablePacket(encodeSQLTable(received))).toBe(sqlTablePacket(sent));
    expect(received.getSchema()).toEqual(original.getSchema());
    expect(read).not.toHaveBeenCalled();
  } finally {
    read.mockRestore();
  }
});

it('shares packed result buffers for reuse without detaching source columns', () => {
  const input = Table.fromArrays({ service: ['cart'] });
  const workerInput = decodeSQLTable(structuredClone(encodeSQLTable(input)));
  const service = workerInput.toArrow().children[0]!;
  const count = columnFromArray([7n], int64(), { useBigInt: true });
  const output = Table.fromArrow(tableFromColumns({ left: service, right: service, count }));
  const encoded = encodeSQLResult(output);
  const message = structuredClone(encoded.value, { transfer: encoded.transferList });
  const received = decodeResult(message);
  const packet = sqlTablePacket(message)!;
  expect({
    rows: received.toRecords(),
    input: workerInput.toRecords(),
    original: input.toRecords(),
    sourceCount: Array.from(count.toArray()),
    transferredBuffers: encoded.transferList,
    forwardsResult: sqlTablePacket(encodeSQLTable(received)) === packet,
    sharedBodies:
      'arrow' in packet &&
      packet.arrow.buffers.every((buffer) => buffer instanceof SharedArrayBuffer),
    shared: received.toArrow().children[0]!.data[0]!.values!.buffer instanceof SharedArrayBuffer,
  }).toEqual({
    rows: [{ left: 'cart', right: 'cart', count: 7n }],
    input: [{ service: 'cart' }],
    original: [{ service: 'cart' }],
    sourceCount: [7n],
    transferredBuffers: [],
    forwardsResult: true,
    sharedBodies: true,
    shared: true,
  });
});

it.each(['unavailable', 'not isolated'])(
  'transfers reusable owned results when shared memory is %s',
  (reason) => {
    vi.stubGlobal(
      reason === 'unavailable' ? 'SharedArrayBuffer' : 'crossOriginIsolated',
      reason === 'unavailable' ? undefined : false,
    );
    try {
      const first = columnFromArray([7n], int64(), { useBigInt: true });
      const second = columnFromArray([8n], int64(), { useBigInt: true });
      const sources = [
        Table.fromArrays({ value: [7n, 8n] }, { types: { value: int64() } }),
        Table.fromArrow(
          tableFromColumns({
            value: columnFromArray([7n, 8n], int64(), { useBigInt: true }),
            split: new ArrowColumn([...first.data, ...second.data], int64()),
          }),
        ),
      ];
      for (const source of sources) {
        const records = source.toRecords();
        const transfers = Array.from({ length: 2 }, () => {
          const encoded = encodeSQLResult(source);
          const received = decodeResult(
            structuredClone(encoded.value, { transfer: encoded.transferList }),
          );
          return {
            result: received.toRecords(),
            source: source.toRecords(),
            detached:
              encoded.transferList.length > 0 &&
              encoded.transferList.every((buffer) => buffer.byteLength === 0),
          };
        });
        expect(transfers).toEqual(
          Array.from({ length: 2 }, () => ({
            result: records,
            source: records,
            detached: true,
          })),
        );
      }
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it('normalizes a nanosecond timestamp the same way on both sides of the worker boundary', () => {
  const bytes = ipcOf({
    at: columnFromArray([new Date(1_700_000_000_123)], timestamp(TimeUnit.NANOSECOND)),
  });
  const table = Table.fromArrowIPC(bytes);
  const received = decodeSQLTable(encodeSQLTable(table));
  expect({
    here: [table.toArrow().schema.fields[0]!.type, table.toRecords()],
    worker: [received.toArrow().schema.fields[0]!.type, received.toRecords()],
  }).toEqual({
    here: [expect.objectContaining({ unit: TimeUnit.MILLISECOND }), [{ at: 1_700_000_000_123 }]],
    worker: [expect.objectContaining({ unit: TimeUnit.MILLISECOND }), [{ at: 1_700_000_000_123 }]],
  });
});

it('sends a multi-batch table built in JavaScript without rebuilding its columns', () => {
  const table = Table.fromArrays(
    { service: ['cart', 'checkout', 'cart'], duration: [1n, 2n, 3n] },
    { types: { service: dictionary(utf8()), duration: int64() }, maxBatchRows: 2 },
  );
  const received = decodeSQLTable(encodeSQLTable(table));
  expect({
    batches: received.toArrow().children.map((column) => column.data.length),
    records: received.toRecords(),
  }).toEqual({ batches: [2, 2], records: table.toRecords() });
});

it('sends a table whose batches hold different dictionaries with its values', () => {
  // ClickHouse sends a new dictionary with a block whose values differ.
  const first = columnFromArray(['cart', 'checkout'], dictionary(utf8()));
  const second = columnFromArray(['payment', 'cart'], dictionary(utf8()));
  const service = new ArrowColumn([...first.data, ...second.data], first.type);
  const table = Table.fromArrow(tableFromColumns([['service', service]]));
  expect(decodeSQLTable(encodeSQLTable(table)).toRecords()).toEqual([
    { service: 'cart' },
    { service: 'checkout' },
    { service: 'payment' },
    { service: 'cart' },
  ]);
});

it('sends two aliases of one dictionary column after a sort rebuilds them', () => {
  const bytes = ipcOf({
    service: columnFromArray(['cart', 'checkout', 'cart'], dictionary(utf8())),
  });
  const tables = new Map([['t', Table.fromArrowIPC(bytes)]]);
  const { plan, parameters } = planInMemoryQuery(
    testDialect.parseOrThrow(
      q.uncached,
      'SELECT * FROM (SELECT service AS a, service AS b FROM t) ORDER BY a',
    ),
    inMemorySchemas(tables),
    {},
    testDialect,
  );
  if (!isInMemoryPlan(plan)) {
    throw new Error(plan.remote.reason);
  }
  const result = executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null });
  expect(decodeSQLTable(encodeSQLTable(result)).toRecords()).toEqual(result.toRecords());
});

it('restores the metadata values that a structured clone preserves', () => {
  const shared = { unit: 'ms' };
  const table = Table.fromArrays({ value: [1] })
    .withMeta({
      absent: undefined,
      count: 1n,
      at: new Date(0),
      labels: new Map<unknown, unknown>([['a', [1, null, { nested: true }]]]),
      ['__proto__']: { own: true },
      // Values below the fourth level are cloned as they are.
      a: { b: { c: { d: { first: shared, second: shared } } } },
    })
    .withColumnMeta({ value: { label: 'Value', format: undefined, codec: 'json' } });
  const received = decodeSQLTable(structuredClone(encodeSQLTable(table)));
  const deep = (received.meta as { a: { b: { c: { d: Record<string, unknown> } } } }).a.b.c.d;
  expect({
    meta: received.meta,
    keys: Object.keys(received.meta),
    prototype: Object.getPrototypeOf(received.meta) === Object.prototype,
    columnMeta: received.columnMeta,
    columnKeys: Object.keys(received.columnMeta.value!),
    sharedBelowFourLevels: deep.first === deep.second,
  }).toStrictEqual({
    meta: table.meta,
    keys: Object.keys(table.meta),
    prototype: true,
    columnMeta: table.columnMeta,
    columnKeys: ['label', 'format', 'codec'],
    sharedBelowFourLevels: true,
  });
});

it('reads a task with parameters, a packet table and an arena table in order', () => {
  const table = Table.fromArrays({ value: [1, 2] }).withMeta({ incomplete: true });
  const block = new Uint8Array(new SharedArrayBuffer(1 << 10));
  const packet = table.toArenaPacket((bytes) => ({
    reference: { segment: 2, offset: 64, length: bytes, generation: 5 },
    bytes: block.subarray(0, bytes),
  }));
  if (packet === null || packet === 'unaligned') {
    throw new Error(`expected an arena packet, got ${packet}`);
  }
  const plan = { plan_id: 'plan', buffer: new SharedArrayBuffer(8) };
  const message = encodeSQLBoundTask(plan, [1, 'two', 3n, null, true]);
  const result = { segment: 1, offset: 4096, length: 2048, generation: 7 };
  appendSQLResultBlock(message, result);
  message.push('packed');
  appendSQLInput(message, table);
  message.push('published');
  appendSQLArenaInput(message, table, packet);

  const reader = new SQLWireReader(structuredClone(message));
  const handle = reader.boundPlan();
  const parameters = reader.parameters();
  const resultBlock = reader.resultBlock();
  const first = reader.name();
  const firstPacket = reader.inputArena();
  const packed = reader.inputPacketTable(0);
  const second = reader.name();
  const secondPacket = reader.inputArena()!;
  const published = reader.inputArenaTable(secondPacket, block.slice(), 1);
  expect({
    plan: [handle.plan_id, handle.buffer.byteLength],
    parameters,
    resultBlock,
    names: [first, second],
    firstPacket,
    packet: secondPacket,
    rows: [packed.toRecords(), published.toRecords()],
    metaKeys: [Object.keys(packed.meta), Object.keys(published.meta)],
    done: reader.done,
  }).toEqual({
    plan: ['plan', 8],
    parameters: [1, 'two', 3n, null, true],
    resultBlock: result,
    names: ['packed', 'published'],
    firstPacket: null,
    packet,
    rows: [table.toRecords(), table.toRecords()],
    metaKeys: [['incomplete'], ['incomplete']],
    done: true,
  });
});

it('publishes a table decoded from Arrow IPC as its IPC bytes and decodes it from the block', () => {
  const bytes = ipcOf({
    service: columnFromArray(['cart', 'checkout', 'cart'], dictionary(utf8())),
    at: columnFromArray(
      [new Date(1_700_000_000_123), null, new Date(0)],
      timestamp(TimeUnit.NANOSECOND),
    ),
    count: columnFromArray([7n, null, 9n], int64(), { useBigInt: true }),
  });
  const table = Table.fromArrowIPC(bytes).withColumnMeta({ service: { label: 'Service' } });
  const block = new Uint8Array(new SharedArrayBuffer(1 << 12));
  const packet = table.toArenaInput((length) => ({
    reference: { segment: 1, offset: 256, length, generation: 2 },
    bytes: block.subarray(256, 256 + length),
  }));
  if (packet === null || packet === 'unaligned') {
    throw new Error(`expected an arena input, got ${packet}`);
  }
  const message: unknown[] = [];
  appendSQLArenaInput(message, table, packet);
  const reader = new SQLWireReader(structuredClone(message));
  const received = reader.inputArena()!;
  const view = block.subarray(256, 256 + bytes.byteLength);
  const decoded = reader.inputArenaTable(received, view, 0);
  expect({
    packet: received,
    copied: [...view].every((byte, index) => byte === bytes[index]),
    rows: decoded.toRecords(),
    schema: decoded.getSchema(),
    shared: decoded.toArrow().children[2]!.data[0]!.values!.buffer instanceof SharedArrayBuffer,
    done: reader.done,
  }).toEqual({
    packet: {
      ipc: { block: { segment: 1, offset: 256, length: bytes.byteLength, generation: 2 } },
    },
    copied: true,
    rows: table.toRecords(),
    schema: table.getSchema(),
    shared: true,
    done: true,
  });
});

describe('metadata of task inputs and results', () => {
  const time: TimeContext = {
    window: { start: 0, end: 60_000 },
    effective: { start: 0, end: 60_000 },
    shiftMs: 0,
    timezone: 'UTC',
    timestampColumn: 'at',
  };
  const input = Table.fromArrays({ at: [1], value: ['{"a":1}'], rank: [1] })
    .withSource({ database: { query: { executed: 'original query' } } })
    .withMeta({ incomplete: true })
    .withTimeContext(time)
    .withOrdering([{ column: 'rank', direction: 'asc' }])
    .withColumnMeta({ value: { codec: 'json', label: 'Value' }, rank: { label: 'Rank' } });

  /** The input as the worker reads it, and the message slots that carried it. */
  function received(): { table: Table; slots: unknown[] } {
    const message: unknown[] = [];
    appendSQLInput(message, input);
    const reader = new SQLWireReader(structuredClone(message));
    reader.inputArena();
    return { table: reader.inputPacketTable(0), slots: message };
  }

  /** `result` sent from the worker and decoded against `input`. */
  function returned(result: Table): Table {
    const encoded = encodeSQLResult(result);
    return decodeResult(structuredClone(encoded.value, { transfer: encoded.transferList }), [
      input,
    ]);
  }

  it('sends every key with the values of the time context, the ordering, and the codecs', () => {
    const { table, slots } = received();
    // The string-keyed entries; each worker metadata object also records its input.
    expect({
      meta: Object.entries(table.meta),
      columnMeta: Object.entries(table.columnMeta).map(([name, meta]) => [
        name,
        Object.entries(meta),
      ]),
      rows: table.toRecords(),
      values: slots.filter((slot) => ['Value', 'Rank', 'original query'].includes(slot as string)),
    }).toEqual({
      meta: [
        ['source', undefined],
        ['incomplete', undefined],
        ['time', time],
        ['ordering', input.ordering],
      ],
      columnMeta: [
        [
          'value',
          [
            ['codec', 'json'],
            ['label', undefined],
          ],
        ],
        ['rank', [['label', undefined]]],
      ],
      rows: [{ at: 1, value: { a: 1 }, rank: 1 }],
      values: [],
    });
  });

  it('decodes unchanged metadata as the input metadata objects', () => {
    const result = returned(received().table);
    expect({
      meta: result.meta === input.meta,
      value: result.columnMeta.value === input.columnMeta.value,
      rank: result.columnMeta.rank === input.columnMeta.rank,
    }).toEqual({ meta: true, value: true, rank: true });
  });

  it('applies the parts of derived metadata that the worker changed', () => {
    const worker = received().table;
    const { codec: _codec, ...stripped } = worker.columnMeta.value!;
    const selected = worker.select(['value', 'rank']);
    const result = returned(selected.replaceMetadata(selected.meta, { value: stripped }));
    const { timestampColumn: _timestampColumn, ...carried } = time;
    expect({
      meta: result.meta,
      ordering: result.meta.ordering === input.meta.ordering,
      columnMeta: result.columnMeta,
    }).toEqual({
      meta: { ...input.meta, time: carried },
      ordering: true,
      columnMeta: { value: { label: 'Value' } },
    });
  });

  it('sends metadata that the worker built in full', () => {
    const built = Table.fromArrays({ n: [1] })
      .withMeta({ incomplete: false })
      .withColumnMeta({ n: { label: 'Count' } });
    const result = returned(built);
    expect({ meta: result.meta, columnMeta: result.columnMeta }).toEqual({
      meta: { incomplete: false },
      columnMeta: { n: { label: 'Count' } },
    });
  });
});

it('reads the block of an arena result without decoding the table', () => {
  const table = Table.fromArrays({ value: [1] });
  const block = new Uint8Array(new SharedArrayBuffer(1 << 10));
  const packet = table.toArenaPacket((bytes) => ({
    reference: { segment: 0, offset: 128, length: bytes, generation: 3 },
    bytes: block.subarray(0, bytes),
  }));
  if (packet === null || packet === 'unaligned') {
    throw new Error(`expected an arena packet, got ${packet}`);
  }
  const packed = encodeSQLResult(table);
  expect({
    arena: sqlResultBlock(encodeSQLArenaResult(table, packet)),
    packet: sqlResultBlock(packed.value),
    unaligned: encodeCopiedSQLResult(table, 'unaligned', null).value.at(-1),
    // An overflow names the bytes that the result needs after the reason.
    overflow: encodeCopiedSQLResult(table, 'overflow', 5_000).value.slice(-2),
    // A task without a result block names none.
    noBlock: (() => {
      const message: unknown[] = [];
      appendSQLResultBlock(message, null);
      return { message, read: new SQLWireReader(message).resultBlock() };
    })(),
  }).toEqual({
    arena: packet.arena.block,
    packet: null,
    unaligned: 'unaligned',
    overflow: ['overflow', 5_000],
    noBlock: { message: [null], read: null },
  });
});
