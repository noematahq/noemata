import type { Format } from '@noemata/format/format.ts';
import { getFormatter } from '@noemata/format/format_utils.ts';
import { barsAxisPlacement } from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_scale.ts';
import {
  isQuantitativeScaleType,
  isTemporalScaleType,
  type PlotAxisScaleOptions,
} from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_scale.ts';
import { sharedLabelPrefix, withoutLabelPrefix } from '../util/shared_label_prefix.ts';

/**
 * Adapt a `Format` to a Plot `tickFormat` function. Plot passes whatever
 * the scale produces — `number` for linear/log/sqrt, `Date` for utc/time,
 * `string` for band/ordinal — so we normalize to a `number` before handing
 * off to `getFormatter`. Strings that don't parse as numbers pass through
 * unchanged so categorical ticks don't render as `NaN`.
 */
export function buildTickFormat(format: Format): (value: unknown) => string {
  const fmt = getFormatter(format);
  return (value) => {
    if (value instanceof Date) {
      return fmt(value.getTime());
    }
    if (typeof value === 'number') {
      return fmt(value);
    }
    if (typeof value === 'string') {
      const n = Number(value);
      return Number.isFinite(n) ? fmt(n) : value;
    }
    if (value == null) {
      return '';
    }
    return String(value);
  };
}

/**
 * The tick format of an axis: its authored `format`, else a format that removes
 * the prefix its string categories share. Returns `null` for a numeric or time
 * scale without a `format`, and for values that aren't all strings or share no
 * prefix. `values` is called only for a scale that can hold string categories.
 */
export function axisTickFormat(
  scale: Pick<PlotAxisScaleOptions, 'format' | 'type'> | undefined,
  values: () => readonly unknown[],
): ((value: unknown) => string) | null {
  if (scale?.format) {
    return buildTickFormat(scale.format);
  }
  if (isTemporalScaleType(scale?.type) || isQuantitativeScaleType(scale?.type)) {
    return null;
  }
  const categories = values();
  if (!categories.every((value): value is string => typeof value === 'string')) {
    return null;
  }
  const prefix = sharedLabelPrefix(categories);
  if (prefix === '') {
    return null;
  }
  return (value) => (typeof value === 'string' ? withoutLabelPrefix(value, prefix) : String(value));
}

/**
 * Build the scale options object for `Plot.plot()` from our typed scale
 * options. `PlotAxisScaleOptions` is the widest of them, so the facet bands
 * (`fx`/`fy`) and the non-axis scales (`color`/`r`/`opacity`) — each a subset —
 * pass straight in; whatever a given scale leaves unset is simply not forwarded.
 */
export function buildScaleOptions(
  opts: PlotAxisScaleOptions | undefined,
): Record<string, unknown> | undefined {
  if (!opts) {
    return undefined;
  }
  const result: Record<string, unknown> = {};
  if (opts.label !== undefined) {
    result.label = opts.label;
  }
  if (opts.type !== undefined) {
    result.type = opts.type;
  }
  if (opts.domain !== undefined) {
    // A temporal domain arrives as epoch ms (the schema's number branch —
    // e.g. the aligned-time window pin); Plot's utc scale wants Dates.
    result.domain = isTemporalScaleType(opts.type)
      ? opts.domain.map((value) => (typeof value === 'number' ? new Date(value) : value))
      : opts.domain;
  }
  if (opts.ticks !== undefined) {
    result.ticks = opts.ticks;
  }
  // On a temporal scale `interval` is only a layout hint for the component's
  // `aspect_ratio` math (cell width in ms) — forwarding it would snap the axis to
  // weekly ticks and lose Plot's native month labels + year elision. On other
  // scales it's a real Plot interval (e.g. a tick per weekday row).
  if (opts.interval !== undefined && !isTemporalScaleType(opts.type)) {
    result.interval = opts.interval;
  }
  if (opts.range !== undefined) {
    result.range = opts.range;
  }
  if (opts.n !== undefined) {
    result.n = opts.n;
  }
  if (opts.scheme !== undefined) {
    result.scheme = opts.scheme;
  }
  if (opts.unknown !== undefined) {
    result.unknown = opts.unknown;
  }
  if (opts.legend !== undefined) {
    result.legend = opts.legend;
  }
  if (opts.zero !== undefined) {
    result.zero = opts.zero;
  }
  if (opts.nice !== undefined) {
    result.nice = opts.nice;
  }
  if (opts.percent !== undefined) {
    result.percent = opts.percent;
  }
  if (opts.grid !== undefined) {
    result.grid = opts.grid;
  }
  if (opts.reverse !== undefined) {
    result.reverse = opts.reverse;
  }
  // plot's `gap` is a band-scale padding (Plot's name for the inter-band spacing).
  if (opts.gap !== undefined) {
    result.padding = opts.gap;
  }
  // `false` hides the axis (Plot's `null`); a string anchors it (`'top'`/`'right'`/…);
  // `true` / unset leaves Plot's default side. An anchor on the bars is ours, not
  // a side Plot knows: the band's labels go on the marks (`bar_band_labels.ts`),
  // so no axis is drawn at the frame's edge.
  if (opts.axis === false || barsAxisPlacement(opts.axis) !== null) {
    result.axis = null;
  } else if (typeof opts.axis === 'string') {
    result.axis = opts.axis;
  }
  if (opts.format !== undefined) {
    result.tickFormat = buildTickFormat(opts.format);
  }
  return Object.keys(result).length > 0 ? result : undefined;
}
