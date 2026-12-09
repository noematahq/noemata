import { DETECTION_SEVERITY_COLOR } from '@noemata/frames/shared/blocks/nodes/blocks/detection_severity.ts';
import type { TimelineSeverity } from '@noemata/frames/shared/blocks/nodes/blocks/timeline/timeline_element.ts';
import { translucent } from '../plot/plot_colors.ts';

/**
 * The shared detection severity → chart-tone table, so a timeline event and a
 * plot change annotation of the same severity read the same color.
 */
export const TIMELINE_SEVERITY_COLOR: Record<TimelineSeverity, string> = DETECTION_SEVERITY_COLOR;

/** A washed version of the severity tone, for window tints and status bands. */
export function timelineSeverityTint(severity: TimelineSeverity, percent: number): string {
  return translucent(TIMELINE_SEVERITY_COLOR[severity], percent);
}
