import { useCallback, useEffect, useMemo, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, RefObject } from 'react';
import type {
  TimelineItem,
  TimelineLabel,
} from '@noemata/frames/shared/blocks/nodes/blocks/timeline/timeline_element.ts';
import { labelZoneBounds, type RailLabelLayout } from './timeline_rail_layout.ts';
import type { TimelineWindowSpan } from './timeline_windows.ts';
import {
  timelinePositionPct,
  useTimelineHover,
  type TimelineHoverBind,
  type TimelineHoverRange,
} from './use_timeline_hover.ts';

/** Half-height of the client-space marker rectangle passed to the tooltip. */
const MARKER_RADIUS = 6;

/** Client-space rect the portal tooltip anchors to (viewport coordinates). */
interface RailHoverAnchor {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** What the rail can hover: an event on the marker band, or a caption. */
export type RailHoverTarget = TimelineItem | TimelineLabel;

/** Whether a hover target is a caption rather than an event. */
export function isRailLabel(target: RailHoverTarget): target is TimelineLabel {
  return 'events' in target;
}

export interface RailHover {
  /** The currently hovered event or caption, or `null`. */
  hovered: RailHoverTarget | null;
  /** Directly pick a target — used by captions catching hover on themselves. */
  pick: (target: RailHoverTarget | null) => void;
  /** Handlers to spread on the strip's pointer hitzone. */
  bindHitzone: TimelineHoverBind;
  /** Portal tooltip anchor, in viewport coordinates, or `null` when nothing hovered. */
  anchor: RailHoverAnchor | null;
  /** Recompute the strip origin — call from a label's `onMouseEnter`. */
  captureOrigin: () => void;
  /** Drop the hover and its anchor — call from a label's `onMouseLeave`. */
  release: () => void;
}

/**
 * The rail's hover surface: nearest-pick over the hitzone, plus the strip's
 * viewport origin captured on move so a portal tooltip (`position: fixed`) can
 * anchor to the strip without reading the ref during render. The anchor rect
 * stretches to the whole label zone so a flip-above tooltip clears every
 * label, not just the one at the hovered event. A scroll makes the fixed-
 * position tooltip stale, so any scroll drops the hover.
 */
export function useRailHover({
  visibleItems,
  windowSpans,
  domain,
  layout,
  railY,
  width,
  stripRef,
}: {
  visibleItems: readonly TimelineItem[];
  /** Window spans that pick their event when no marker is within reach. */
  windowSpans: readonly TimelineWindowSpan[];
  domain: { start: number; end: number };
  layout: RailLabelLayout;
  railY: number;
  width: number;
  stripRef: RefObject<HTMLDivElement | null>;
}): RailHover {
  const { hovered, bind, pick, clear } = useTimelineHover<RailHoverTarget>(domain);
  const [origin, setOrigin] = useState<{ left: number; top: number } | null>(null);

  const captureOrigin = useCallback(() => {
    const node = stripRef.current;
    if (node === null) {
      return;
    }
    const rect = node.getBoundingClientRect();
    setOrigin((prev) =>
      prev !== null && prev.left === rect.left && prev.top === rect.top
        ? prev
        : { left: rect.left, top: rect.top },
    );
  }, [stripRef]);

  // A resized items table can drop the hovered target; clear so a stale
  // reading can't keep an outdated tooltip up.
  useEffect(() => clear(), [visibleItems, clear]);

  // The fixed-position tooltip can't follow scroll; drop the hover instead.
  useEffect(() => {
    if (hovered === null) {
      return;
    }
    const onScroll = () => {
      clear();
      setOrigin(null);
    };
    window.addEventListener('scroll', onScroll, true);
    return () => window.removeEventListener('scroll', onScroll, true);
  }, [hovered, clear]);

  const release = useCallback(() => {
    clear();
    setOrigin(null);
  }, [clear]);

  const raw = useMemo(
    () =>
      bind(
        visibleItems,
        windowSpans.map(({ item, start, end }): TimelineHoverRange<RailHoverTarget> => ({
          target: item,
          start,
          end,
        })),
      ),
    [bind, visibleItems, windowSpans],
  );
  const bindHitzone = useMemo(
    (): TimelineHoverBind => ({
      onMouseMove: (event: ReactMouseEvent<HTMLElement>) => {
        raw.onMouseMove(event);
        captureOrigin();
      },
      onMouseLeave: release,
    }),
    [raw, captureOrigin, release],
  );

  const anchor = useMemo((): RailHoverAnchor | null => {
    if (hovered === null || origin === null) {
      return null;
    }
    // A window event's marker can lie before the domain; anchor at the edge.
    const pct = Math.min(Math.max(timelinePositionPct(domain, hovered.t), 0), 100);
    const cx = origin.left + (pct / 100) * width;
    const cy = origin.top + railY;
    const zone = labelZoneBounds(layout, railY);
    return {
      left: cx - MARKER_RADIUS,
      right: cx + MARKER_RADIUS,
      top: zone.above === null ? cy - MARKER_RADIUS : origin.top + zone.above,
      bottom: zone.below === null ? cy + MARKER_RADIUS : origin.top + zone.below,
    };
  }, [hovered, origin, domain, width, railY, layout]);

  return { hovered, pick, bindHitzone, anchor, captureOrigin, release };
}
