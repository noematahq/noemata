import { fromExternalVariant } from '@noemata/std/variant.ts';
import {
  GRID_MARK_TYPES,
  BUCKET_END,
  type ElementMarkType,
} from '@noemata/frames/shared/blocks/nodes/blocks/plot/marks/mark.ts';
import type { MarkWithDataTable } from '@noemata/frames/shared/blocks/nodes/blocks/plot/mark_with_data_table.ts';

/** One column of a heatmap: its x extent plus the measure per band. */
export interface HeatmapColumn {
  /**
   * Position on the x axis, in the axis's own data space: unix ms for a time
   * bucket, the band value for a categorical column.
   */
  x: number | string;
  /**
   * End of a time bucket's x extent, or `null` on a band axis (there the band
   * itself gives the width).
   */
  end: number | null;
  /** Measure per band, keyed by `String(bandValue)`. `null` is a gap-filled empty cell. */
  cells: Map<string, number | null>;
}

/** Normalize an x value to what the scale's `apply` takes: unix ms, or a band value. */
function toAxisValue(value: unknown): number | string | null {
  if (value == null) {
    return null;
  }
  if (value instanceof Date) {
    return value.getTime();
  }
  if (typeof value === 'number' || typeof value === 'string') {
    return value;
  }
  return Number(value);
}

/** A numeric reading — `null` for an absent (gap-filled) or non-numeric value. */
function toNumberOrNull(value: unknown): number | null {
  if (value == null) {
    return null;
  }
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

/**
 * Extract a heatmap's cells from a plot's marks, or `null` when it draws no
 * grid mark (or the grid has no rows). Marks that share an x position merge
 * into one column, so a plot layering several heatmaps still reads as one grid.
 * Columns come back ascending by x when the axis is numeric, else in data order.
 *
 * Columns carry raw data-space values, not pixels: the overlay projects them
 * through the chart's own materialized scales, which is what lets the same grid
 * serve a time axis and a band axis.
 */
export function extractHeatmapGrid(marks: readonly MarkWithDataTable[]): HeatmapColumn[] | null {
  const byX = new Map<string, HeatmapColumn>();

  for (const { mark, table } of marks) {
    const { type, value } = fromExternalVariant(mark);
    if (!GRID_MARK_TYPES.has(type as ElementMarkType)) {
      continue;
    }
    const opts = value as Record<string, unknown>;
    const xCol = typeof opts.x === 'string' ? opts.x : undefined;
    const yCol = typeof opts.y === 'string' ? opts.y : undefined;
    const fillCol = typeof opts.fill === 'string' ? opts.fill : undefined;
    if (!xCol || !yCol || !fillCol) {
      continue;
    }

    // Read only the four channels this reads, not the whole table: a heatmap
    // over a wide fact table would otherwise decode every attribute column to
    // find x, y, fill and the bucket end.
    const xs = table.tryGetChild(xCol)?.toArray();
    const bands = table.tryGetChild(yCol)?.toArray();
    const measures = table.tryGetChild(fillCol)?.toArray();
    if (!xs || !bands || !measures) {
      continue;
    }
    const ends = table.tryGetChild(BUCKET_END)?.toArray();

    for (let i = 0; i < xs.length; i++) {
      const x = toAxisValue(xs[i]);
      const band = bands[i];
      if (x === null || band == null) {
        continue;
      }
      const key = String(x);
      let column = byX.get(key);
      if (!column) {
        column = { x, end: ends ? toNumberOrNull(ends[i]) : null, cells: new Map() };
        byX.set(key, column);
      }
      column.cells.set(String(band), toNumberOrNull(measures[i]));
    }
  }

  if (byX.size === 0) {
    return null;
  }
  return [...byX.values()].sort((a, b) =>
    typeof a.x === 'number' && typeof b.x === 'number' ? a.x - b.x : 0,
  );
}
