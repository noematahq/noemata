import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { Box } from '@chakra-ui/react';
import type * as Plot from '@observablehq/plot';
import type { ValueRange } from '@noemata/frames/shared/blocks/runtime/range_filter.ts';
import type {
  CrosshairContextValue,
  CursorState,
  SelectionState,
} from '../crosshair/crosshair_context.ts';
import { useObservableValue } from '../crosshair/crosshair_context.ts';
import { scheduleFrame } from '../util/schedule_frame.ts';
import { ChartTooltip, type ChartTooltipRow } from '../util/chart_tooltip.tsx';
import { readSampleIndex, type PlotSeries } from './plot_series_accessor.ts';
import type { PlotEvent } from './plot_event_accessor.ts';
import { type HeatmapColumn } from './plot_heatmap_grid.ts';
import { selectTooltipRows, type TooltipCandidateRow } from './plot_tooltip_rows.ts';
import {
  axisBands,
  bandBucket,
  clamp,
  isDiscreteScale,
  rangeBounds,
  resolveAxisRange,
  spanAt,
  toNumber,
  type AxisBand,
  type PixelSpan,
} from './plot_axis_range.ts';

/** A drag shorter than this (px) is treated as a click, not a brush. */
const BRUSH_THRESHOLD_PX = 3;

/** Pixel radius around a point event's x within which the tooltip picks it up. */
const EVENT_POINT_HOVER_PX = 8;

/**
 * Tighter radius within which the cursor is treated as *on* the point event's
 * marker rather than merely near it — the row draws emphasised. Matches the
 * marker dot's own radius so "under the dot" and "under emphasis" line up.
 */
const EVENT_POINT_ACTIVE_PX = 4;

/** Commits a brushed range on one axis; `null` when that axis isn't brushable. */
export type BrushCommit = ((range: ValueRange) => void) | null;

export interface PlotCrosshairOverlayProps {
  crosshair: CrosshairContextValue;
  series: PlotSeries[];
  /**
   * Event-shape marks (a rule at an instant, a rect between two instants).
   * The overlay reads these alongside `series` and appends matching rows —
   * point events within {@link EVENT_POINT_HOVER_PX} of the cursor, range
   * events spanning it — to the tooltip card.
   */
  events?: readonly PlotEvent[];
  /**
   * The chart's heatmap cells, when it draws a grid. A grid mark has no value
   * series, so this drives the tooltip instead: one row per band of the hovered
   * column.
   */
  grid?: HeatmapColumn[] | null;
  xScale: Plot.Scale;
  yScale: Plot.Scale;
  /**
   * The `fy` band scale of a chart stacked into facet rows. Under faceting the
   * y scale projects within one row, so a sample's pixel y is its facet's band
   * start plus the y projection; the x scale spans every row unchanged.
   */
  fyScale?: Plot.Scale;
  /** Formats a y value — a series' value, or a heatmap band's label. */
  formatValue: (value: number) => string;
  /** Formats a heatmap cell's measure, which lives on `color` and so has no axis format. */
  formatMeasure: (value: number) => string;
  /** Formats an x-axis value for the header — a date for a time axis, else a number. */
  formatX: (value: number) => string;
  /**
   * The colour the chart's materialized colour scale gives a measure, for a
   * heatmap row's swatch. Absent when the chart has no colour scale.
   */
  applyColor?: (value: number) => string | undefined;
  /**
   * An axis's authored numeric domain, read as its bands' bucket lower bounds —
   * so a band labels as the range it opens and a brush commits that range.
   * Absent for a data-derived domain, whose bands are plain values.
   */
  xBucketEdges?: number[];
  yBucketEdges?: number[];
  /**
   * Where each axis's brushed range goes. The overlay only projects pixels; the
   * plot resolves what a `BrushOptions` variant means and hands back a
   * committer, so a new brush kind never reaches here.
   */
  xCommit: BrushCommit;
  yCommit: BrushCommit;
}

interface TooltipRow {
  key: string;
  color: string;
  /** The value at the cursor, or `null` for "N/A" — the series has no data there. */
  value: number | null;
  /** The nearest sample's x value (drives the header). */
  x: number;
  /** Pixel x of the sample — the dot snaps here, not to the cursor's x. `NaN` when N/A. */
  sampleX: number;
  /** Pixel y of the sample. `NaN` when N/A or off-scale (no dot). */
  y: number;
  /** Part of a stack — its raw value isn't its rendered y, so no dot/active. */
  stacked: boolean;
}

