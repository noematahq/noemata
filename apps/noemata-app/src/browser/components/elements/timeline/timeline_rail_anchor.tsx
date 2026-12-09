import { memo, useMemo, type ReactNode } from 'react';
import type { TimelineItemAriaHasPopup } from '@noemata/frames/shared/blocks/nodes/blocks/timeline/timeline_element.ts';
import { LinkAnchorContext, type LinkAnchorProps } from '../link/link_anchor_context.tsx';
import { LINK_OVERLAY_ATTR } from '../util/stretched_link.ts';
import { RAIL_LINK_ATTR } from './timeline_rail_link_css.ts';

/**
 * One event's anchor. Memoized so a hover change re-renders only the two
 * wrappers whose state changed.
 */
export const RailAnchor = memo(function RailAnchor({
  index,
  active,
  tabStop,
  ariaHasPopup,
  onTabStopAnchor,
  children,
}: {
  index: number;
  /** The anchor is stretched over the band. */
  active: boolean;
  /** The anchor is the rail's one tabbable anchor. */
  tabStop: boolean;
  ariaHasPopup: TimelineItemAriaHasPopup | undefined;
  onTabStopAnchor: (anchor: HTMLAnchorElement | null) => void;
  children: ReactNode;
}) {
  const anchorProps = useMemo(
    (): LinkAnchorProps => ({
      appearance: 'overlay',
      tabIndex: tabStop ? 0 : -1,
      'aria-haspopup': ariaHasPopup,
      ...(tabStop && { ref: onTabStopAnchor }),
    }),
    [tabStop, ariaHasPopup, onTabStopAnchor],
  );
  return (
    <span {...{ [RAIL_LINK_ATTR]: index }} {...(active && { [LINK_OVERLAY_ATTR]: '' })}>
      <LinkAnchorContext.Provider value={anchorProps}>{children}</LinkAnchorContext.Provider>
    </span>
  );
});
