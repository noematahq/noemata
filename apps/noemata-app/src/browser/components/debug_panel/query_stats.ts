import { getBytesFormatter, getNumberFormatter } from '@noemata/format/format_utils.ts';
import type { RunQuery } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import { queryTiming } from '@noemata/frames/shared/debug/query_timing.ts';
import type { StatTile } from './stat_tiles.tsx';

/** A query status badge's label and color palette. */
export interface QueryChip {
  label: string;
  colorPalette: 'red' | 'gray';
}

const formatCount = getNumberFormatter({ decimals: 1 });
const formatBytes = getBytesFormatter({ decimals: 1 });
const formatWholeMs = getNumberFormatter({ decimals: 0, compact: false });

/**
 * Formats a duration in whole milliseconds, so the figures of one query share
 * a unit. A positive duration under one millisecond reads `<1 ms`.
 */
export function formatMilliseconds(ms: number): string {
  if (ms > 0 && ms < 1) {
    return '<1 ms';
  }
  return `${formatWholeMs(ms)} ms`;
}

/**
 * Returns total and database time, followed by any row, scan, and memory
 * figures reported by the query span.
 */
export function queryStats(query: RunQuery): StatTile[] {
  const timing = queryTiming(query);
  const rows = query.returnedRows ?? query.resultRows;
  return [
    { label: 'Total', value: formatMilliseconds(timing.totalMs) },
    { label: 'Database', value: formatMilliseconds(timing.databaseMs) },
    ...(rows === undefined ? [] : [{ label: 'Rows', value: formatCount(rows) }]),
    ...(query.scannedRows === undefined
      ? []
      : [{ label: 'Scanned rows', value: formatCount(query.scannedRows) }]),
    ...(query.scannedBytes === undefined
      ? []
      : [{ label: 'Scanned', value: formatBytes(query.scannedBytes) }]),
    ...(query.memoryBytes === undefined
      ? []
      : [{ label: 'Peak memory', value: formatBytes(query.memoryBytes) }]),
  ];
}

/** Returns badges for error or cancelled status and any reported cache outcome. */
export function queryChips(query: RunQuery): QueryChip[] {
  return [
    ...(query.status === 'error' ? [{ label: 'error', colorPalette: 'red' as const }] : []),
    ...(query.status === 'cancelled'
      ? [{ label: 'cancelled', colorPalette: 'gray' as const }]
      : []),
    ...(query.cache === undefined
      ? []
      : [{ label: `cache ${query.cache}`, colorPalette: 'gray' as const }]),
  ];
}
