import type { BackgroundColor } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';

/**
 * Severity vocabulary of a detection event, shared with `@block/plot`'s
 * annotation severity so a plot annotation and a timeline event of the same
 * severity read the same tone. Color is the only encoding severity gets;
 * `neutral` is the calm default for events that carry no state (deploys,
 * config changes, recoveries).
 */
export type DetectionSeverity = 'critical' | 'warning' | 'ok' | 'info' | 'neutral';

/**
 * Severity → theme colour, via the shared `annotation_severity` chart palette
 * tokens (`var(--chakra-colors-chart-annotation_severity-<name>)`), so a
 * timeline marker and a plot annotation of the same severity render on
 * identical tones.
 */
export const DETECTION_SEVERITY_COLOR: Record<DetectionSeverity, string> = {
  critical: 'var(--chakra-colors-chart-annotation_severity-critical)',
  warning: 'var(--chakra-colors-chart-annotation_severity-warning)',
  ok: 'var(--chakra-colors-chart-annotation_severity-ok)',
  info: 'var(--chakra-colors-chart-annotation_severity-info)',
  neutral: 'var(--chakra-colors-chart-annotation_severity-neutral)',
};

/** The badge colour a severity takes: the alert badge on a record and the transition badge on a feed row. */
export const DETECTION_SEVERITY_BADGE_COLOR: Record<DetectionSeverity, BackgroundColor> = {
  critical: 'error',
  warning: 'warning',
  ok: 'success',
  info: 'info',
  neutral: 'muted',
};
