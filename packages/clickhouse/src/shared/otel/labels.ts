import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import {
  type AggregationTemporality,
  type AttributeValue,
  type OtelResource,
  type SpanKind,
  type SpanStatusCode,
  attributeValueToString,
} from '@noemata/mimesis';

/**
 * String form of a span kind, matching what the OTel Collector's pdata
 * emits via `SpanKind.String()`.
 */
export function spanKindString(kind: SpanKind): string {
  switch (kind) {
    case 'unspecified':
      return 'Unspecified';
    case 'internal':
      return 'Internal';
    case 'server':
      return 'Server';
    case 'client':
      return 'Client';
    case 'producer':
      return 'Producer';
    case 'consumer':
      return 'Consumer';
  }
}

/** String form of a status code (pdata `StatusCode.String()` output). */
export function statusCodeString(code: SpanStatusCode): string {
  switch (code) {
    case 'unset':
      return 'Unset';
    case 'ok':
      return 'Ok';
    case 'error':
      return 'Error';
  }
}

/**
 * Pull `service.name` from the resource attributes. The ClickHouse
 * exporter schema reserves a dedicated `ServiceName` column for it.
 * Empty string when missing (the upstream exporter does the same).
 */
export function getServiceName(resource: OtelResource): string {
  const v = resource.attributes[ATTR_SERVICE_NAME];
  return v === undefined ? '' : attributeValueToString(v);
}

/**
 * OTLP `AggregationTemporality` enum value: 0 unspecified, 1 delta,
 * 2 cumulative.
 */
export function aggregationTemporalityInt(t: AggregationTemporality): number {
  switch (t) {
    case 'unspecified':
      return 0;
    case 'delta':
      return 1;
    case 'cumulative':
      return 2;
  }
}

/** Render a log body. Empty string when absent (the column is non-null). */
export function bodyToString(body: AttributeValue | undefined): string {
  return body === undefined ? '' : attributeValueToString(body);
}
