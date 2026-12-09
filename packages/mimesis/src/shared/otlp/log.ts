import type { AttributeValue, Attributes } from './attributes.ts';

/**
 * OTLP `SeverityNumber` (1-24). Six base levels at multiples of 4; each
 * supports sub-levels (e.g. `INFO2`, `INFO3`, `INFO4`) for finer-grained
 * ordering within a band.
 */
export type SeverityNumber = number;

export const SEVERITY_NUMBER = {
  UNSPECIFIED: 0,
  TRACE: 1,
  DEBUG: 5,
  INFO: 9,
  WARN: 13,
  ERROR: 17,
  FATAL: 21,
} as const;

export interface OtelLogRecord {
  timeUnixNano: bigint;
  observedTimeUnixNano?: bigint;
  severityNumber: number;
  severityText: string;
  body?: AttributeValue;
  attributes: Attributes;
  flags?: number;
  traceId?: string;
  spanId?: string;
  eventName?: string;
}
