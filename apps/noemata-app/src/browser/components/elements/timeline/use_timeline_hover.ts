import { useCallback, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';
import type { TimelineItemAriaHasPopup } from '@noemata/frames/shared/blocks/nodes/blocks/timeline/timeline_element.ts';

export interface TimelineHoverBind {
  onMouseMove: (event: MouseEvent<HTMLElement>) => void;
  onMouseLeave: () => void;
}

/** How close (px) the pointer must be to a target for it to count as hovered. */
const HOVER_THRESHOLD_PX = 28;

/** A span on the domain that picks `target` when the pointer is inside it and no moment is near. */
export interface TimelineHoverRange<T> {
  target: T;
  start: number;
  end: number;
}

/**
 * Nearest-pick hover over moments on a time domain: one listener on the strip
 * container instead of per-marker hit targets, so overlapping markers stay
 * hoverable and there are no dead zones between them. When no moment is
 * within reach, the narrowest range containing the pointer picks its target.
 * The state update is skipped when the picked target is unchanged, so
 * mousemove re-renders only on a change.
 *
 * One hook instance per layout: `bind` can be spread onto several zones (the
 * event lane, each band) with that zone's own targets, and the single
 * `hovered` value keeps one card up at a time. The state holds the target by
 * identity, so a layout whose data refreshed must `clear` it — a stale target
 * would otherwise keep an outdated card up and activate against the wrong row.
 */
export function useTimelineHover<T extends { t: number }>(domain: { start: number; end: number }) {
  const [hovered, setHovered] = useState<T | null>(null);
  const pick = useCallback((target: T | null) => setHovered(target), []);
  const clear = useCallback(() => setHovered(null), []);
  const bind = useCallback(
    (targets: readonly T[], ranges: readonly TimelineHoverRange<T>[] = []): TimelineHoverBind => ({
      onMouseMove: (mouse) => {
        const rect = mouse.currentTarget.getBoundingClientRect();
        const span = domain.end - domain.start;
        const t = domain.start + ((mouse.clientX - rect.left) / rect.width) * span;
        let nearest: T | null = null;
        for (const target of targets) {
          if (nearest === null || Math.abs(target.t - t) < Math.abs(nearest.t - t)) {
            nearest = target;
          }
        }
        const thresholdT = (HOVER_THRESHOLD_PX / rect.width) * span;
        let next = nearest !== null && Math.abs(nearest.t - t) <= thresholdT ? nearest : null;
        if (next === null) {
          let narrowest: TimelineHoverRange<T> | null = null;
          for (const range of ranges) {
            if (
              t >= range.start &&
              t <= range.end &&
              (narrowest === null || range.end - range.start < narrowest.end - narrowest.start)
            ) {
              narrowest = range;
            }
          }
          next = narrowest?.target ?? null;
        }
        setHovered((previous) => (previous === next ? previous : next));
      },
      onMouseLeave: () => setHovered(null),
    }),
    [domain.start, domain.end],
  );
  return { hovered, bind, pick, clear };
}

/** The DOM props {@link timelineStripActivation} puts on a clickable strip. */
export interface TimelineStripActivationProps {
  tabIndex?: number;
  role?: 'button';
  'aria-haspopup'?: TimelineItemAriaHasPopup;
  'aria-label'?: string;
  cursor?: 'pointer';
  onClick?: () => void;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
}

/**
 * Activation props for a wide strip with a `click` contract, stated once for
 * every layout: a click lands on the hovered target, and the strip is a
 * focusable button the keyboard can operate — arrow keys step the hover
 * through the targets (raising the same marker and card the pointer would),
 * Enter/Space activates it, Escape clears it. Without `activate` the strip
 * stays a plain hover surface.
 */
export function timelineStripActivation<T extends { t: number }>({
  targets,
  hovered,
  pick,
  activate,
  ariaHasPopup,
  label,
}: {
  /** The steppable targets, sorted by time ascending. */
  targets: readonly T[];
  hovered: T | null;
  pick: (target: T | null) => void;
  /** Absent when the block has no `click` — the strip stays non-interactive. */
  activate: ((target: T) => void) | undefined;
  ariaHasPopup: TimelineItemAriaHasPopup | undefined;
  label: string;
}): TimelineStripActivationProps {
  if (activate === undefined) {
    return {};
  }
  return {
    tabIndex: 0,
    role: 'button',
    'aria-haspopup': ariaHasPopup,
    'aria-label': label,
    ...(hovered !== null && { cursor: 'pointer' as const }),
    onClick: () => {
      if (hovered !== null) {
        activate(hovered);
      }
    },
    onKeyDown: (event) => {
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        if (targets.length === 0) {
          return;
        }
        const current = hovered === null ? -1 : targets.indexOf(hovered);
        pick(targets[stepTimelineIndex(targets.length, current, event.key)]);
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (hovered !== null) {
          activate(hovered);
        }
      } else if (event.key === 'Escape') {
        pick(null);
      }
    },
  };
}

/**
 * The index an arrow key steps to among `length` targets sorted by time.
 * `current` is the selected index, or `-1` for none: Arrow Right then picks
 * the first target and Arrow Left the last. A step past either end stays on
 * the end target.
 */
export function stepTimelineIndex(
  length: number,
  current: number,
  key: 'ArrowRight' | 'ArrowLeft',
): number {
  const step = key === 'ArrowRight' ? 1 : -1;
  if (current === -1) {
    return step === 1 ? 0 : length - 1;
  }
  return Math.min(Math.max(current + step, 0), length - 1);
}

/** Position (in %) of a moment on the domain, unclamped. */
export function timelinePositionPct(domain: { start: number; end: number }, t: number): number {
  return ((t - domain.start) / (domain.end - domain.start)) * 100;
}

/** The targets inside the domain — what the wide layouts render and hover. */
export function timelineVisibleItems<T extends { t: number }>(
  items: readonly T[],
  domain: { start: number; end: number },
): T[] {
  return items.filter((item) => item.t >= domain.start && item.t <= domain.end);
}
