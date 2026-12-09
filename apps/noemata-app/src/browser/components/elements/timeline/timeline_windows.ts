import type { TimelineItem } from '@noemata/frames/shared/blocks/nodes/blocks/timeline/timeline_element.ts';

/** A window event's span on the domain, with an open end drawn to the domain edge. */
export interface TimelineWindowSpan {
  item: TimelineItem;
  start: number;
  end: number;
}

/** The spans of the window events that overlap the domain, in item order. */
export function timelineWindowSpans(
  items: readonly TimelineItem[],
  domain: { start: number; end: number },
): TimelineWindowSpan[] {
  const spans: TimelineWindowSpan[] = [];
  for (const item of items) {
    if (item.window === undefined) {
      continue;
    }
    const end = item.window.end ?? domain.end;
    if (item.t <= domain.end && end >= domain.start) {
      spans.push({ item, start: item.t, end });
    }
  }
  return spans;
}
