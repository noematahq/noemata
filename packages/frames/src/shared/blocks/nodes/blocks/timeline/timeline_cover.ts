import type { JoinKeys } from '@noemata/table/ops/join_left.ts';
import type {
  TimelineChip,
  TimelineItem,
  TimelineLabel,
  TimelineLabelSide,
  TimelineSeverity,
} from './timeline_element.ts';
import {
  normalizeTimelineSeverity,
  optionalString,
  requireColumn,
  toEpochMs,
} from './timeline_items.ts';

/** Severities from least to most severe; a group reads its highest. */
const SEVERITY_RANK: readonly TimelineSeverity[] = ['neutral', 'ok', 'info', 'warning', 'critical'];

/**
 * How the rows of a labels or chips table link to events: equal `on` columns
 * (`[event column, row column]` pairs; `null` matches every event), narrowed
 * to events whose moment lies in the row's `[x1, x2]` when both are named.
 */
interface TimelineCoverSpec {
  on: JoinKeys | null;
  x1?: string;
  x2?: string;
}

/** Column names driving the label channels. */
export interface BuildTimelineLabelsOptions {
  text: string;
  x?: string;
  severity?: string;
  count?: string;
  side?: string;
  /** `'self'` when the labels table is the events table: each row covers its own event. */
  cover: TimelineCoverSpec | 'self';
  /** The `fy` row the labels are placed in. A `'self'` label takes its event's row instead. */
  row?: number;
}

/** Column names driving the chip channels. */
export interface BuildTimelineChipsOptions {
  label: string;
  severity?: string;
  count?: string;
  on: JoinKeys;
}

/**
 * A key value's identity across the events and the grouped table. A grouped
 * query can return a number where the events carry a bigint (or a Date where
 * they carry epoch ms), so numeric and temporal readings share one spelling.
 */
function keyPart(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    return `n:${String(value)}`;
  }
  if (value instanceof Date) {
    return `n:${value.getTime()}`;
  }
  return `s:${String(value)}`;
}

/** The composite key of a row's key columns, or `null` when any is null (SQL semantics). */
function rowKey(row: Record<string, unknown>, columns: readonly string[]): string | null {
  const parts: string[] = [];
  for (const column of columns) {
    const part = keyPart(row[column]);
    if (part === null) {
      return null;
    }
    parts.push(part);
  }
  return parts.join('\u0000');
}

/**
 * Resolves the events a row covers. Event rows are indexed by their key once,
 * so covering N rows costs one pass over the events plus one lookup per row.
 */
function createCoverResolver(
  eventRows: readonly Record<string, unknown>[],
  items: readonly TimelineItem[],
  cover: TimelineCoverSpec,
): (row: Record<string, unknown>) => TimelineItem[] {
  const byIndex = new Map(items.map((item) => [item.index, item]));
  const eventColumns = cover.on?.map(([eventColumn]) => eventColumn) ?? [];
  const rowColumns = cover.on?.map(([, rowColumn]) => rowColumn) ?? [];
  const groups = new Map<string, TimelineItem[]>();
  for (const [eventColumn] of cover.on ?? []) {
    requireColumn(eventRows, eventColumn, 'on');
  }
  eventRows.forEach((row, index) => {
    const item = byIndex.get(index);
    const key = rowKey(row, eventColumns);
    if (item === undefined || key === null) {
      return;
    }
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, [item]);
    } else {
      group.push(item);
    }
  });
  const { x1, x2 } = cover;
  return (row) => {
    const key = rowKey(row, rowColumns);
    const matched = key === null ? [] : (groups.get(key) ?? []);
    if (x1 === undefined || x2 === undefined) {
      return matched;
    }
    const start = row[x1];
    const end = row[x2];
    if (start === null || start === undefined || end === null || end === undefined) {
      return matched;
    }
    const from = toEpochMs(start);
    const to = toEpochMs(end);
    return matched.filter((item) => item.t >= from && item.t <= to);
  };
}

/** The highest severity among `items`; `neutral` when there are none. */
function peakSeverity(items: readonly TimelineItem[]): TimelineSeverity {
  let rank = 0;
  for (const item of items) {
    rank = Math.max(rank, SEVERITY_RANK.indexOf(item.severity));
  }
  return SEVERITY_RANK[rank];
}

