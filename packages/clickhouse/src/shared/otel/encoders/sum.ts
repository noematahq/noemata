import type { SumEnvelope } from '@noemata/mimesis';
import {
  writeBoolean,
  writeDateTimeNano,
  writeFloat64LE,
  writeInt32LE,
  writeUInt32LE,
} from '../binary.ts';
import { aggregationTemporalityInt } from '../labels.ts';
import type { Column } from '../row_binary.ts';
import { exemplarColumns, metricCommonColumns } from './metric_common.ts';

export const SUM_COLUMNS: readonly Column<SumEnvelope>[] = [
  ...metricCommonColumns<SumEnvelope>(),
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
  { name: 'Value', type: 'Float64', write: (buf, e) => writeFloat64LE(buf, e.point.value) },
  { name: 'Flags', type: 'UInt32', write: (buf, e) => writeUInt32LE(buf, e.point.flags ?? 0) },
  ...exemplarColumns<SumEnvelope>(),
  {
    name: 'AggregationTemporality',
    type: 'Int32',
    write: (buf, e) =>
      writeInt32LE(buf, aggregationTemporalityInt(e.metric.aggregationTemporality)),
  },
  {
    name: 'IsMonotonic',
    type: 'Boolean',
    write: (buf, e) => writeBoolean(buf, e.metric.isMonotonic),
  },
];
