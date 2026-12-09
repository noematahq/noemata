import type { GaugeEnvelope } from '@noemata/mimesis';
import { writeDateTimeNano, writeFloat64LE, writeUInt32LE } from '../binary.ts';
import type { Column } from '../row_binary.ts';
import { exemplarColumns, metricCommonColumns } from './metric_common.ts';

export const GAUGE_COLUMNS: readonly Column<GaugeEnvelope>[] = [
  ...metricCommonColumns<GaugeEnvelope>(),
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
  ...exemplarColumns<GaugeEnvelope>(),
];
