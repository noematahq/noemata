import type { SummaryEnvelope } from '@noemata/mimesis';
import {
  writeArray,
  writeDateTimeNano,
  writeFloat64LE,
  writeUInt32LE,
  writeUInt64LE,
} from '../binary.ts';
import type { Column } from '../row_binary.ts';
import { metricCommonColumns } from './metric_common.ts';

export const SUMMARY_COLUMNS: readonly Column<SummaryEnvelope>[] = [
  ...metricCommonColumns<SummaryEnvelope>(),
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
  { name: 'Sum', type: 'Float64', write: (buf, e) => writeFloat64LE(buf, e.point.sum) },
  {
    name: 'ValueAtQuantiles.Quantile',
    type: 'Array(Float64)',
    write: (buf, e) =>
      writeArray(
        buf,
        e.point.quantileValues.map((q) => q.quantile),
        writeFloat64LE,
      ),
  },
  {
    name: 'ValueAtQuantiles.Value',
    type: 'Array(Float64)',
    write: (buf, e) =>
      writeArray(
        buf,
        e.point.quantileValues.map((q) => q.value),
        writeFloat64LE,
      ),
  },
  { name: 'Flags', type: 'UInt32', write: (buf, e) => writeUInt32LE(buf, e.point.flags ?? 0) },
];
