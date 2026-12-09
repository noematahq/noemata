import { ascending } from '../plot/facet_rows.ts';
import { TimelineChannelError } from './timeline_errors.ts';
import type { TimelineItem, TimelineSeverity } from './timeline_element.ts';

/** Column names driving the event channels — the authored props, resolved to row keys. */
export interface BuildTimelineItemsOptions {
  x1: string;
  x2?: string;
  window?: string;
  label: string;
  severity?: string;
  detail?: string;
  transition?: string;
  before?: string;
  after?: string;
  /** The `fy` column and the rows its readings select. Events whose reading names no row are omitted. */
  fy?: { column: string; rows: readonly string[] };
}

const SEVERITIES: readonly TimelineSeverity[] = ['critical', 'warning', 'ok', 'info', 'neutral'];

/**
 * Normalize a severity reading. Readings outside the vocabulary render as the
 * fallback — source vocabularies (alert levels, log severities) are mapped in
 * the query, not here.
 */
export function normalizeTimelineSeverity(
  value: unknown,
  fallback: TimelineSeverity,
): TimelineSeverity {
  return SEVERITIES.includes(value as TimelineSeverity) ? (value as TimelineSeverity) : fallback;
}

export function toEpochMs(value: unknown): number {
  if (typeof value === 'number') {
    return value;
  }
  return new Date(value as string | Date).getTime();
}

/** An authored-but-empty reading omits the field rather than printing `null`. */
export function optionalString(value: unknown): string | undefined {
  if (value === null || value === undefined || value === '') {
    return undefined;
  }
  return String(value);
}

/**
 * A channel must name a column of the rows it reads — a typo'd name would
 * otherwise render blanks with no error.
 */
export function requireColumn(
  rows: readonly Record<string, unknown>[],
  column: string | undefined,
  what: string,
): void {
  if (column !== undefined && rows.length > 0 && !(column in rows[0])) {
    throw new TimelineChannelError(`The ${what} channel names no column "${column}".`);
  }
}

/**
 * A true `window` reading. A ClickHouse comparison or `Bool` column reads as
 * `1` or `true` depending on the column type.
 */
function isWindowReading(value: unknown): boolean {
  return value === true || value === 1;
}

function optionalEpochMs(value: unknown): number | null {
  return value === null || value === undefined ? null : toEpochMs(value);
}

/** The row title an `fy` reading selects. A null reading selects the row titled with the empty string. */
export function timelineRowTitle(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

/**
 * The rows of a rail with `fy`, in display order: the authored `domain`, or
 * the distinct `fy` readings sorted ascending.
 */
export function timelineRows(
  rows: readonly Record<string, unknown>[],
  fy: string,
  domain: readonly (string | number)[] | undefined,
): string[] {
  if (domain !== undefined) {
    return [...new Set(domain.map(timelineRowTitle))];
  }
  requireColumn(rows, fy, 'fy');
  // Sorted on the readings, as `@block/plot` sorts its `fy` rows, so numeric readings order numerically.
  const readings = new Map<string, unknown>();
  for (const row of rows) {
    const title = timelineRowTitle(row[fy]);
    if (!readings.has(title)) {
      readings.set(title, row[fy] ?? '');
    }
  }
  return [...readings].sort(([, a], [, b]) => ascending(a, b)).map(([title]) => title);
}

/** Builds timeline items from event rows and sorts them by time. */
export function buildTimelineItems(
  rows: readonly Record<string, unknown>[],
  options: BuildTimelineItemsOptions,
): TimelineItem[] {
  const { x1, x2, window, label, severity, detail, transition, before, after, fy } = options;
  for (const [what, column] of Object.entries({
    x1,
    x2,
    window,
    label,
    severity,
    detail,
    transition,
    before,
    after,
    fy: fy?.column,
  })) {
    requireColumn(rows, column, what);
  }
  const rowIndex = new Map(fy?.rows.map((title, index) => [title, index]));
  const items: TimelineItem[] = [];
  rows.forEach((row, index) => {
    const itemRow = fy === undefined ? undefined : rowIndex.get(timelineRowTitle(row[fy.column]));
    if (fy !== undefined && itemRow === undefined) {
      return;
    }
    items.push({
      index,
      t: toEpochMs(row[x1]),
      ...(window !== undefined &&
        isWindowReading(row[window]) && {
          window: { end: x2 === undefined ? null : optionalEpochMs(row[x2]) },
        }),
      label: String(row[label]),
      severity:
        severity === undefined ? 'neutral' : normalizeTimelineSeverity(row[severity], 'neutral'),
      ...(detail !== undefined && { detail: optionalString(row[detail]) }),
      ...(transition !== undefined && { transition: optionalString(row[transition]) }),
      ...(before !== undefined && { before: optionalString(row[before]) }),
      ...(after !== undefined && { after: optionalString(row[after]) }),
      ...(itemRow !== undefined && { row: itemRow }),
    });
  });
  items.sort((a, b) => a.t - b.t);
  return items;
}

/**
 * The extent of the timeline's data — every event moment and closed window
 * end, in one pass. The domain fallback derives from it when the ambient context
 * carries no window. `null` when there is no data at all.
 */
export function timelineExtent(
  items: readonly TimelineItem[],
): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  const see = (t: number) => {
    if (t < min) {
      min = t;
    }
    if (t > max) {
      max = t;
    }
  };
  for (const item of items) {
    see(item.t);
    if (item.window?.end != null) {
      see(item.window.end);
    }
  }
  return min === Infinity ? null : { min, max };
}

/**
 * The fallback time domain: the data extent padded so edge markers don't sit
 * on the border. With no data at all the domain is degenerate — the empty
 * state renders instead of the axis.
 */
export function computeTimelineDomain(extent: { min: number; max: number } | null): {
  start: number;
  end: number;
} {
  if (extent === null) {
    return { start: 0, end: 1 };
  }
  const pad = Math.max((extent.max - extent.min) * 0.02, 60_000);
  return { start: extent.min - pad, end: extent.max + pad };
}
