/**
 * The default categorical colour ramp (Observable 10), as design-system token
 * references. This is the frames-side half of `colors.chart.categorical.*` in
 * `packages/ui/src/chart_colors.ts`: the values live there so light/dark stays a
 * theme concern, and this file only names them. Mirrors
 * {@link import('@noemata/frames-schema/blocks/nodes/blocks/plot/chart_palettes.ts').chartPaletteEntryValue}
 * for the named semantic palettes.
 */

/** Number of distinct colours in the categorical ramp before it wraps. */
export const CATEGORICAL_COLOR_COUNT = 10;

/**
 * The CSS variable a categorical slot resolves to. `index` is a 0-based rank
 * (e.g. a value's position in a sorted domain); it wraps modulo
 * {@link CATEGORICAL_COLOR_COUNT}, so an 11th category reuses the first colour —
 * the same cycling Observable Plot does when a categorical domain outgrows its
 * scheme. The `1..10` suffix matches the token flattening
 * (`colors.chart.categorical.1` → `--chakra-colors-chart-categorical-1`).
 */
export function categoricalColorValue(index: number): string {
  return `var(--chakra-colors-chart-categorical-${(index % CATEGORICAL_COLOR_COUNT) + 1})`;
}
