import { describe, expect, it } from 'vitest';
import { Column as ArrowColumn, float64, int32, tableFromColumns, utf8 } from '@uwdata/flechette';
import { arrowBatch } from './arrow_batch.ts';
import { transferableArrowPacket } from './arrow_transport.ts';
import { visitArrowColumnViews } from './arrow_transport_storage.ts';
import type { ArrowTablePacket } from './arrow_transport_types.ts';
import { Table } from './table.ts';
import { allocateTableArray, resizeTableArray } from './table_arrays.ts';
import { TableBufferScope } from './table_buffer_scope.ts';
import { TableBufferScopeError } from './table_buffer_scope_errors.ts';

function rows(start: number): Table {
  return Table.fromArrays(
    { value: [start, start + 1, start + 2], name: ['a', null, 'c'] },
    { types: { value: float64(), name: utf8() } },
  );
}

/** The distinct buffers with bytes that the columns of `table` view. */
function buffers(table: Table): ArrayBufferLike[] {
  const seen = new Set<ArrayBufferLike>();
  visitArrowColumnViews(table.toArrow(), ({ buffer }) => {
    if (buffer.byteLength > 0) {
      seen.add(buffer);
    }
  });
  return [...seen];
}

const detached = (table: Table) =>
  buffers(table).map((buffer) => buffer instanceof ArrayBuffer && buffer.detached);

/** A table with an Int32 column `built` that views `array`. */
function int32Table(array: Int32Array<ArrayBuffer>): Table {
  const column = new ArrowColumn(
    [
      arrowBatch(
        {
          type: int32(),
          length: array.length,
          nullCount: 0,
          validity: new Uint8Array(0),
          values: array,
        },
        null,
      ),
    ],
    int32(),
  );
  return Table.fromArrow(tableFromColumns({ built: column }));
}

describe('TableBufferScope', () => {
  it('frees the buffers of tables constructed while it is open', () => {
    const before = rows(0);
    const scope = new TableBufferScope();
    const built = rows(10);
    // The projection is a second table over one of the first table's columns.
    const projected = built.select(['value']);
    const held = [...buffers(built), ...buffers(projected)];
    scope[Symbol.dispose]();
    const after = rows(20);

    expect({
      held: held.map((buffer) => (buffer as ArrayBuffer).detached),
      before: { detached: detached(before), rows: before.toRecords() },
      after: { detached: detached(after), rows: after.toRecords() },
    }).toEqual({
      held: held.map(() => true),
      before: { detached: buffers(before).map(() => false), rows: rows(0).toRecords() },
      after: { detached: buffers(after).map(() => false), rows: rows(20).toRecords() },
    });
    expect(held.length).toBeGreaterThan(1);
  });

  it('leaves shared buffers and tables with deferred storage', () => {
    const source = rows(0);
    const scope = new TableBufferScope();
    const received = Table.fromArrowPacket(source.toArrowPacket(true), {}, {});
    // The projection has constructed storage whose columns view the shared buffers.
    const projected = received.select(['name']);
    scope[Symbol.dispose]();

    expect({
      shared: buffers(projected).map((buffer) => buffer instanceof SharedArrayBuffer),
      received: received.toRecords(),
      projected: projected.toRecords(),
    }).toEqual({
      shared: buffers(projected).map(() => true),
      received: source.toRecords(),
      projected: [{ name: 'a' }, { name: null }, { name: 'c' }],
    });
  });

  it('allows one open scope in an isolate and closes once', () => {
    const scope = new TableBufferScope();
    expect(() => new TableBufferScope()).toThrow(TableBufferScopeError);
    scope[Symbol.dispose]();
    const next = new TableBufferScope();
    // A second dispose of the first scope leaves the next scope open.
    scope[Symbol.dispose]();
    const held = buffers(rows(0));
    expect(TableBufferScope.open).toBe(next);
    next[Symbol.dispose]();
    expect({
      open: TableBufferScope.open,
      held: held.map((buffer) => (buffer as ArrayBuffer).detached),
    }).toEqual({ open: null, held: held.map(() => true) });
    expect(held.length).toBeGreaterThan(1);
  });
});

