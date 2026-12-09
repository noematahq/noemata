import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { PanelProps } from '@noemata/frames-schema/blocks/nodes/blocks/panel/panel_props.ts';
import type { Columns } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { omitPanelProps } from '@noemata/frames-schema/blocks/nodes/blocks/panel/panel_props.ts';
import type { VizEmpty } from '@noemata/frames-schema/blocks/nodes/blocks/viz_empty.ts';
import type { PlotAnnotation } from '@noemata/frames-schema/blocks/nodes/blocks/plot/annotation/annotation_schema.ts';
import type {
  PlotCalendarMark,
  PlotMarkData,
  PlotScalelessMark,
} from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_mark.ts';
import type { PlotScales } from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_scale.ts';
import type { BlockPlotInput } from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_schema.ts';

/** Default number of auto-derived colour buckets for a `calendar` week grid. */
const CALENDAR_COLOR_BUCKETS = 5;

/** Default px gutter between calendar cells. */
const CALENDAR_GAP_PX = 2;

/** Corner rounding for calendar cells (the GitHub-style look); plain cells stay square. */
const CALENDAR_BORDER_RADIUS_PX = 2;

export interface NormalizedPlot {
  /** Every mark as a scaleless mark, with the shared data block merged in. */
  marks: PlotScalelessMark[];
  /** The plot's scales: a single mark's own scales, or a `multi`'s shared set. */
  scales?: PlotScales;
  /** Whole-plot flag: render as a compact sparkline. */
  compact?: boolean;
  /** Whole-plot flag: lock the x-unit : y-unit ratio (`1` = square cells). */
  aspectRatio?: number;
  /** Fixed width of the plot's box, as a column count. */
  contentWidth?: Columns;
  /** Whole-plot authored empty state (message + optional CTA block). */
  empty?: VizEmpty;
  /**
   * External overlays drawn atop the plot's coordinate system. Authored at the
   * whole-plot position (single mark or `multi`); a `calendar` accepts the
   * field syntactically but does not render annotations (no continuous time
   * axis to overlay), so this path drops them.
   */
  annotations?: PlotAnnotation[];
}

/**
 * Flattens `@block/plot` input to a uniform mark list + scales + the whole-plot
 * options ({@link PlotOptions}).
 *
 * - A single mark carries its own `scales` inline; they're lifted out so the
 *   mark matches the scaleless shape the lowering expects.
 * - A `multi` shares a data block (`from` / `where` / `order_by` / `limit`) and
 *   one set of scales; the data block is merged into each mark as a default
 *   (a mark's own field always wins).
 * - `compact` / `aspect_ratio` are authored at the whole-plot position (the
 *   single mark, the `multi`, or the `calendar`), never on a `multi` layer, so
 *   they're surfaced here rather than read back off individual marks.
 */
export function normalizePlotInput(input: BlockPlotInput): NormalizedPlot {
  if ('multi' in input) {
    // The panel props, `empty` and `id` are whole-plot fields, not part of the
    // shared data block — drop them here or `mergeMarkData` would spread them
    // onto every mark.
    const {
      scales,
      marks,
      compact,
      aspect_ratio,
      content_width,
      empty,
      annotations,
      id: _id,
      ...data
    } = omitPanelProps(input.multi);
    // A single-mark plot's schema allows `annotations` on the mark itself; when
    // that mark ends up inside a `multi`, its annotations still need to reach
    // the reducer. Pull them off each mark and merge with the multi's own list.
    const collectedAnnotations: PlotAnnotation[] = annotations ? [...annotations] : [];
    const cleanedMarks = marks.map((mark) => {
      const { type, value } = fromExternalVariant(mark);
      const { annotations: markAnnotations, ...rest } = value as Record<string, unknown> & {
        annotations?: PlotAnnotation[];
      };
      if (markAnnotations !== undefined) {
        collectedAnnotations.push(...markAnnotations);
      }
      return mergeMarkData({ [type]: rest } as unknown as PlotScalelessMark, data);
    });
    return {
      scales,
      marks: cleanedMarks,
      compact,
      aspectRatio: aspect_ratio,
      contentWidth: content_width,
      empty,
      annotations: collectedAnnotations.length > 0 ? collectedAnnotations : undefined,
    };
  }

  if ('calendar' in input) {
    return expandCalendar(input.calendar);
  }

  // `scales` is lifted out so the mark matches the scaleless shape the lowering
  // expects; `id` is read structurally by the engine, so it isn't a channel
  // either. The whole-plot options (including `empty`) are surfaced rather than
  // left on the mark.
  const { type, value } = fromExternalVariant(input);
  const {
    scales,
    id: _id,
    compact,
    aspect_ratio,
    content_width,
    empty,
    annotations,
    ...rest
  } = value as PanelProps & {
    scales?: PlotScales;
    id?: unknown;
    compact?: boolean;
    aspect_ratio?: number;
    content_width?: Columns;
    empty?: VizEmpty;
    annotations?: PlotAnnotation[];
  } & Record<string, unknown>;
  const channels = omitPanelProps(rest);
  // The tag is computed, so the literal is an index signature TS won't narrow to
  // a specific scaleless-mark variant; `type` guarantees a valid tag.
  return {
    scales,
    marks: [{ [type]: channels } as unknown as PlotScalelessMark],
    compact,
    aspectRatio: aspect_ratio,
    contentWidth: content_width,
    empty,
    annotations,
  };
}

