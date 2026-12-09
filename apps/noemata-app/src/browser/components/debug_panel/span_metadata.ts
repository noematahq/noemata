import { useMemo } from 'react';
import { formatDurationAuto } from '@noemata/format/format_utils.ts';
import type { RunQueryContext } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import { getTelemetryCapture } from '@noemata/telemetry/browser';

/** A label and value displayed in a key/value grid. */
export interface Metadatum {
  key: string;
  value: string;
}

/** Formats an OTel attribute value as one line. */
function formatAttribute(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map((entry) => String(entry)).join(', ');
  }
  return String(value);
}

/**
 * Returns the captured span's defined attributes, sorted by key.
 */
export function useSpanMetadata(spanId: string): Metadatum[] {
  return useMemo(() => {
    const span = getTelemetryCapture()
      .getSpans()
      .find((candidate) => candidate.spanId === spanId);
    if (!span) {
      return [];
    }
    return Object.entries(span.attributes)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => ({ key, value: formatAttribute(value) }))
      .sort((a, b) => a.key.localeCompare(b.key));
  }, [spanId]);
}

/** Returns a query's bound values as sorted rows with JSON-formatted values. */
export function toParameterRows(parameters: Record<string, unknown>): Metadatum[] {
  return Object.entries(parameters)
    .map(([key, value]) => ({ key, value: JSON.stringify(value) }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

/** Returns a query's time window, resolution, timezone, transform, bucket interval, and filter count as rows, omitting absent fields. */
export function toContextRows(context: RunQueryContext): Metadatum[] {
  const rows: Metadatum[] = [];
  if (context.timerangeStart !== undefined && context.timerangeEnd !== undefined) {
    const duration = formatDurationAuto(context.timerangeEnd - context.timerangeStart);
    // Format in UTC when the query has no timezone.
    const timeZone = context.timezone ?? 'UTC';
    const fmt = new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'medium',
      timeZone,
    });
    rows.push({
      key: 'window',
      value: `${fmt.format(context.timerangeStart)} → ${fmt.format(context.timerangeEnd)} (${duration})`,
    });
  }
  if (context.resolution !== undefined) {
    rows.push({ key: 'resolution', value: context.resolution });
  }
  if (context.timezone !== undefined) {
    rows.push({ key: 'timezone', value: context.timezone });
  }
  if (context.transform !== undefined) {
    rows.push({ key: 'transform', value: context.transform });
  }
  if (context.interval !== undefined) {
    rows.push({ key: 'interval', value: context.interval });
  }
  if (context.filterCount !== undefined) {
    rows.push({ key: 'filters', value: String(context.filterCount) });
  }
  return rows;
}