/** The drawn selection: always a horizontal band, with a vertical extent when y brushes too. */
interface SelectionRect {
  left: number;
  width: number;
  top?: number;
  height?: number;
}

/** A heatmap column with the pixel span it occupies on the x axis. */
interface ColumnSpan extends PixelSpan {
  column: HeatmapColumn;
}

function domainBounds(scale: Plot.Scale): [number, number] {
  const domain = [...(scale.domain ?? [])].map((v) => toNumber(v));
  if (domain.length === 0) {
    return [-Infinity, Infinity];
  }
  return [Math.min(...domain), Math.max(...domain)];
}

/**
 * Project each heatmap column onto the x axis. A time bucket carries its own
 * end (the `x2` the over-time rewrite materialized); a band column takes the
 * band's own slot, and anything left width-less falls back to the next column's
 * edge so the columns still tile.
 */
function columnPixelSpans(
  columns: readonly HeatmapColumn[],
  scale: Plot.Scale,
  bands: readonly AxisBand[],
): ColumnSpan[] {
  const bandByValue = new Map(bands.map((band) => [String(band.value), band]));
  const spans = columns.map((column) => {
    const start = Number(scale.apply(column.x));
    const band = bandByValue.get(String(column.x));
    const end = column.end !== null ? Number(scale.apply(column.end)) : (band?.end ?? start);
    return { column, start: Math.min(start, end), end: Math.max(start, end) };
  });
  for (let i = 0; i < spans.length; i++) {
    if (!Number.isFinite(spans[i].end) || spans[i].end === spans[i].start) {
      // Re-normalize: on a reversed axis the next column's start precedes this
      // one's, which would otherwise leave the span inside out.
      const edge = spans[i + 1]?.start ?? spans[i].start;
      spans[i] = {
        column: spans[i].column,
        start: Math.min(spans[i].start, edge),
        end: Math.max(spans[i].start, edge),
      };
    }
  }
  return spans;
}

/**
 * Interactive overlay drawn on top of (but separate from) the Plot SVG. It
 * reads the shared cursor/selection, projects them into this chart's pixel
 * space via the chart's own materialized scales, and writes the cursor +
 * selection on pointer events. The Plot SVG is never rebuilt — only this
 * lightweight layer re-renders.
 */