/**
 * Expand a `calendar` mark to a `cell` heatmap over date buckets. The bucketed
 * `x` (column) / `y` (row) slot in as-is; the calendar supplies the defaults a
 * GitHub-style grid wants — including the rounded cell corners a plain `cell`
 * heatmap doesn't get — then the author overrides any via `scales`.
 *
 * The gutter is a px `inset` on the cell (half the `cell_gap` on each side) rather
 * than band padding, so it stays uniform on both axes whatever the cell shape —
 * the bands abut (band `gap: 0`) and the inset alone separates them.
 *
 * Both grids bin the colour into swatches derived from the data (a `quantile`
 * scale — no hand-picked boundaries) and fill their container; set
 * `aspect_ratio: 1` to square the cells (the chart then derives its height from
 * its width). They differ only in axis layout: the `week` grid (contribution
 * calendar) hides the week x and labels the weekday rows down y; the `day` grid
 * (punch card) labels the weekday columns across x and leaves the hour rows y.
 */
function expandCalendar(calendar: PlotCalendarMark['calendar']): NormalizedPlot {
  const {
    x,
    y,
    color,
    interval,
    cell_gap,
    compact,
    aspect_ratio,
    content_width,
    empty,
    scales,
    id: _id,
    ...rest
  } = omitPanelProps(calendar);
  const isDayGrid = interval === 'day';
  const inset = (cell_gap ?? CALENDAR_GAP_PX) / 2;

  const cell = { ...rest, x, y, color, inset, border_radius: CALENDAR_BORDER_RADIUS_PX };

  // The bucket count rides inside `type`, so an author who overrides the family
  // replaces the count with it rather than leaving a stale one behind.
  //
  const colorScale = {
    type: { quantile: { n: CALENDAR_COLOR_BUCKETS } },
    scheme: 'blues',
    ...scales?.color,
  };
  const mergedScales: PlotScales = isDayGrid
    ? {
        x: { gap: 0, format: { day: 'short' }, ...scales?.x },
        y: { gap: 0, ...scales?.y },
        color: colorScale,
      }
    : {
        x: { gap: 0, axis: false, ...scales?.x },
        y: { gap: 0, format: { day: 'narrow' }, ...scales?.y },
        color: colorScale,
      };

  return {
    scales: mergedScales,
    marks: [{ cell } as unknown as PlotScalelessMark],
    compact,
    aspectRatio: aspect_ratio,
    contentWidth: content_width,
    empty,
  };
}

/** Fill a mark's missing data-block fields from the shared defaults (the mark's own field wins). */
function mergeMarkData(mark: PlotScalelessMark, data: PlotMarkData): PlotScalelessMark {
  const { type, value } = fromExternalVariant(mark);
  // The tag is computed, so the literal is an index signature TS won't narrow
  // to a specific scaleless-mark variant; `type` guarantees a valid tag.
  return { [type]: { ...data, ...value } } as unknown as PlotScalelessMark;
}
