import { CursorTooltip } from '../util/cursor_tooltip.tsx';
import { ChartTooltip, type ChartTooltipRow } from '../util/chart_tooltip.tsx';

export interface HierarchyTooltipProps {
  /** Cursor position in viewport (client) coordinates. */
  clientX: number;
  clientY: number;
  name: string;
  /**
   * Group names above `name`, outermost first. Rendered as a header line so a
   * nested cell reads as its full path (`model / effort`) rather than just its
   * innermost level. Empty for a single-level hierarchy.
   */
  path?: string[];
  /** Pre-formatted value string. */
  value: string;
  /** Share of the total (0–100), or `null` to omit. */
  percent: number | null;
  /** Swatch color for the hovered cell / wedge. */
  color: string;
  /** Optional extra line, e.g. a formatted color-column value. */
  detail?: string;
}

/**
 * Hover tooltip for the hierarchy renderers (treemap cells, sunburst / pie /
 * donut wedges). Renders the shared {@link ChartTooltip} as the hovered cell's
 * ancestor path over a single row — `swatch · name … value · %` — positioned
 * at the cursor via {@link CursorTooltip} (auto-flipping, escapes
 * `overflow: hidden`, no animation), matching the plot crosshair tooltip.
 */
export function HierarchyTooltip({
  clientX,
  clientY,
  name,
  path,
  value,
  percent,
  color,
  detail,
}: HierarchyTooltipProps) {
  const rows: ChartTooltipRow[] = [
    { key: name, value: percent !== null ? `${value} · ${percent.toFixed(1)}%` : value, color },
  ];
  if (detail !== undefined && detail !== '') {
    rows.push({ key: '', value: detail, muted: true });
  }

  return (
    <CursorTooltip clientX={clientX} clientY={clientY}>
      <ChartTooltip header={path?.length ? path.join(' / ') : undefined} rows={rows} />
    </CursorTooltip>
  );
}
