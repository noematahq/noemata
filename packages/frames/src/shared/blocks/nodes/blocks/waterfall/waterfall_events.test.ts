import { int64, timestamp, uint32, TimeUnit } from '@uwdata/flechette';
import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { buildWaterfallEvents } from './waterfall_events.ts';

describe('buildWaterfallEvents', () => {
  const baseTime = new Date('2026-01-01T00:00:00Z').getTime();

  const channels = { x1: 'Start', x2: 'End', y: 'SpanId', label: 'SpanName' };

  test('reads a 64-bit epoch column, which arrives as bigint', () => {
    // `toUnixTimestamp64Milli(Timestamp)` is an Int64, and every 64-bit
    // ClickHouse column is read as `bigint`.
    const table = Table.fromArrays(
      {
        SpanId: ['span-1', 'span-2'],
        SpanName: ['GET /api', 'db.query'],
        Start: [BigInt(baseTime), BigInt(baseTime + 10)],
        End: [BigInt(baseTime + 100), BigInt(baseTime + 80)],
      },
      { types: { Start: int64(), End: int64() } },
    );

    const { events } = buildWaterfallEvents(table, channels);

    expect(events).toEqual([
      {
        id: 'span-1',
        parentId: null,
        start: baseTime,
        end: baseTime + 100,
        duration: 100,
        header: { label: 'GET /api' },
      },
      {
        id: 'span-2',
        parentId: null,
        start: baseTime + 10,
        end: baseTime + 80,
        duration: 70,
        header: { label: 'db.query' },
      },
    ]);
  });

  test('reads a `DateTime` column as epoch seconds and a timestamp as millis', () => {
    const table = Table.fromArrays(
      {
        SpanId: ['span-1'],
        SpanName: ['GET /api'],
        Start: [baseTime / 1000],
        End: [baseTime + 250],
      },
      { types: { Start: uint32(), End: timestamp(TimeUnit.MILLISECOND) } },
    );

    const { events } = buildWaterfallEvents(table, channels);

    expect([events[0].start, events[0].end, events[0].duration]).toEqual([
      baseTime,
      baseTime + 250,
      250,
    ]);
  });

  test('an unreadable bound names its channel, column and row', () => {
    const table = Table.fromArrays({
      SpanId: ['span-1', 'span-2'],
      SpanName: ['GET /api', 'db.query'],
      Start: [baseTime, baseTime],
      End: [baseTime + 10, null],
    });

    expect(() => buildWaterfallEvents(table, channels)).toThrow(
      '@block/waterfall: x2 (End) at row 1 is unreadable: a NULL value has no timestamp reading',
    );
  });
});
