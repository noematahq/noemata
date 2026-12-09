import type { PlotMarkType } from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_mark.ts';
import type { ElementMarkType } from '../plot/marks/mark.ts';

/**
 * Per-mark-type roles, shared by the query builder and the `@element/plot`
 * lowering so the two never drift.
 *
 * - `value` — the measure channel (the aggregated axis): `y` for `*_y`, `x` for
 *   `*_x`, `color` for `cell`. `dot` has none (raw rows). A value channel may be
 *   a list (several series).
 * - `domain` — the positional axis whose absence means "bucket by time": `x` for
 *   the `*_y` marks and `cell`, `y` for the `*_x` marks. `rule` and `dot` have
 *   none (a whole-window aggregate / raw points).
 * - `element` — the `@element/plot` mark type this lowers to.
 */
export interface PlotMarkMeta {
  value?: 'x' | 'y' | 'color';
  domain?: 'x' | 'y';
  element: ElementMarkType;
}

export const PLOT2_MARK_META: Record<PlotMarkType, PlotMarkMeta> = {
  line_y: { value: 'y', domain: 'x', element: 'lineY' },
  area_y: { value: 'y', domain: 'x', element: 'areaY' },
  bar_y: { value: 'y', domain: 'x', element: 'barY' },
  bar_x: { value: 'x', domain: 'y', element: 'barX' },
  rule_y: { value: 'y', element: 'ruleY' },
  rule_x: { value: 'x', element: 'ruleX' },
  dot: { element: 'dot' },
  cell: { value: 'color', domain: 'x', element: 'cell' },
  rect: { element: 'rect' },
};
