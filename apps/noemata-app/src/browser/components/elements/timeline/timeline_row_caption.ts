import type { TimelineItem } from '@noemata/frames/shared/blocks/nodes/blocks/timeline/timeline_element.ts';

/**
 * One-line feed-row caption: the before → after pair when the event carries
 * one, the detail otherwise, the time alone last.
 */
export function timelineRowCaption(item: TimelineItem, formatTime: (t: number) => string): string {
  const time = formatTime(item.t);
  if (item.before !== undefined && item.after !== undefined) {
    return `${time} · ${item.before} → ${item.after}`;
  }
  if (item.detail !== undefined) {
    return `${time} · ${item.detail}`;
  }
  return time;
}
