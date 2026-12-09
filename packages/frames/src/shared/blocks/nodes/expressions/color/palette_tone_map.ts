import type { BackgroundColor } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { CHART_PALETTES } from '@noemata/frames-schema/blocks/nodes/blocks/plot/chart_palettes.ts';
import type { TonePaletteName } from '@noemata/frames-schema/blocks/nodes/expressions/color/color_schema.ts';

/**
 * Chart-palette entry → `BackgroundColor` tone mapping. Each palette's entries
 * are transcribed from `packages/frames/src/shared/blocks/nodes/blocks/plot/
 * chart_palettes.ts` and the semantic aliases in
 * `packages/ui/src/chart_colors.ts` — where an entry already aliases a base
 * tone (`outcome.Ok → chart.success`) the mapping picks that tone verbatim, and
 * where an entry carries a chart-specific hue (`severity.fatal → #881337`, a
 * darker red than the base error tone) it collapses to the nearest tone that
 * a background tint can express (`error`). Palettes whose entries include
 * hues no tone approximates (`signal.metrics`, `cache.shared`, `cache.memory`)
 * are excluded from `TONE_PALETTES` entirely — they land when `BackgroundColor`
 * widens to accept a `{ css }` variant.
 */
export const PALETTE_TONE_MAP: {
  [P in TonePaletteName]: Record<(typeof CHART_PALETTES)[P][number], BackgroundColor>;
} = {
  outcome: {
    Unset: 'muted',
    Ok: 'success',
    Error: 'error',
  },
  severity: {
    fatal: 'error',
    error: 'error',
    warn: 'warning',
    info: 'info',
    debug: 'muted',
    trace: 'muted',
    unspecified: 'default',
  },
  http_status: {
    '1xx': 'muted',
    '2xx': 'success',
    '3xx': 'info',
    '4xx': 'warning',
    '5xx': 'error',
  },
  annotation_severity: {
    critical: 'error',
    warning: 'warning',
    ok: 'success',
    info: 'info',
    neutral: 'muted',
  },
};
