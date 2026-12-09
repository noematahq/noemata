import type { ChartTooltipRow } from '../util/chart_tooltip.tsx';
import type { BarHit } from './bar_hit_test.ts';
import { selectTooltipRows, type TooltipCandidateRow } from './plot_tooltip_rows.ts';

/** What a bar's readout needs beyond the hit itself. */
export interface BarTooltipContext {
  /** Formats a value through the value axis's own `format` — as its ticks read. */
  formatValue: (value: number) => string;
  /** The colour Plot's materialized scale gives a `fill` category, when there is one. */
  applyColor?: (category: unknown) => string | undefined;
  /** Row label for a bar with no colour column — the value axis's title. */
  valueLabel: string;
  /** Maximum segment rows shown, as the crosshair scope's `top_n` sets it. */
  topN: number;
}

export interface BarTooltipReadout {
  header: string;
  rows: ChartTooltipRow[];
  footer?: string;
}

/**
 * The readout for a hovered bar: **the whole band**, one row per stack segment,
 * with the segment under the pointer emphasized and the band's total in the
 * footer.
 *
 * Reading the band rather than only the hovered segment is what the band labels
 * (`bar_band_labels.ts`) and the heatmap crosshair already do — a bar is read
 * against its neighbours, and a stack's composition is the interesting part. The
 * pointer still singles out one segment, so nothing is lost by showing the rest.
 * A plain (unstacked) bar has one segment, so it reads as a single row and needs
 * no total.
 */
export function barTooltipReadout(hit: BarHit, context: BarTooltipContext): BarTooltipReadout {
  const { band, mark, segment } = hit;
  const colored = mark.fillColumn !== null;

  if (!colored || band.segments.length === 1) {
    const only = band.segments[0];
    const color = colored ? context.applyColor?.(only.fill) : (mark.constantFill ?? undefined);
    // The one category names the row — unless it *is* the band (a bar coloured
    // by its own y, the usual way to give a top-list distinct bars), where the
    // header already says it and the value axis's name is what's missing.
    const category = colored ? String(only.fill) : null;
    return {
      header: band.text,
      rows: [
        {
          key: category === null || category === band.text ? context.valueLabel : category,
          value: context.formatValue(band.total),
          ...(color !== undefined && { color }),
        },
      ],
    };
  }

  const candidates: TooltipCandidateRow[] = band.segments.map((entry) => ({
    key: String(entry.fill),
    label: String(entry.fill),
    position: entry.start,
    value: entry.value,
    hovered: entry === segment,
  }));
  const { shown, hidden } = selectTooltipRows(candidates, context.topN);
  const footer = [
    `Total ${context.formatValue(band.total)}`,
    ...(hidden > 0 ? [`+${hidden} more`] : []),
  ].join(' · ');

  return {
    header: band.text,
    footer,
    rows: shown.map((row): ChartTooltipRow => {
      const color = context.applyColor?.(row.key);
      return {
        key: row.label,
        id: row.key,
        value: context.formatValue(row.value ?? 0),
        ...(color !== undefined && { color }),
        emphasized: row.hovered,
      };
    }),
  };
}
