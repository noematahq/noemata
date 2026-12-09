import type {
  FieldFilterTarget,
  ScopedFieldFilterRequest,
} from '@noemata/frames-schema/blocks/field_filter.ts';
import type {
  PlotAxisScaleOptions,
  PlotFacetAxisScaleOptions,
  LoweredPlotScaleOptions,
} from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_scale.ts';
import type { ElementEmpty } from '../viz_empty_element.ts';
import type { ValueRange } from '../../../runtime/range_filter.ts';
import type { MarkWithDataTable } from '../plot/mark_with_data_table.ts';

/**
 * Input for `@element/plot` — the clean-room render element the `@block/plot`
 * reducer targets, rendered by `PlotComponent`. It receives the same lowered
 * marks (`MarkWithDataTable`) and positional scales as `@element/plot`, but its
 * component owns colour/legend as a first-class concern instead of recovering
 * them from the marks and patching the SVG. The colour/opacity/size scales gain
 * a richer shape as that surface lands; for now they mirror `@element/plot`.
 */
/** Where the component renders the colour legend, relative to the chart. */
export interface ElementPlotLegend {
  position?: 'top' | 'right' | 'bottom';
}

export interface ElementPlotInput {
  marks: MarkWithDataTable[];
  x?: PlotAxisScaleOptions;
  y?: PlotAxisScaleOptions;
  color?: LoweredPlotScaleOptions;
  opacity?: LoweredPlotScaleOptions;
  r?: LoweredPlotScaleOptions;
  /**
   * Facet bands — present iff a mark binds that channel, splitting the frame
   * into one subplot per value while every other scale stays shared. Presence,
   * not content, is what tells the component a facet axis needs room.
   */
  fx?: PlotFacetAxisScaleOptions;
  fy?: PlotFacetAxisScaleOptions;
  legend?: ElementPlotLegend;
  compact?: boolean;
  /** Lock x-unit : y-unit ratio; the chart derives its height (1 = square cells). */
  aspectRatio?: number;
  /**
   * Fixed px width for the plot's own box — for content-sized hosts (a table
   * spark cell) where measuring the container would be circular. Absent, the
   * plot fills its container.
   */
  width?: number;
  /**
   * Per-series colour pins (label → CSS colour) from labelled marks that
   * author a constant colour — a grey capacity rule, a red limit line. The
   * component overrides the captured categorical scale for these labels so
   * the series keeps its legend entry but renders the authored colour.
   */
  seriesColors?: Record<string, string>;
  children?: {
    /**
     * The block's empty state, present exactly when its result is empty — see
     * {@link ElementEmptyInput}, whose presence is the verdict. Render it in the
     * box the chart would have filled.
     */
    empty?: ElementEmpty;
  };
  /**
   * The categorical series (fill/stroke) column the legend can filter on, with
   * the view tables that carry it, when the marks agree on exactly one and it's
   * a filterable view column ({@link filterableViewColumn}). Present → the
   * legend shows filter / exclude actions that add `column = <label>`
   * predicates scoped to those tables; absent → only local isolate / hide.
   */
  seriesFilter?: FieldFilterTarget;
  /** Starts or cancels filter metadata when a legend menu opens or closes. */
  onFilterMenuOpenChange?: (open: boolean) => void;
  /** Filter scope is not resolved yet. */
  filtersPending?: boolean;
  /**
   * Toggles a `column = value` / `column != value` predicate in the surrounding
   * FilterContext (see {@link useFieldFilter}) — applying an already-active
   * predicate removes it. Present only inside a FilterContext; the legend menu
   * hides its filter/exclude actions when absent.
   */
  onToggleFilter?: (request: ScopedFieldFilterRequest) => void;
  /**
   * Labels ({@link fieldFilterLabel}) of the FilterContext's active filters, so
   * the legend can tell which of its items are filtered and label the action
   * "Remove filter" rather than "Filter to this value". Set iff
   * {@link onToggleFilter} is.
   */
  activeFilterLabels?: ReadonlySet<string>;
  /**
   * Commits a range brushed on an axis whose `brush` is the `filter` variant:
   * the render layer resolves the dragged pixels to a data-space
   * {@link ValueRange}, and the reducer turns it into a `FilterContext` range
   * predicate on the axis's declared field. One live filter per axis — a
   * re-brush replaces it. Present only inside a FilterContext; absent → an
   * axis's `filter` brush is inert.
   */
  onBrushFilter?: (axis: 'x' | 'y', range: ValueRange) => void;
}

export type ElementPlot = {
  '@element/plot': ElementPlotInput;
};
