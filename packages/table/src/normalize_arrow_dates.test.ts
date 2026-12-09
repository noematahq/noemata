import type { DataType, Batch } from '@uwdata/flechette';
import {
  batchType,
  Column,
  columnFromArray,
  dateDay,
  dateMillisecond,
  int32,
  tableFromColumns,
  timestamp,
  TimeUnit,
  Type,
} from '@uwdata/flechette';
import { describe, expect, it } from 'vitest';
import { alignArrowBatches } from '@noemata/table/align_batch_layout.ts';
import { normalizeArrowDates } from '@noemata/table/normalize_arrow_dates.ts';

/** A column over raw stored values, one batch per array, as decoded IPC holds them. */
function rawColumn(
  type: DataType,
  batches: readonly (BigInt64Array | Int32Array)[],
  validity?: { bitmap: Uint8Array; nullCount: number },
): Column<unknown> {
  const RawBatch: new (options: ConstructorParameters<typeof Batch>[0]) => Batch<unknown> =
    batchType(type);
  return new Column(
    batches.map(
      (values) =>
        new RawBatch({
          length: values.length,
          nullCount: validity?.nullCount ?? 0,
          type,
          validity: validity?.bitmap ?? new Uint8Array(0),
          values,
        }),
    ),
    type,
  );
}

/** The stored millisecond values of a normalized single-column table. */
function storedMilliseconds(values: BigInt64Array | Int32Array, type: DataType): bigint[] {
  const normalized = normalizeArrowDates(tableFromColumns([['t', rawColumn(type, [values])]]));
  expect(normalized.schema.fields[0]!.type).toMatchObject({
    typeId: Type.Timestamp,
    unit: TimeUnit.MILLISECOND,
  });
  return normalized.getChild('t').data.flatMap((batch) => [...(batch.values as BigInt64Array)]);
}

/** Deterministic 64-bit integers, plus values just around millisecond boundaries. */
function sampleInt64s(): bigint[] {
  const values: bigint[] = [];
  let state = 42n;
  for (let index = 0; index < 2_000; index += 1) {
    state = (state * 6_364_136_223_846_793_005n + 1_442_695_040_888_963_407n) & ((1n << 64n) - 1n);
    values.push(BigInt.asIntN(64, state));
    const millisecond = BigInt.asIntN(42, state) * 1_000_000n;
    values.push(millisecond, millisecond - 1n, millisecond + 999_999n);
  }
  return values;
}

const INT64_EXTREMES = [
  0n,
  -1n,
  1n,
  -1_000_001n,
  9_223_372_036_854_775_807n,
  -9_223_372_036_854_775_808n,
];

/** BigInt division truncates toward zero, as the normalization must. */
const truncated = (values: readonly bigint[], divisor: bigint) => values.map((v) => v / divisor);