describe('table arrays', () => {
  it('detaches the arrays allocated while a scope is open when it closes', () => {
    const scope = new TableBufferScope();
    const first = allocateTableArray(Int32Array, 8).fill(7);
    const second = allocateTableArray(Float64Array, 2);
    const allocated = {
      values: [first[0], second[0]],
      separate: first.buffer !== second.buffer,
      owned: [scope.owns(first.buffer), scope.owns(new ArrayBuffer(8))],
    };
    scope[Symbol.dispose]();
    expect({
      allocated,
      detached: [first.buffer.detached, second.buffer.detached],
      finished: [first.length, first[0]],
    }).toEqual({
      allocated: { values: [7, 0], separate: true, owned: [true, false] },
      detached: [true, true],
      finished: [0, undefined],
    });
  });

  it('resizes an array with transfer and detaches both buffers at the end', () => {
    const scope = new TableBufferScope();
    const array = allocateTableArray(Int32Array, 8);
    array.set([1, 2, 3, 4, 5, 6, 7, 8]);
    const grown = resizeTableArray(Int32Array, array, 10);
    const trimmed = resizeTableArray(Int32Array, grown, 3);
    const result = {
      previous: [array.buffer.detached, grown.buffer.detached],
      trimmed: [...trimmed],
      bytes: trimmed.buffer.byteLength,
    };
    scope[Symbol.dispose]();
    expect({ ...result, detached: trimmed.buffer.detached }).toEqual({
      previous: [true, true],
      trimmed: [1, 2, 3],
      bytes: 12,
      detached: true,
    });
  });

  it('allocates plain arrays outside a scope', () => {
    const array = allocateTableArray(Int32Array, 3);
    const resized = resizeTableArray(Int32Array, array, 4);
    expect({ bytes: resized.buffer.byteLength, values: [...resized] }).toEqual({
      bytes: 16,
      values: [0, 0, 0, 0],
    });
  });

  it('lets a slice view a column built in an allocated array instead of copying it', () => {
    using _scope = new TableBufferScope();
    const array = allocateTableArray(Int32Array, 4);
    array.set([1, 2, 3, 4]);
    const sliced = int32Table(array).slice(1, 3);
    expect(buffers(sliced)).toEqual([array.buffer]);
  });
});

describe('packets of tables that view parts of one buffer', () => {
  /** Decodes `packet` after a structured clone that transfers its transferable buffers. */
  function received(packet: ArrowTablePacket): Table {
    const cloned = structuredClone(packet, { transfer: transferableArrowPacket(packet) });
    return Table.fromArrowPacket(cloned, {}, {});
  }

  /** Two Int32 columns that view the ends of one buffer, with 512 unviewed bytes between them. */
  function apart(): { table: Table; buffer: ArrayBuffer } {
    const buffer = new ArrayBuffer(12 + 512 + 12);
    const first = new Int32Array(buffer, 0, 3);
    first.set([1, 2, 3]);
    const second = new Int32Array(buffer, 12 + 512, 3);
    second.set([4, 5, 6]);
    const table = Table.fromArrow(
      tableFromColumns({
        first: int32Table(first).toArrow().getChild('built'),
        second: int32Table(second).toArrow().getChild('built'),
      }),
    );
    return { table, buffer };
  }

  it.each([
    ['an owned packet', (table: Table) => table.toArrowPacket(false)],
    ['a shared packet', (table: Table) => table.toArrowPacket(true)],
    ['a copied packet', (table: Table) => table.toCopiedArrowPacket(false)],
  ])('encodes %s without the bytes between the views', (_name, encode) => {
    const { table, buffer } = apart();
    const packet = encode(table);
    const referenced = 'arrow' in packet ? [packet.arrow.metadata, ...packet.arrow.buffers] : [];
    const bodyBytes =
      'arrow' in packet ? packet.arrow.buffers.reduce((sum, body) => sum + body.byteLength, 0) : 0;
    expect({
      transfersSource: transferableArrowPacket(packet).includes(buffer),
      referencesSource: referenced.includes(buffer),
      copiesBetween: bodyBytes >= 512,
      rows: received(packet).toRecords(),
    }).toEqual({
      transfersSource: false,
      referencesSource: false,
      copiesBetween: false,
      rows: [
        { first: 1, second: 4 },
        { first: 2, second: 5 },
        { first: 3, second: 6 },
      ],
    });
  });

  it('copies only the viewed bytes into an arena block', () => {
    const { table } = apart();
    const block = new Uint8Array(new SharedArrayBuffer(1 << 10));
    let requested = 0;
    const packet = table.toArenaPacket((bytes) => {
      requested = bytes;
      return {
        reference: { segment: 0, offset: 0, length: bytes, generation: 0 },
        bytes: block.subarray(0, bytes),
      };
    });
    if (packet === null || packet === 'unaligned') {
      throw new Error(`expected an arena packet, got ${packet}`);
    }
    const decoded = Table.fromArenaBytes(packet.arena, block.slice(), {}, {});
    expect({ copiesBetween: requested >= 512, rows: decoded.toRecords() }).toEqual({
      copiesBetween: false,
      rows: [
        { first: 1, second: 4 },
        { first: 2, second: 5 },
        { first: 3, second: 6 },
      ],
    });
  });
});
