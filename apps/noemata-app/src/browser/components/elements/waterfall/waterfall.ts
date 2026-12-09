import type React from 'react';
import type {
  WaterfallEvent,
  WaterfallEventHeader,
} from '@noemata/frames/shared/blocks/nodes/blocks/waterfall/waterfall_element.ts';
import { getDateFormatter } from '@noemata/format/format_utils.ts';

/**
 * The clock every time in a waterfall reads on — axis ticks and the span
 * readout alike, so a tick and the span under it name the same instant. The
 * date is the trace's own and does not vary across its spans, so only the time
 * within it is shown; milliseconds are what separate two spans of a fast trace.
 */
export const formatWaterfallClock = getDateFormatter({ absolute: 'HH:mm:ss.SSS' });

/**
 * Indentation per tree level, in px. One step = one column; a row's toggle
 * sits in the column at its depth, and a parent's vertical guide runs down the
 * center of its own toggle column so children connect directly beneath it.
 */
export const TREE_STEP = 16;

/** Row height with the label alone. */
const ROW_HEIGHT = 28;

/**
 * Row height once any span carries a `subtitle`. Uniform across the
 * waterfall rather than per row: the virtualizer measures one size, and a
 * timeline whose rows changed height row-to-row would be unreadable. A span
 * whose subtitle is empty keeps the taller row with a blank second line.
 */
const ROW_HEIGHT_WITH_SUBTITLE = 44;

/** Resolve a header value to its structured form. */
export function resolveHeader(header: WaterfallEvent['header']): WaterfallEventHeader {
  if (header !== null && typeof header === 'object' && 'label' in header) {
    return header as WaterfallEventHeader;
  }
  return { label: header as React.ReactNode };
}

/** Whether any span carries a subtitle; the whole waterfall grows to two lines if one does. */
export function hasSubtitles(events: readonly WaterfallEvent[]): boolean {
  return events.some((event) => resolveHeader(event.header).subtitle !== undefined);
}

/** The uniform row height for a waterfall — see {@link ROW_HEIGHT_WITH_SUBTITLE}. */
export function rowHeightFor(twoLine: boolean): number {
  return twoLine ? ROW_HEIGHT_WITH_SUBTITLE : ROW_HEIGHT;
}

export interface WaterfallRowNormal {
  kind: 'normal';
  event: WaterfallEvent;
  depth: number;
  hasChildren: boolean;
}

export interface WaterfallRowCollapsed {
  kind: 'collapsed';
  /** Representative event (first in the collapsed group) */
  event: WaterfallEvent;
  /** All collapsed events */
  events: WaterfallEvent[];
  depth: number;
  hasChildren: boolean;
  /** Gaps between collapsed events (non-activity regions) */
  gaps: Array<{ start: number; end: number }>;
}

export type WaterfallRow = WaterfallRowNormal | WaterfallRowCollapsed;

export interface WaterfallTreeResult {
  rows: WaterfallRow[];
  minStart: number;
  maxEnd: number;
}

/** Extract a string label from a header for comparison/filtering. */
export function headerLabel(header: WaterfallEvent['header']): string {
  const resolved = resolveHeader(header);
  return typeof resolved.label === 'string' ? resolved.label : '';
}