describe('normalizeArrowDates', () => {
  it('rebuilds a nanosecond timestamp column to millisecond without BigInt errors', () => {
    // `DateTime64(9)` (nanoseconds). Flechette's nanosecond builder
    // stores `ms * 1e6` and decodes back to a *fractional* millisecond
    // number, which the MILLISECOND builder would reject when storing
    // as BigInt unless we truncate first.
    // eslint-disable-next-line no-loss-of-precision
    const fractionalMs = [1_780_237_564_427.8794, 1_700_000_000_123.4567];
    const table = tableFromColumns([
      ['Timestamp', columnFromArray(fractionalMs, timestamp(TimeUnit.NANOSECOND))],
    ]);

    const normalized = normalizeArrowDates(table);

    const field = normalized.schema.fields.find((f) => f.name === 'Timestamp')!;
    expect(field.type.typeId).toBe(Type.Timestamp);
    expect((field.type as { unit: number }).unit).toBe(TimeUnit.MILLISECOND);

    const col = normalized.getChild('Timestamp');
    expect([col.at(0), col.at(1)].map((v) => v!.valueOf())).toEqual([
      1_780_237_564_427, 1_700_000_000_123,
    ]);
  });

  it('passes through a millisecond timestamp column unchanged', () => {
    const table = tableFromColumns([
      ['Timestamp', columnFromArray([1_780_237_564_427n], timestamp(TimeUnit.MILLISECOND))],
    ]);
    expect(normalizeArrowDates(table)).toBe(table);
  });

  it('keeps the source timezone when it rebuilds the column', () => {
    // `DateTime64(6, 'Europe/Amsterdam')`. The zone says how to read the
    // instant, so the rebuild has to carry it or the column comes back
    // claiming to be zoneless.
    const table = tableFromColumns([
      [
        'Timestamp',
        columnFromArray([1_780_237_564_427], timestamp(TimeUnit.MICROSECOND, 'Europe/Amsterdam')),
      ],
    ]);

    const field = normalizeArrowDates(table).schema.fields[0];

    expect((field.type as { unit: number }).unit).toBe(TimeUnit.MILLISECOND);
    expect((field.type as { timezone: string | null }).timezone).toBe('Europe/Amsterdam');
  });

  it('leaves a zone-naive column without one', () => {
    const table = tableFromColumns([
      ['Timestamp', columnFromArray([1_780_237_564_427], timestamp(TimeUnit.MICROSECOND))],
    ]);

    const field = normalizeArrowDates(table).schema.fields[0];

    expect((field.type as { timezone: string | null }).timezone).toBeNull();
  });

  it('truncates each unit exactly, including the rounding case and the 64-bit extremes', () => {
    // 1790187293676.999999903 ms: adding the fraction in floating point
    // rounds it up to ...677.
    const values = [1_790_187_293_676_999_903n, ...INT64_EXTREMES, ...sampleInt64s()];
    const stored = BigInt64Array.from(values);
    expect(storedMilliseconds(stored, timestamp(TimeUnit.NANOSECOND)).slice(0, 1)).toEqual([
      1_790_187_293_676n,
    ]);
    expect({
      nanosecond: storedMilliseconds(stored, timestamp(TimeUnit.NANOSECOND)),
      microsecond: storedMilliseconds(stored, timestamp(TimeUnit.MICROSECOND)),
    }).toEqual({
      nanosecond: truncated(values, 1_000_000n),
      microsecond: truncated(values, 1_000n),
    });
  });

  it('scales seconds and dates to milliseconds, beyond the safe-integer range too', () => {
    const seconds = [0n, -1n, 1_790_000_000n, 9_007_199_254_740_993n, -9_007_199_254_740_993n];
    const days = [0, -1, 19_000, 2_147_483_647, -2_147_483_648];
    const milliseconds = [0n, -86_400_000n, 1_790_000_000_123n];
    expect({
      second: storedMilliseconds(BigInt64Array.from(seconds), timestamp(TimeUnit.SECOND)),
      dateDay: storedMilliseconds(Int32Array.from(days), dateDay()),
      dateMillisecond: storedMilliseconds(BigInt64Array.from(milliseconds), dateMillisecond()),
    }).toEqual({
      second: seconds.map((v) => v * 1_000n),
      dateDay: days.map((v) => BigInt(v) * 86_400_000n),
      dateMillisecond: milliseconds,
    });
  });

  it('keeps the record batches of a multi-batch table, so no realignment follows', () => {
    // ClickHouse sends larger results as several record batches.
    const table = tableFromColumns([
      [
        'Timestamp',
        rawColumn(timestamp(TimeUnit.NANOSECOND), [
          BigInt64Array.from([1_000_000n, 2_000_000n, 3_000_000n]),
          BigInt64Array.from([4_000_000n, 5_000_000n]),
        ]),
      ],
      ['n', rawColumn(int32(), [Int32Array.from([1, 2, 3]), Int32Array.from([4, 5])])],
    ]);

    const normalized = normalizeArrowDates(table);

    expect(
      Object.fromEntries(
        normalized.schema.fields.map(({ name }) => [
          name,
          normalized.getChild(name).data.map((batch) => batch.length),
        ]),
      ),
    ).toEqual({ Timestamp: [3, 2], n: [3, 2] });
    expect(alignArrowBatches(normalized)).toBe(normalized);
    expect(Array.from(normalized.getChild('Timestamp').toArray())).toEqual([1, 2, 3, 4, 5]);
  });

  it('keeps nulls in place', () => {
    const table = tableFromColumns([
      [
        'Timestamp',
        rawColumn(
          timestamp(TimeUnit.NANOSECOND),
          [BigInt64Array.from([1_000_000n, 0n, 3_000_000n])],
          // Rows 0 and 2 are valid.
          { bitmap: Uint8Array.from([0b101]), nullCount: 1 },
        ),
      ],
    ]);

    expect(normalizeArrowDates(table).getChild('Timestamp').toArray()).toEqual([1, null, 3]);
  });
});
