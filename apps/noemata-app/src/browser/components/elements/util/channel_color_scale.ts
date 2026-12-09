import type { ColorChannelKind } from '@noemata/frames/shared/blocks/nodes/blocks/color_scale/color_channel_kind.ts';
import type { ResolvedHierarchyColorScale } from '@noemata/frames-schema/blocks/nodes/blocks/hierarchy/hierarchy_color_scale.ts';
import type { Format } from '@noemata/format/format.ts';
import { getFormatter } from '@noemata/format/format_utils.ts';
import type { ColorMode } from '../../../ui/color_mode/color_mode_constants.ts';
import { CONTINUOUS_DEFAULT_SCHEME, makeColorScaleApply } from '../plot/apply_color_scale.ts';
import type { LegendEntry } from './legend_strip.tsx';
import { withoutSharedLabelPrefix } from './shared_label_prefix.ts';

/**
 * Returns one swatch per domain value, in domain order. Entry text omits any
 * prefix shared by every value.
 */
export function categoricalLegend(
  domain: readonly (number | string)[],
  apply: (value: unknown) => string | null,
  fallback: string,
): LegendEntry[] {
  const labels = domain.map(String);
  const texts = withoutSharedLabelPrefix(labels);
  return labels.map((label, index) => ({
    label,
    text: texts[index]!,
    color: apply(domain[index]) ?? fallback,
  }));
}

/**
 * Labeled bins for an authored `threshold` domain — the legend a chart coloured
 * by absolute thresholds needs. A plain continuous ramp has no bins to
 * enumerate and gets none; so does a domain the author spelled with
 * non-numeric bounds, which isn't a threshold domain at all.
 */
function thresholdLegend(
  scale: ResolvedHierarchyColorScale | undefined,
  apply: (value: unknown) => string | null,
  format: Format | undefined,
  fallback: string,
): LegendEntry[] {
  const domain = scale?.domain;
  if (scale?.type !== 'threshold' || domain === undefined || domain.length === 0) {
    return [];
  }
  const bounds = domain.filter((entry): entry is number => typeof entry === 'number');
  if (bounds.length !== domain.length) {
    return [];
  }
  const fmt = getFormatter(format ?? { number: { compact: true, decimals: 2 } });
  const representatives = [
    bounds[0] - 1,
    ...bounds.slice(1).map((bound, i) => (bounds[i] + bound) / 2),
    bounds[bounds.length - 1] + 1,
  ];
  const labels = [
    `< ${fmt(bounds[0])}`,
    ...bounds.slice(1).map((bound, i) => `${fmt(bounds[i])}–${fmt(bound)}`),
    `≥ ${fmt(bounds[bounds.length - 1])}`,
  ];
  return labels.map((label, i) => ({
    label,
    text: label,
    color: apply(representatives[i]) ?? fallback,
  }));
}

/** A channel's readings resolved to colours, plus the swatches that key them. */
export interface ChannelColorScale {
  /** `null` when the value is absent or the scale has no colour for it. */
  apply: (value: unknown) => string | null;
  legend: LegendEntry[];
}

export interface BuildChannelColorScaleOptions {
  /** The channel's readings, in any order; only their extent and distinctness matter. */
  readings: readonly unknown[];
  /** Whether the readings ramp or are assigned individually. */
  kind: ColorChannelKind;
  /** The authored scale, already resolved against any frame-shared assignment. */
  scale: ResolvedHierarchyColorScale | undefined;
  /** Formats threshold-bin legend labels. */
  format: Format | undefined;
  /** Legend swatch colour for a domain value the scale doesn't cover. */
  fallback: string;
  colorMode: ColorMode;
}

/**
 * Resolve a colour channel to a `value → colour` lookup and its legend — the
 * rule every chart family shares, so the defaults (`linear` over the readings'
 * extent with {@link CONTINUOUS_DEFAULT_SCHEME}, `categorical` over the distinct
 * values) and the miss policy live in one place.
 *
 * The `null` miss is deliberate: each family draws its own fallback — a muted
 * cell, the waterfall's neutral bar — so the choice stays with the caller.
 */
export function buildChannelColorScale({
  readings,
  kind,
  scale,
  format,
  fallback,
  colorMode,
}: BuildChannelColorScaleOptions): ChannelColorScale {
  if (kind === 'numeric') {
    let min = Infinity;
    let max = -Infinity;
    for (const raw of readings) {
      const value = typeof raw === 'bigint' ? Number(raw) : raw;
      if (typeof value === 'number' && Number.isFinite(value)) {
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
    }
    const type = scale?.type ?? 'linear';
    const domain = scale?.domain ?? (min <= max ? [min, max] : [0, 1]);
    const apply = makeApply({ type, domain, scheme: CONTINUOUS_DEFAULT_SCHEME }, scale, colorMode);
    // A plain ramp has no discrete entries to list; authored bins do.
    return { apply, legend: thresholdLegend(scale, apply, format, fallback) };
  }

  // Raw readings, not stringified: the scale is applied to the raw value too,
  // and an ordinal domain matches by identity.
  const distinct = [
    ...new Set(readings.filter((value) => value !== null && value !== undefined)),
  ] as (number | string)[];
  const domain = scale?.domain ?? distinct;
  const apply = makeApply({ type: scale?.type ?? 'categorical', domain }, scale, colorMode);
  return { apply, legend: categoricalLegend(domain, apply, fallback) };
}

/** {@link makeColorScaleApply} narrowed to the shared miss policy: `null`. */
export function makeApply(
  defaults: Record<string, unknown>,
  override: ResolvedHierarchyColorScale | undefined,
  colorMode: ColorMode,
): (value: unknown) => string | null {
  const apply = makeColorScaleApply(defaults, override, colorMode);
  return (value) => {
    if (value === null || value === undefined) {
      return null;
    }
    const resolved = apply(value);
    return !resolved || resolved === 'transparent' ? null : resolved;
  };
}
