import type { ExpHistogramEnvelope } from '@noemata/mimesis';
import {
  writeArray,
  writeDateTimeNano,
  writeFloat64LE,
  writeInt32LE,
  writeUInt32LE,
  writeUInt64LE,
} from '../binary.ts';
import { aggregationTemporalityInt } from '../labels.ts';
import type { Column } from '../row_binary.ts';
import { exemplarColumns, metricCommonColumns } from './metric_common.ts';

export const EXP_HISTOGRAM_COLUMNS: readonly Column<ExpHistogramEnvelope>[] = [
  ...metricCommonColumns<ExpHistogramEnvelope>(),
  {
    name: 'StartTimeUnix',
    type: 'DateTime',
    write: (buf, e) => writeDateTimeNano(buf, e.point.startTimeUnixNano),
  },
  {
    name: 'TimeUnix',
    type: 'DateTime',
    write: (buf, e) => writeDateTimeNano(buf, e.point.timeUnixNano),
  },
  { name: 'Count', type: 'UInt64', write: (buf, e) => writeUInt64LE(buf, e.point.count) },
  { name: 'Sum', type: 'Float64', write: (buf, e) => writeFloat64LE(buf, e.point.sum ?? 0) },
  { name: 'Scale', type: 'Int32', write: (buf, e) => writeInt32LE(buf, e.point.scale) },
  {
    name: 'ZeroCount',
    type: 'UInt64',
    write: (buf, e) => writeUInt64LE(buf, e.point.zeroCount),
  },
  {
    name: 'PositiveOffset',
    type: 'Int32',
    write: (buf, e) => writeInt32LE(buf, e.point.positiveOffset),
  },
  {
    name: 'PositiveBucketCounts',
    type: 'Array(UInt64)',
    write: (buf, e) => writeArray(buf, e.point.positiveBucketCounts, writeUInt64LE),
  },
  {
    name: 'NegativeOffset',
    type: 'Int32',
    write: (buf, e) => writeInt32LE(buf, e.point.negativeOffset),
  },
  {
    name: 'NegativeBucketCounts',
    type: 'Array(UInt64)',
    write: (buf, e) => writeArray(buf, e.point.negativeBucketCounts, writeUInt64LE),
  },
  ...exemplarColumns<ExpHistogramEnvelope>(),
  { name: 'Flags', type: 'UInt32', write: (buf, e) => writeUInt32LE(buf, e.point.flags ?? 0) },
  { name: 'Min', type: 'Float64', write: (buf, e) => writeFloat64LE(buf, e.point.min ?? 0) },
  { name: 'Max', type: 'Float64', write: (buf, e) => writeFloat64LE(buf, e.point.max ?? 0) },
  {
    name: 'AggregationTemporality',
    type: 'Int32',
    write: (buf, e) =>
      writeInt32LE(buf, aggregationTemporalityInt(e.metric.aggregationTemporality)),
  },
];
