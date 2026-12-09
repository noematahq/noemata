import {
  useCallback,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import type {
  TimelineItem,
  TimelineItemAriaHasPopup,
} from '@noemata/frames/shared/blocks/nodes/blocks/timeline/timeline_element.ts';
import { claimPeekClick } from '../util/stretched_link.ts';
import { RailAnchor } from './timeline_rail_anchor.tsx';
import { isRailLabel, type RailHoverTarget } from './timeline_rail_hover.ts';
import { RAIL_LINK_ATTR } from './timeline_rail_link_css.ts';
import { stepTimelineIndex } from './use_timeline_hover.ts';

/** Props and children for the hit band of a rail whose events are links. */
export interface RailLinks {
  bandProps: {
    role: 'group';
    'aria-label': string;
    tabIndex: number;
    cursor?: 'pointer';
    onFocus: (event: FocusEvent<HTMLElement>) => void;
    onBlur: (event: FocusEvent<HTMLElement>) => void;
    onClick?: (event: MouseEvent<HTMLElement>) => void;
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  };
  anchors: ReactNode;
}

/**
 * Builds link and peek behavior for the rail's hit band. Returns `null` when
 * the events have no links.
 *
 * The band mounts one anchor per visible event and keeps one tabbable anchor.
 * Arrow keys move focus to the previous or next event. The hovered or focused
 * event's anchor stretches over the band.
 *
 * When `onItemClick` is set, an unmodified click or Enter on an anchor opens
 * the triggerable; other activations follow the link. An event with an empty
 * link target has no anchor. Clicking that event opens its triggerable, and
 * the band handles its tab stop, Enter, and Space.
 */
export function useRailLinks({
  links,
  items,
  hovered,
  pick,
  onItemClick,
  ariaHasPopup,
  label,
}: {
  /** Anchors aligned with events by `item.index`, or `undefined` without links. */
  links: ReactNode[] | undefined;
  /** The visible events, sorted by time ascending. */
  items: readonly TimelineItem[];
  hovered: RailHoverTarget | null;
  pick: (target: RailHoverTarget | null) => void;
  onItemClick: ((item: TimelineItem) => void) | undefined;
  ariaHasPopup: TimelineItemAriaHasPopup | undefined;
  label: string;
}): RailLinks | null {
  // The event whose anchor, or the band standing in for it, holds focus.
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null);
  // The event that last held focus. Its anchor stays the tab stop after blur.
  const [rovingIndex, setRovingIndex] = useState<number | null>(null);
  // Whether the tab-stop event rendered an anchor. The band is the tab stop
  // while it has none.
  const [tabStopAnchored, setTabStopAnchored] = useState(false);
  const onTabStopAnchor = useCallback(
    (anchor: HTMLAnchorElement | null) => setTabStopAnchored(anchor !== null),
    [],
  );

  if (links === undefined) {
    return null;
  }

  const hoveredItem = hovered !== null && !isRailLabel(hovered) ? hovered : null;
  const activeIndex = hoveredItem?.index ?? focusedIndex;
  const tabStopIndex = items.some((item) => item.index === rovingIndex)
    ? rovingIndex
    : (items[0]?.index ?? null);

  const itemAt = (target: EventTarget | null): TimelineItem | null => {
    const wrapper = target instanceof Element ? target.closest(`[${RAIL_LINK_ATTR}]`) : null;
    const index = wrapper === null ? null : Number(wrapper.getAttribute(RAIL_LINK_ATTR));
    return items.find((item) => item.index === index) ?? null;
  };
  const markFocused = (item: TimelineItem) => {
    setFocusedIndex(item.index);
    setRovingIndex(item.index);
    pick(item);
  };

  return {
    bandProps: {
      role: 'group',
      'aria-label': label,
      tabIndex: tabStopAnchored ? -1 : 0,
      ...(activeIndex !== null && { cursor: 'pointer' as const }),
      onFocus: (event) => {
        const item = itemAt(event.target);
        if (item !== null) {
          markFocused(item);
        }
      },
      onBlur: (event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setFocusedIndex(null);
          pick(null);
        }
      },
      ...(onItemClick !== undefined && {
        onClick: (event: MouseEvent<HTMLElement>) => {
          const anchored = itemAt(event.target);
          if (anchored !== null) {
            if (claimPeekClick(event)) {
              onItemClick(anchored);
            }
          } else if (hoveredItem !== null) {
            onItemClick(hoveredItem);
          }
        },
      }),
      onKeyDown: (event) => {
        const band = event.currentTarget;
        if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
          event.preventDefault();
          if (items.length === 0) {
            return;
          }
          const current = items.findIndex(
            (item) => item.index === (focusedIndex ?? hoveredItem?.index),
          );
          const next = items[stepTimelineIndex(items.length, current, event.key)];
          markFocused(next);
          const anchor = band.querySelector<HTMLElement>(`[${RAIL_LINK_ATTR}="${next.index}"] a`);
          (anchor ?? band).focus();
        } else if (event.key === 'Escape') {
          pick(null);
        } else if (event.key === 'Enter' || event.key === ' ') {
          const anchor = event.target instanceof Element ? event.target.closest('a') : null;
          if (anchor === null) {
            // The band holds focus for an event without an anchor.
            event.preventDefault();
            const focused = items.find((item) => item.index === focusedIndex);
            if (focused !== undefined) {
              onItemClick?.(focused);
            }
          } else if (event.key === ' ') {
            // Enter on an anchor is a native click; Space is not.
            event.preventDefault();
            anchor.click();
          }
        }
      },
    },
    anchors: items.map((item) => (
      <RailAnchor
        key={item.index}
        index={item.index}
        active={item.index === activeIndex}
        tabStop={item.index === tabStopIndex}
        ariaHasPopup={onItemClick === undefined ? undefined : ariaHasPopup}
        onTabStopAnchor={onTabStopAnchor}
      >
        {links[item.index]}
      </RailAnchor>
    )),
  };
}
