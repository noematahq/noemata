import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { MarkWithDataTable } from '@noemata/frames/shared/blocks/nodes/blocks/plot/mark_with_data_table.ts';
import { channelLiteral } from './to_plot_mark.ts';

/**
 * Event marks — one-dimensional annotations on the time axis — that flow
 * through the same crosshair pipeline as {@link PlotSeries}. A `ruleX` with
 * `x` bound and no `y` is a point event; a `rect` with `x1` + `x2` bound and
 * no y-edges is a range event. Threshold captions (`Plot.text`) and marker
 * dots don't participate — they're presentational, not hoverable.
 */

/** A single event on the time axis, with an optional per-row label and detail. */
export interface PlotEvent {
  kind: 'point' | 'range';
  /** Point event: the instant the event sits at, in unix ms. */
  x?: number;
  /** Range event: the span's start / end, in unix ms. */
  x1?: number;
  x2?: number;
  /** Row label — the tooltip's left-hand text. */
  label?: string;
  /** Row detail — the tooltip's right-hand text. */
  detail?: string;
  /** CSS colour string — the tooltip row's swatch. */
  color: string;
}

/** Optional visible x-domain window in unix ms; events outside are dropped. */
export interface PlotEventWindow {
  min: number;
  max: number;
}

/**
 * Extract event-shape marks from a plot's marks. A mark contributes events
 * when it has a time-column channel but no value-column channel (a rule at
 * an instant, or a rect between two instants). The mark's `tooltip` bag
 * (see {@link PlotMarkTooltip}) names the columns whose values fill each
 * event's label and detail.
 *
 * A mark without a tooltip bag still emits events — they carry no per-row
 * label or detail — so the caller can decide whether an event with only a
 * time is worth showing in the tooltip.
 *
 * When `window` is passed, rows outside the visible x-domain are skipped: a
 * point event's `x` must sit inside `[min, max]`; a range event must overlap
 * `[min, max]`. That's how a 10k-row change strip pans through a small window
 * without allocating every row.
 */
export function extractPlotEvents(
  marks: MarkWithDataTable[],
  window?: PlotEventWindow,
): PlotEvent[] {
  const events: PlotEvent[] = [];

  for (const { mark, table } of marks) {
    const { type, value } = fromExternalVariant(mark);
    const opts = value as Record<string, unknown>;

    // A rule at an x column with no y-channel — the point-event shape.
    if (type === 'ruleX') {
      const xCol = channelColumn(opts.x);
      const hasY = opts.y !== undefined || opts.y1 !== undefined || opts.y2 !== undefined;
      if (xCol === undefined || hasY) {
        continue;
      }
      appendPointEvents(events, table, xCol, opts, window);
      continue;
    }

    // A rect between two x-columns with no y-edges — the range-event shape.
    // A rect with y-edges (a heatmap cell, a bucket-wide bar) is a series
    // and stays with the series accessor; a rect with numeric y1/y2 (a
    // breach fill on a threshold) has no time-column x, so it falls out
    // here without needing an extra guard.
    if (type === 'rect') {
      const x1Col = channelColumn(opts.x1);
      const x2Col = channelColumn(opts.x2);
      const hasYEdges = opts.y1 !== undefined || opts.y2 !== undefined || opts.y !== undefined;
      if (x1Col === undefined || x2Col === undefined || hasYEdges) {
        continue;
      }
      appendRangeEvents(events, table, x1Col, x2Col, opts, window);
      continue;
    }
  }

  return events;
}

function appendPointEvents(
  events: PlotEvent[],
  table: MarkWithDataTable['table'],
  xCol: string,
  opts: Record<string, unknown>,
  window: PlotEventWindow | undefined,
): void {
  const times = table.tryGetChild(xCol);
  if (times === null || times === undefined) {
    return;
  }
  const { labelCol, detailCol } = tooltipColumns(opts);
  const labels = labelCol ? table.tryGetChild(labelCol) : null;
  const details = detailCol ? table.tryGetChild(detailCol) : null;
  const color = extractLiteralColor(opts.stroke) ?? extractLiteralColor(opts.fill) ?? '';
  const n = times.length;
  for (let i = 0; i < n; i++) {
    const time = toMs(times.raw(i));
    if (!Number.isFinite(time)) {
      continue;
    }
    if (window !== undefined && (time < window.min || time > window.max)) {
      continue;
    }
    const label = labels ? labels.raw(i) : null;
    const detail = details ? details.raw(i) : null;
    events.push({
      kind: 'point',
      x: time,
      ...(label != null && { label: String(label) }),
      ...(detail != null && { detail: String(detail) }),
      color,
    });
  }
}

function appendRangeEvents(
  events: PlotEvent[],
  table: MarkWithDataTable['table'],
  x1Col: string,
  x2Col: string,
  opts: Record<string, unknown>,
  window: PlotEventWindow | undefined,
): void {
  const starts = table.tryGetChild(x1Col);
  const ends = table.tryGetChild(x2Col);
  if (starts === null || starts === undefined || ends === null || ends === undefined) {
    return;
  }
  const { labelCol, detailCol } = tooltipColumns(opts);
  const labels = labelCol ? table.tryGetChild(labelCol) : null;
  const details = detailCol ? table.tryGetChild(detailCol) : null;
  const color = extractLiteralColor(opts.fill) ?? extractLiteralColor(opts.stroke) ?? '';
  const n = starts.length;
  for (let i = 0; i < n; i++) {
    const start = toMs(starts.raw(i));
    const end = toMs(ends.raw(i));
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      continue;
    }
    const lo = Math.min(start, end);
    const hi = Math.max(start, end);
    // A range overlaps the window iff its lo ≤ max and its hi ≥ min.
    if (window !== undefined && (hi < window.min || lo > window.max)) {
      continue;
    }
    const label = labels ? labels.raw(i) : null;
    const detail = details ? details.raw(i) : null;
    events.push({
      kind: 'range',
      x1: lo,
      x2: hi,
      ...(label != null && { label: String(label) }),
      ...(detail != null && { detail: String(detail) }),
      color,
    });
  }
}

function tooltipColumns(opts: Record<string, unknown>): {
  labelCol: string | undefined;
  detailCol: string | undefined;
} {
  const bag = opts.tooltip;
  if (typeof bag !== 'object' || bag === null) {
    return { labelCol: undefined, detailCol: undefined };
  }
  const labelCol = (bag as { label?: unknown }).label;
  const detailCol = (bag as { detail?: unknown }).detail;
  return {
    labelCol: typeof labelCol === 'string' ? labelCol : undefined,
    detailCol: typeof detailCol === 'string' ? detailCol : undefined,
  };
}

function channelColumn(channel: unknown): string | undefined {
  return typeof channel === 'string' ? channel : undefined;
}

function extractLiteralColor(value: unknown): string | undefined {
  const literal = channelLiteral(value);
  return typeof literal === 'string' ? literal : undefined;
}

function toMs(value: unknown): number {
  if (value == null) {
    return NaN;
  }
  if (typeof value === 'number') {
    return value;
  }
  if (value instanceof Date) {
    return value.getTime();
  }
  if (typeof value === 'string') {
    return Date.parse(value);
  }
  return Number(value);
}
