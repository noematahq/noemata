import { type TraceEnvelope, attributesToStringMap } from '@noemata/mimesis';
import {
  type BinaryBuffer,
  writeArray,
  writeDateTime64Nano,
  writeString,
  writeStringMap,
  writeUInt64LE,
} from '../binary.ts';
import { getServiceName, spanKindString, statusCodeString } from '../labels.ts';
import type { Column } from '../row_binary.ts';

function writeStringMapInArray(buf: BinaryBuffer, value: Record<string, string>): void {
  writeStringMap(buf, value);
}

export const TRACES_COLUMNS: readonly Column<TraceEnvelope>[] = [
  {
    name: 'Timestamp',
    type: 'DateTime64(9)',
    write: (buf, e) => writeDateTime64Nano(buf, e.span.startTimeUnixNano),
  },
  { name: 'TraceId', type: 'String', write: (buf, e) => writeString(buf, e.span.traceId) },
  { name: 'SpanId', type: 'String', write: (buf, e) => writeString(buf, e.span.spanId) },
  {
    name: 'ParentSpanId',
    type: 'String',
    write: (buf, e) => writeString(buf, e.span.parentSpanId ?? ''),
  },
  {
    name: 'TraceState',
    type: 'String',
    write: (buf, e) => writeString(buf, e.span.traceState ?? ''),
  },
  { name: 'SpanName', type: 'String', write: (buf, e) => writeString(buf, e.span.name) },
  {
    name: 'SpanKind',
    type: 'String',
    write: (buf, e) => writeString(buf, spanKindString(e.span.kind)),
  },
  {
    name: 'ServiceName',
    type: 'String',
    write: (buf, e) => writeString(buf, getServiceName(e.resource)),
  },
  {
    name: 'ResourceAttributes',
    type: 'Map(String, String)',
    write: (buf, e) => writeStringMap(buf, attributesToStringMap(e.resource.attributes)),
  },
  { name: 'ScopeName', type: 'String', write: (buf, e) => writeString(buf, e.scope.name) },
  {
    name: 'ScopeVersion',
    type: 'String',
    write: (buf, e) => writeString(buf, e.scope.version ?? ''),
  },
  {
    name: 'SpanAttributes',
    type: 'Map(String, String)',
    write: (buf, e) => writeStringMap(buf, attributesToStringMap(e.span.attributes)),
  },
  {
    name: 'Duration',
    type: 'UInt64',
    write: (buf, e) => writeUInt64LE(buf, e.span.endTimeUnixNano - e.span.startTimeUnixNano),
  },
  {
    name: 'StatusCode',
    type: 'String',
    write: (buf, e) => writeString(buf, statusCodeString(e.span.status.code)),
  },
  {
    name: 'StatusMessage',
    type: 'String',
    write: (buf, e) => writeString(buf, e.span.status.message ?? ''),
  },
  {
    name: 'Events.Timestamp',
    type: 'Array(DateTime64(9))',
    write: (buf, e) =>
      writeArray(
        buf,
        e.span.events.map((ev) => ev.timeUnixNano),
        writeDateTime64Nano,
      ),
  },
  {
    name: 'Events.Name',
    type: 'Array(String)',
    write: (buf, e) =>
      writeArray(
        buf,
        e.span.events.map((ev) => ev.name),
        writeString,
      ),
  },
  {
    name: 'Events.Attributes',
    type: 'Array(Map(String, String))',
    write: (buf, e) =>
      writeArray(
        buf,
        e.span.events.map((ev) => attributesToStringMap(ev.attributes ?? {})),
        writeStringMapInArray,
      ),
  },
  {
    name: 'Links.TraceId',
    type: 'Array(String)',
    write: (buf, e) =>
      writeArray(
        buf,
        e.span.links.map((l) => l.traceId),
        writeString,
      ),
  },
  {
    name: 'Links.SpanId',
    type: 'Array(String)',
    write: (buf, e) =>
      writeArray(
        buf,
        e.span.links.map((l) => l.spanId),
        writeString,
      ),
  },
  {
    name: 'Links.TraceState',
    type: 'Array(String)',
    write: (buf, e) =>
      writeArray(
        buf,
        e.span.links.map((l) => l.traceState ?? ''),
        writeString,
      ),
  },
  {
    name: 'Links.Attributes',
    type: 'Array(Map(String, String))',
    write: (buf, e) =>
      writeArray(
        buf,
        e.span.links.map((l) => attributesToStringMap(l.attributes ?? {})),
        writeStringMapInArray,
      ),
  },
];
