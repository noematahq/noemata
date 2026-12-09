import type { ColorChannelKind } from '@noemata/frames/shared/blocks/nodes/blocks/color_scale/color_channel_kind.ts';
import type { ResolvedHierarchyColorScale } from '@noemata/frames-schema/blocks/nodes/blocks/hierarchy/hierarchy_color_scale.ts';
import type { WaffleCell } from '@noemata/frames/shared/blocks/nodes/blocks/waffle/waffle_element.ts';
import type { Format } from '@noemata/format/format.ts';
import type { ColorMode } from '../../../ui/color_mode/color_mode_constants.ts';
import {
  buildChannelColorScale,
  categoricalLegend,
  makeApply,
} from '../util/channel_color_scale.ts';
import type { LegendEntry } from '../util/legend_strip.tsx';

/** Fill for cells with no colour value — distinct from the fill track (`bg.muted`). */
export const WAFFLE_MUTED_FILL = 'var(--chakra-colors-bg-muted)';

/** The resolved colour channel: value → colour, plus its legend entries. */
export interface WaffleColor {
  /** `null` means the muted path (no value). */
  resolve: (value: unknown) => string | null;
  legend: LegendEntry[];
}

export interface BuildWaffleColorOptions {
  cells: readonly WaffleCell[];
  /** Named group labels in render order — the colour-by-group fallback. */
  groupNames: string[];
  hasColumn: boolean;
  kind: ColorChannelKind;
  scale: ResolvedHierarchyColorScale | undefined;
  /** Formats threshold-bin legend labels. */
  format: Format | undefined;
  colorMode: ColorMode;
}

/**
 * Build the waffle's colour resolver — the flat-values sibling of the
 * hierarchy charts' `buildColorContext`, keyed on channel values instead of
 * tree nodes. A `color` column goes through the shared channel scale; without
 * one the waffle colours by group, which is its own rule (a constant hue when
 * ungrouped, and then nothing worth a legend).
 */
export function buildWaffleColor(options: BuildWaffleColorOptions): WaffleColor {
  const { cells, groupNames, hasColumn, kind, scale, format, colorMode } = options;

  if (hasColumn) {
    const { apply, legend } = buildChannelColorScale({
      readings: cells.map((cell) => cell.colorValue),
      kind,
      scale,
      format,
      fallback: WAFFLE_MUTED_FILL,
      colorMode,
    });
    return { resolve: apply, legend };
  }

  const domain = scale?.domain ?? (groupNames.length > 0 ? groupNames : ['']);
  const apply = makeApply({ type: 'categorical', domain }, scale, colorMode);
  return {
    resolve: (value) => apply(value ?? ''),
    legend: groupNames.length > 0 ? categoricalLegend(domain, apply, WAFFLE_MUTED_FILL) : [],
  };
}