function optionalCount(value: unknown): number | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  const count = Number(value);
  return Number.isFinite(count) ? count : undefined;
}

/** A side reading; anything but `above` / `below` leaves the label free to take either side. */
function labelSideOf(value: unknown): TimelineLabelSide | undefined {
  return value === 'above' || value === 'below' ? value : undefined;
}

/**
 * Map labels-table rows onto rail captions, kept in table order (the
 * placement priority). An omitted `x` reads the earliest covered event's
 * moment, and an omitted `severity` the highest covered severity. Rows with
 * an empty caption, and pipelined rows with no `x` that cover no event, are
 * skipped.
 */
export function buildTimelineLabels(
  rows: readonly Record<string, unknown>[],
  eventRows: readonly Record<string, unknown>[],
  items: readonly TimelineItem[],
  options: BuildTimelineLabelsOptions,
): TimelineLabel[] {
  const { text, x, severity, count, side, cover } = options;
  for (const [what, column] of Object.entries({ text, x, severity, count, side })) {
    requireColumn(rows, column, `labels ${what}`);
  }
  if (cover !== 'self') {
    requireColumn(rows, cover.x1, 'labels x1');
    requireColumn(rows, cover.x2, 'labels x2');
    for (const [, rowColumn] of cover.on ?? []) {
      requireColumn(rows, rowColumn, 'labels on');
    }
  }
  const byIndex = new Map(items.map((item) => [item.index, item]));
  const resolver = cover === 'self' ? null : createCoverResolver(eventRows, items, cover);

  const labels: TimelineLabel[] = [];
  rows.forEach((row, index) => {
    const caption = optionalString(row[text]);
    if (caption === undefined) {
      return;
    }
    let covered: TimelineItem[];
    let labelRow = options.row;
    if (resolver === null) {
      const self = byIndex.get(index);
      if (self === undefined) {
        // The row's own event names no `fy` row, so the rail omits both.
        return;
      }
      covered = [self];
      labelRow = self.row;
    } else {
      covered = resolver(row);
    }
    const t =
      x !== undefined && row[x] !== null && row[x] !== undefined
        ? toEpochMs(row[x])
        : covered.length > 0
          ? Math.min(...covered.map((item) => item.t))
          : undefined;
    if (t === undefined) {
      return;
    }
    const labelCount = count === undefined ? undefined : optionalCount(row[count]);
    const labelSide = side === undefined ? undefined : labelSideOf(row[side]);
    labels.push({
      index,
      t,
      text: caption,
      severity:
        severity === undefined
          ? peakSeverity(covered)
          : normalizeTimelineSeverity(row[severity], 'neutral'),
      ...(labelCount !== undefined && { count: labelCount }),
      ...(labelSide !== undefined && { side: labelSide }),
      events: covered.map((item) => item.index),
      ...(labelRow !== undefined && { row: labelRow }),
    });
  });
  return labels;
}

/**
 * Map chips-table rows onto toggle chips, kept in table order. An omitted
 * `severity` reads the highest covered severity.
 */
export function buildTimelineChips(
  rows: readonly Record<string, unknown>[],
  eventRows: readonly Record<string, unknown>[],
  items: readonly TimelineItem[],
  options: BuildTimelineChipsOptions,
): TimelineChip[] {
  const { label, severity, count, on } = options;
  for (const [what, column] of Object.entries({ label, severity, count })) {
    requireColumn(rows, column, `chips ${what}`);
  }
  for (const [, rowColumn] of on) {
    requireColumn(rows, rowColumn, 'chips on');
  }
  const resolve = createCoverResolver(eventRows, items, { on });
  return rows.map((row, index): TimelineChip => {
    const covered = resolve(row);
    const chipCount = count === undefined ? undefined : optionalCount(row[count]);
    return {
      index,
      label: String(row[label]),
      severity:
        severity === undefined
          ? peakSeverity(covered)
          : normalizeTimelineSeverity(row[severity], 'neutral'),
      ...(chipCount !== undefined && { count: chipCount }),
      events: covered.map((item) => item.index),
    };
  });
}
