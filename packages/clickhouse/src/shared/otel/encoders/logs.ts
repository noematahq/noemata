import { type LogEnvelope, attributesToStringMap } from '@noemata/mimesis';
import { writeDateTime64Nano, writeString, writeStringMap, writeUInt8 } from '../binary.ts';
import { bodyToString, getServiceName } from '../labels.ts';
import type { Column } from '../row_binary.ts';

export const LOGS_COLUMNS: readonly Column<LogEnvelope>[] = [
  {
    name: 'Timestamp',
    type: 'DateTime64(9)',
    write: (buf, e) => writeDateTime64Nano(buf, e.log.timeUnixNano),
  },
  { name: 'TraceId', type: 'String', write: (buf, e) => writeString(buf, e.log.traceId ?? '') },
  { name: 'SpanId', type: 'String', write: (buf, e) => writeString(buf, e.log.spanId ?? '') },
  { name: 'TraceFlags', type: 'UInt8', write: (buf, e) => writeUInt8(buf, e.log.flags ?? 0) },
  { name: 'SeverityText', type: 'String', write: (buf, e) => writeString(buf, e.log.severityText) },
  {
    name: 'SeverityNumber',
    type: 'UInt8',
    write: (buf, e) => writeUInt8(buf, e.log.severityNumber),
  },
  {
    name: 'ServiceName',
    type: 'String',
    write: (buf, e) => writeString(buf, getServiceName(e.resource)),
  },
  { name: 'Body', type: 'String', write: (buf, e) => writeString(buf, bodyToString(e.log.body)) },
  {
    name: 'ResourceSchemaUrl',
    type: 'String',
    write: (buf, e) => writeString(buf, e.resource.schemaUrl ?? ''),
  },
  {
    name: 'ResourceAttributes',
    type: 'Map(String, String)',
    write: (buf, e) => writeStringMap(buf, attributesToStringMap(e.resource.attributes)),
  },
  {
    name: 'ScopeSchemaUrl',
    type: 'String',
    write: (buf, e) => writeString(buf, e.scope.schemaUrl ?? ''),
  },
  { name: 'ScopeName', type: 'String', write: (buf, e) => writeString(buf, e.scope.name) },
  {
    name: 'ScopeVersion',
    type: 'String',
    write: (buf, e) => writeString(buf, e.scope.version ?? ''),
  },
  {
    name: 'ScopeAttributes',
    type: 'Map(String, String)',
    write: (buf, e) => writeStringMap(buf, attributesToStringMap(e.scope.attributes ?? {})),
  },
  {
    name: 'LogAttributes',
    type: 'Map(String, String)',
    write: (buf, e) => writeStringMap(buf, attributesToStringMap(e.log.attributes)),
  },
  { name: 'EventName', type: 'String', write: (buf, e) => writeString(buf, e.log.eventName ?? '') },
];