export function PlotCrosshairOverlay({
  crosshair,
  series,
  events,
  grid,
  xScale,
  yScale,
  fyScale,
  formatValue,
  formatMeasure,
  formatX,
  applyColor,
  xBucketEdges,
  yBucketEdges,
  xCommit,
  yCommit,
}: PlotCrosshairOverlayProps) {
  const cursor = useObservableValue(crosshair.cursor$);
  const selection = useObservableValue(crosshair.selection$);
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const [dragRect, setDragRect] = useState<SelectionRect | null>(null);
  const dragState = useRef<{ startX: number; startY: number; startTime: number | null } | null>(
    null,
  );

  // An axis brushes when the plot resolved a committer for it and the scale can
  // map pixels back to data. The overlay never sees which target that is.
  const brushable = (commit: BrushCommit, scale: Plot.Scale): boolean =>
    commit !== null && (isDiscreteScale(scale) || scale.invert != null);
  const xBrushEnabled = brushable(xCommit, xScale);
  const yBrushEnabled = brushable(yCommit, yScale);
  const brushEnabled = xBrushEnabled || yBrushEnabled;

  // Coalesce all per-pointer-move work into one animation frame. A mouse emits
  // pointermove faster than the display refreshes, and every chart in scope
  // re-renders on each cursor/selection emission — so batch the latest cursor,
  // selection, and pointer position into a single rAF. That caps the fan-out to
  // ~1 render per chart per frame and, because React batches the updates inside
  // the rAF callback, emits cursor + selection as one render (not two) during
  // a brush.
  const cancelFrame = useRef<(() => void) | null>(null);
  const pendingCursor = useRef<CursorState | null>(null);
  const pendingSelection = useRef<SelectionState | null>(null);
  const pendingPointer = useRef<{ x: number; y: number } | null>(null);
  const flushSelection = useRef(false);

  const cancelBroadcast = () => {
    cancelFrame.current?.();
    cancelFrame.current = null;
    flushSelection.current = false;
  };

  const scheduleBroadcast = () => {
    if (cancelFrame.current) {
      return;
    }
    cancelFrame.current = scheduleFrame(() => {
      cancelFrame.current = null;
      const point = pendingPointer.current;
      const started = dragState.current;
      setPointer(point);
      // The swept rectangle is the drag's origin against the live pointer — a
      // derived value, so a finished drag can't leave a stale box behind.
      setDragRect(
        started && point
          ? {
              left: Math.min(started.startX, point.x),
              width: Math.abs(point.x - started.startX),
              ...(yBrushEnabled && {
                top: Math.min(started.startY, point.y),
                height: Math.abs(point.y - started.startY),
              }),
            }
          : null,
      );
      crosshair.cursor$.next(pendingCursor.current);
      if (flushSelection.current) {
        crosshair.selection$.next(pendingSelection.current);
        flushSelection.current = false;
      }
    });
  };

  // Drop a queued frame if the overlay unmounts (e.g. the chart rebuilds).
  useEffect(() => {
    return () => cancelFrame.current?.();
  }, []);

  // The chart's scales only change when the SVG is rebuilt (a data/size change),
  // never on a pointer move — so derive the pixel/time bounds once per scale,
  // not on every cursor emission. `domainBounds` in particular walks the whole
  // domain, and this overlay re-renders at pointer-move frequency × N charts.
  const [left, right] = useMemo(() => rangeBounds(xScale), [xScale]);
  const [domainMin, domainMax] = useMemo(() => domainBounds(xScale), [xScale]);
  const yAxisBands = useMemo(() => axisBands(yScale), [yScale]);
  const xAxisBands = useMemo(() => axisBands(xScale), [xScale]);
  const columnSpans = useMemo(
    () => (grid ? columnPixelSpans(grid, xScale, xAxisBands) : null),
    [grid, xScale, xAxisBands],
  );
  // A band's label never depends on the pointer, so resolve all of them once per
  // scale rather than per hover — the tooltip memo then only fills in values.
  const bandLabels = useMemo(
    () =>
      yAxisBands.map((band) => {
        const bucket = bandBucket(band.value, yBucketEdges);
        if (bucket) {
          return bucket.upper === null
            ? `≥ ${formatValue(bucket.lower)}`
            : `${formatValue(bucket.lower)} – ${formatValue(bucket.upper)}`;
        }
        return typeof band.value === 'number' ? formatValue(band.value) : String(band.value);
      }),
    [yAxisBands, yBucketEdges, formatValue],
  );
  const applyX = (time: number): number => Number(xScale.apply(time));
  // Under `fy` the y scale projects inside one facet frame, whose top edge is
  // the outer margin (the range's upper pixel); Plot translates each facet by
  // its band start minus that same margin, so the sum lands on the row.
  const yRangeTop = useMemo(() => Math.min(...Array.from(yScale.range ?? [0], toNumber)), [yScale]);
  const applyY = (value: number, facet: unknown): number => {
    const y = Number(yScale.apply(value));
    if (fyScale === undefined || facet === undefined) {
      return y;
    }
    return y + Number(fyScale.apply(facet)) - yRangeTop;
  };
  const invertX = (px: number): number | null =>
    xScale.invert ? toNumber(xScale.invert(clamp(px, left, right))) : null;

  // A continuous x carries the shared, cross-chart cursor (a time); a band x
  // (a categorical heatmap) has nothing to share it in, so it tracks the local
  // pointer instead — the tooltip is per-chart there, not synced.
  const continuousX = xScale.invert != null;

  const localPoint = (e: ReactPointerEvent): { x: number; y: number } => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const onPointerMove = (e: ReactPointerEvent) => {
    const { x, y } = localPoint(e);
    pendingPointer.current = { x, y };
    const time = invertX(x);
    if (time !== null) {
      pendingCursor.current = { time };
    }
    const started = dragState.current;
    if (started && started.startTime !== null && time !== null) {
      pendingSelection.current = {
        start: Math.min(started.startTime, time),
        end: Math.max(started.startTime, time),
      };
      flushSelection.current = true;
    }
    scheduleBroadcast();
  };

  const onPointerLeave = () => {
    // Clear the pending position too: a drag keeps its queued frame (pointer
    // capture still feeds it), which would otherwise flush the last in-chart
    // point back and re-show the readout for a cell the pointer has left.
    pendingPointer.current = null;
    setPointer(null);
    if (!dragState.current) {
      // Drop any queued frame so a stale cursor can't fire after we've left.
      cancelBroadcast();
      crosshair.cursor$.next(null);
    }
  };

  const onPointerDown = (e: ReactPointerEvent) => {
    // Primary button only. A right-click drag would otherwise commit, and its
    // context menu can swallow the `pointerup` — leaving the drag armed so the
    // next ordinary click commits a range from the stale origin.
    if (!brushEnabled || e.button !== 0) {
      return;
    }
    const { x, y } = localPoint(e);
    dragState.current = { startX: x, startY: y, startTime: invertX(x) };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  /**
   * Commit one axis of a finished drag. A continuous axis needs a real extent
   * (a degenerate range is not a selection); a band axis doesn't — the bands the
   * drag crossed are the selection, so a purely horizontal drag still commits
   * the row it swept.
   */
  const commitAxis = (
    commit: BrushCommit,
    scale: Plot.Scale,
    pxA: number,
    pxB: number,
    bucketEdges: number[] | undefined,
  ) => {
    if (!commit || (!isDiscreteScale(scale) && Math.abs(pxA - pxB) < BRUSH_THRESHOLD_PX)) {
      return;
    }
    const range = resolveAxisRange(scale, pxA, pxB, bucketEdges);
    if (range) {
      commit(range);
    }
  };

  const endDrag = () => {
    dragState.current = null;
    cancelBroadcast();
    crosshair.selection$.next(null);
    setDragRect(null);
  };

  const onPointerUp = (e: ReactPointerEvent) => {
    const started = dragState.current;
    endDrag();
    if (!started) {
      return;
    }
    const { x, y } = localPoint(e);
    if (
      Math.abs(x - started.startX) < BRUSH_THRESHOLD_PX &&
      Math.abs(y - started.startY) < BRUSH_THRESHOLD_PX
    ) {
      return; // a click, not a drag — leave every axis untouched
    }
    commitAxis(xCommit, xScale, started.startX, x, xBucketEdges);
    commitAxis(yCommit, yScale, started.startY, y, yBucketEdges);
  };

  const onPointerCancel = () => {
    endDrag();
  };

  const withinDomain = cursor !== null && cursor.time >= domainMin && cursor.time <= domainMax;
  const cursorPx = continuousX
    ? withinDomain
      ? clamp(applyX(cursor.time), left, right)
      : null
    : (pointer?.x ?? null);

  // One row per series, kept in stable (series-definition) order so the tooltip
  // never reshuffles as the pointer moves — the nearest series is conveyed by
  // emphasis (bold + the single dot), not by reordering.
  //
  // TODO(perf): this still computes the nearest sample for every series each
  // render. Fine for typical charts; for a high-cardinality categorical fill
  // (hundreds of series) switch to a bounded top-N selection.
  const rows: TooltipRow[] = [];
  let snappedX = withinDomain ? cursor.time : 0;
  if (withinDomain) {
    let best = Infinity;
    for (const s of series) {
      // "N/A" when no sample answers for the cursor — a bucket with no
      // reading, or a cursor outside the series' sampled range. Distinct from
      // a real 0 within range.
      const sampleIndex = readSampleIndex(s, cursor.time);
      if (sampleIndex === -1) {
        rows.push({
          key: s.key,
          color: s.color,
          value: null,
          x: cursor.time,
          sampleX: NaN,
          y: NaN,
          stacked: s.stacked,
        });
        continue;
      }
      const sample = s.samples[sampleIndex];
      const y = applyY(sample.value, s.facet);
      rows.push({
        key: s.key,
        color: s.color,
        value: sample.value,
        x: sample.time,
        // No dot when the value is off-scale (e.g. 0 on a log axis), but the
        // value itself still shows.
        sampleX: Number.isFinite(y) ? applyX(sample.time) : NaN,
        y: Number.isFinite(y) ? y : NaN,
        stacked: s.stacked,
      });
      const distance = Math.abs(sample.time - cursor.time);
      if (distance < best) {
        best = distance;
        snappedX = sample.time;
      }
    }
  }

  // The "active" series is the one nearest the pointer's y — it gets the dot and
  // a bold tooltip row. Only meaningful on the chart under the pointer; synced
  // charts have no local pointer-y, so they show the line + values without a dot.
  // Stacked series are skipped: their raw value isn't the rendered position, so
  // "nearest" and the dot would be wrong (they still list their value).
  let activeKey: string | null = null;
  if (pointer !== null && rows.length > 0) {
    let best = Infinity;
    for (const row of rows) {
      if (!Number.isFinite(row.y) || row.stacked) {
        continue;
      }
      const distance = Math.abs(row.y - pointer.y);
      if (distance < best) {
        best = distance;
        activeKey = row.key;
      }
    }
  }
  const activeRow = activeKey !== null ? rows.find((row) => row.key === activeKey) : undefined;

  // Heatmap readout: the hovered column's distribution across the bands, with
  // the band under the pointer emphasized. Fully memoized on the hovered cell —
  // formatting and colour resolution are per-row, and the pointer crosses a cell
  // far less often than it moves.
  const hoveredSpan = columnSpans && cursorPx !== null ? spanAt(columnSpans, cursorPx) : null;
  const hoveredBand: AxisBand | null =
    grid && pointer !== null ? spanAt(yAxisBands, pointer.y) : null;
  const heatmap = useMemo(() => {
    if (!hoveredSpan) {
      return null;
    }
    const candidates: TooltipCandidateRow[] = yAxisBands.map((band, index) => ({
      key: String(band.value),
      label: bandLabels[index],
      position: band.start,
      value: hoveredSpan.column.cells.get(String(band.value)) ?? null,
      hovered: hoveredBand === band,
    }));
    const { shown, hidden } = selectTooltipRows(candidates, crosshair.settings.topN);
    const x = hoveredSpan.column.x;
    return {
      header: typeof x === 'number' ? formatX(x) : String(x),
      hidden,
      rows: shown.map((row): ChartTooltipRow => {
        const swatch = row.value === null ? undefined : applyColor?.(row.value);
        return {
          key: row.label,
          id: row.key,
          value: row.value === null ? 'N/A' : formatMeasure(row.value),
          color: swatch,
          emphasized: row.hovered,
          muted: row.value === null,
        };
      }),
    };
  }, [
    hoveredSpan,
    hoveredBand,
    yAxisBands,
    bandLabels,
    applyColor,
    formatMeasure,
    formatX,
    crosshair.settings.topN,
  ]);

  // Event rows — one per point/range annotation the cursor sits on/inside.
  // Point hit: cursor within EVENT_POINT_HOVER_PX of the event's pixel x.
  // Range hit: cursor time inside `[x1, x2]`. Extractor already filtered marks
  // to those without value channels, so this is a pure geometric test.
  const eventRows: ChartTooltipRow[] = [];
  if (withinDomain && events !== undefined) {
    const cursorPixelX = applyX(cursor.time);
    if (Number.isFinite(cursorPixelX)) {
      for (const event of events) {
        if (event.kind === 'point') {
          if (event.x === undefined) {
            continue;
          }
          const pixelX = applyX(event.x);
          if (!Number.isFinite(pixelX)) {
            continue;
          }
          const distance = Math.abs(pixelX - cursorPixelX);
          if (distance > EVENT_POINT_HOVER_PX) {
            continue;
          }
          eventRows.push({
            key: event.label ?? formatX(event.x),
            value: event.detail ?? '',
            color: event.color || 'fg.muted',
            emphasized: distance <= EVENT_POINT_ACTIVE_PX,
          });
          continue;
        }
        if (event.x1 === undefined || event.x2 === undefined) {
          continue;
        }
        if (cursor.time < event.x1 || cursor.time > event.x2) {
          continue;
        }
        const rangeLabel = `${formatX(event.x1)} → ${formatX(event.x2)}`;
        eventRows.push({
          key: event.label ?? rangeLabel,
          value: event.detail ?? rangeLabel,
          color: event.color || 'fg.muted',
        });
      }
    }
  }

  let header: string;
  let tooltipRows: ChartTooltipRow[];
  let hiddenCount: number;
  if (heatmap) {
    // A heatmap panel's tooltip is "one row per band of the hovered column"
    // — a shape that doesn't mix cleanly with per-event rows, and the panel
    // itself isn't a natural home for point/range annotations. Event rows
    // stay suppressed here; a future layout with a dedicated "context" strip
    // above the band rows could surface them.
    ({ header, rows: tooltipRows, hidden: hiddenCount } = heatmap);
  } else {
    // Cap series rows and event rows each by `topN` so a dense event strip can't
    // push the card off-screen. Both hidden counts feed the "N more" chip.
    const shown = rows.slice(0, crosshair.settings.topN);
    const shownEvents = eventRows.slice(0, crosshair.settings.topN);
    header = formatX(activeRow ? activeRow.x : snappedX);
    tooltipRows = shown.map((row) => ({
      key: row.key,
      value: row.value === null ? 'N/A' : formatValue(row.value),
      color: row.color || 'fg.muted',
      emphasized: row.key === activeKey,
      muted: row.value === null,
    }));
    tooltipRows.push(...shownEvents);
    hiddenCount = rows.length - shown.length + (eventRows.length - shownEvents.length);
  }

  const anchorRight = cursorPx !== null && cursorPx > (left + right) / 2;

  // The selection rectangle. Its horizontal extent comes from the local drag
  // when this is the chart being dragged, else from the shared selection (so
  // every chart in scope shows the same time band). Its vertical extent is
  // always local: a y range means nothing on a sibling with a different y axis,
  // and only a y-brushable axis has one at all.
  // The shared selection is a time range, so only a continuous x can project it
  // — on a band x `apply` has no answer for an instant, and the box would be NaN.
  const selectionRect: SelectionRect | null =
    dragRect ??
    (selection && continuousX
      ? {
          left: Math.min(applyX(selection.start), applyX(selection.end)),
          width: Math.abs(applyX(selection.end) - applyX(selection.start)),
        }
      : null);

  return (
    <Box
      position="absolute"
      inset="0"
      cursor="crosshair"
      style={{ touchAction: brushEnabled ? 'none' : 'auto' }}
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
      {selectionRect !== null && (
        <Box
          style={{
            position: 'absolute',
            left: `${selectionRect.left}px`,
            width: `${selectionRect.width}px`,
            ...(selectionRect.height !== undefined
              ? { top: `${selectionRect.top}px`, height: `${selectionRect.height}px` }
              : { top: 0, bottom: 0 }),
          }}
          bg="fg.muted"
          opacity={0.15}
          pointerEvents="none"
        />
      )}

      {cursorPx !== null && (
        <>
          <Box
            style={{ position: 'absolute', top: 0, bottom: 0, left: `${cursorPx}px`, width: '1px' }}
            bg="fg.muted"
            pointerEvents="none"
          />

          {/* The hovered heatmap cell, outlined where the crosshair meets its
              band — a heatmap has no series dot to mark the reading. */}
          {hoveredSpan && hoveredBand && (
            <Box
              style={{
                position: 'absolute',
                left: `${hoveredSpan.start}px`,
                top: `${hoveredBand.start}px`,
                width: `${hoveredSpan.end - hoveredSpan.start}px`,
                height: `${hoveredBand.end - hoveredBand.start}px`,
              }}
              borderWidth="1px"
              borderColor="fg"
              pointerEvents="none"
            />
          )}

          {/* A single dot for the nearest series, snapped to its data point's x
              (not the cursor's x) so it sits on the sample instead of gliding. */}
          {activeRow && Number.isFinite(activeRow.sampleX) && (
            <Box
              style={{
                position: 'absolute',
                left: `${activeRow.sampleX}px`,
                top: `${activeRow.y}px`,
                transform: 'translate(-50%, -50%)',
              }}
              boxSize="2.5"
              borderRadius="full"
              borderWidth="1px"
              borderColor="bg.panel"
              bg={activeRow.color || 'fg.muted'}
              pointerEvents="none"
            />
          )}

          {/* No value series at this time (e.g. a difference mark, an
              interval-channel mark with no scalar y, or all-null data) — show
              just the crosshair line, not an empty header-only tooltip box. */}
          {tooltipRows.length > 0 && (
            <Box
              style={{
                position: 'absolute',
                // To the left of the line: anchor the right edge 8px left of it
                // via a self-width translate (the overlay's right edge isn't the
                // same as the scale's range max, so a CSS `right` would overlap
                // the line).
                left: anchorRight ? `${cursorPx - 8}px` : `${cursorPx + 8}px`,
                ...(anchorRight && { transform: 'translateX(-100%)' }),
              }}
              top="1"
              pointerEvents="none"
              zIndex={1}
            >
              <ChartTooltip
                header={header}
                rows={tooltipRows}
                footer={hiddenCount > 0 ? `+${hiddenCount} more` : undefined}
              />
            </Box>
          )}
        </>
      )}
    </Box>
  );
}
