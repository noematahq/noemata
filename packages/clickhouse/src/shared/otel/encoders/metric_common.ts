import {
  type Attributes,
  type ExemplarValue,
  type OtelInstrumentationScope,
  type OtelResource,
  attributesToStringMap,
} from '@noemata/mimesis';
import {
  writeArray,
  writeDateTimeNano,
  writeFloat64LE,
  writeString,
  writeStringMap,
  writeUInt32LE,
} from '../binary.ts';
import { getServiceName } from '../labels.ts';
import type { Column } from '../row_binary.ts';

interface MetricLike {
  resource: OtelResource;
  scope: OtelInstrumentationScope;
  metric: { name: string; description?: string; unit?: string };
  point: { attributes: Attributes };
}

interface ExemplarLike {
  point: { exemplars?: ExemplarValue[] };
}

/**
 * The 12 leading columns shared by every metric table: resource +
 * scope + metric-definition metadata + the data point's attributes.
 * The exporter's DDL puts these first; downstream-specific columns
 * (timestamps, values, exemplars, temporality) follow per signal kind.
 */
export function metricCommonColumns<T extends MetricLike>(): Column<T>[] {
  return [
    {
      name: 'ResourceAttributes',
      type: 'Map(String, String)',
      write: (buf, e) => writeStringMap(buf, attributesToStringMap(e.resource.attributes)),
    },
    {
      name: 'ResourceSchemaUrl',
      type: 'String',
      write: (buf, e) => writeString(buf, e.resource.schemaUrl ?? ''),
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
      name: 'ScopeDroppedAttrCount',
      type: 'UInt32',
      write: (buf, e) => writeUInt32LE(buf, e.scope.droppedAttributesCount ?? 0),
    },
    {
      name: 'ScopeSchemaUrl',
      type: 'String',
      write: (buf, e) => writeString(buf, e.scope.schemaUrl ?? ''),
    },
    {
      name: 'ServiceName',
      type: 'String',
      write: (buf, e) => writeString(buf, getServiceName(e.resource)),
    },
    { name: 'MetricName', type: 'String', write: (buf, e) => writeString(buf, e.metric.name) },
    {
      name: 'MetricDescription',
      type: 'String',
      write: (buf, e) => writeString(buf, e.metric.description ?? ''),
    },
    {
      name: 'MetricUnit',
      type: 'String',
      write: (buf, e) => writeString(buf, e.metric.unit ?? ''),
    },
    {
      name: 'Attributes',
      type: 'Map(String, String)',
      write: (buf, e) => writeStringMap(buf, attributesToStringMap(e.point.attributes)),
    },
  ];
}

/**
 * The 5 Exemplar columns flattened from the Nested type. All metric
 * tables include these in the same order (FilteredAttributes, TimeUnix,
 * Value, SpanId, TraceId).
 */
export function exemplarColumns<T extends ExemplarLike>(): Column<T>[] {
  return [
    {
      name: 'Exemplars.FilteredAttributes',
      type: 'Array(Map(String, String))',
      write: (buf, e) =>
        writeArray(
          buf,
          (e.point.exemplars ?? []).map((x) => attributesToStringMap(x.filteredAttributes)),
          writeStringMap,
        ),
    },
    {
      name: 'Exemplars.TimeUnix',
      type: 'Array(DateTime)',
      write: (buf, e) =>
        writeArray(
          buf,
          (e.point.exemplars ?? []).map((x) => x.timeUnixNano),
          writeDateTimeNano,
        ),
    },
    {
      name: 'Exemplars.Value',
      type: 'Array(Float64)',
      write: (buf, e) =>
        writeArray(
          buf,
          (e.point.exemplars ?? []).map((x) => x.value),
          writeFloat64LE,
        ),
    },
    {
      name: 'Exemplars.SpanId',
      type: 'Array(String)',
      write: (buf, e) =>
        writeArray(
          buf,
          (e.point.exemplars ?? []).map((x) => x.spanId ?? ''),
          writeString,
        ),
    },
    {
      name: 'Exemplars.TraceId',
      type: 'Array(String)',
      write: (buf, e) =>
        writeArray(
          buf,
          (e.point.exemplars ?? []).map((x) => x.traceId ?? ''),
          writeString,
        ),
    },
  ];
}
