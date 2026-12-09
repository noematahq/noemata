import { describe, expect, it } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { foldValueSeries } from './fold_value_series.ts';

describe('foldValueSeries', () => {
  it('folds wide value columns to long {series, value}, carrying id columns', () => {
    const wide = Table.fromArrays({
      _time_bucket: [1, 2],
      'avg(Duration)': [10, 20],
      'p95(Duration)': [11, 21],
    });

    const long = foldValueSeries(wide, ['avg(Duration)', 'p95(Duration)'], ['avg', 'p95']);

    expect(long.toRecords()).toEqual([
      { _time_bucket: 1, __series: 'avg', __value: 10 },
      { _time_bucket: 1, __series: 'p95', __value: 11 },
      { _time_bucket: 2, __series: 'avg', __value: 20 },
      { _time_bucket: 2, __series: 'p95', __value: 21 },
    ]);
  });

  it('carries the declared format the folded columns agree on', () => {
    const wide = Table.fromArrays({ p50: [10], p95: [11] }).withColumnMeta({
      p50: { format: 'duration' },
      p95: { format: 'duration' },
    });

    expect(foldValueSeries(wide, ['p50', 'p95'], ['p50', 'p95']).columnMeta).toEqual({
      __value: { format: 'duration' },
    });
  });

  it('leaves the folded column unformatted when the series read differently', () => {
    const wide = Table.fromArrays({ Latency: [10], Errors: [2] }).withColumnMeta({
      Latency: { format: 'duration' },
      Errors: { format: 'number' },
    });

    expect(foldValueSeries(wide, ['Latency', 'Errors'], ['latency', 'errors']).columnMeta).toEqual(
      {},
    );
  });
});
