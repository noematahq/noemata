import { memo, type ReactNode } from 'react';
import { Box, Text } from '@chakra-ui/react';
import type {
  TimelineItemAriaHasPopup,
  TimelineLabel,
} from '@noemata/frames/shared/blocks/nodes/blocks/timeline/timeline_element.ts';
import { LinkOverlay } from '../util/link_overlay.tsx';
import { peekClickHandler, STRETCHED_LINK_CSS } from '../util/stretched_link.ts';
import { labelTop, RAIL_LAYOUT, type RailLabelPlacement } from './timeline_rail_layout.ts';
import { TIMELINE_SEVERITY_COLOR } from './timeline_severity.ts';

/** Renders a rail caption with its severity color, hover state, and interaction. */
export const RailLabel = memo(function RailLabel({
  placement,
  railY,
  highlighted,
  dimmed,
  onEnter,
  onLeave,
  onClick,
  ariaHasPopup,
  link,
}: {
  placement: RailLabelPlacement;
  railY: number;
  highlighted: boolean;
  /** Faded while a hovered chip's group covers none of this label's events. */
  dimmed: boolean;
  onEnter: (label: TimelineLabel) => void;
  onLeave: () => void;
  onClick?: (label: TimelineLabel) => void;
  ariaHasPopup?: TimelineItemAriaHasPopup;
  /** Link anchor rendered over the caption. */
  link?: ReactNode;
}) {
  const barColor = TIMELINE_SEVERITY_COLOR[placement.label.severity];
  const hasLink = link !== undefined && link !== null;
  const activate = onClick === undefined || hasLink ? undefined : () => onClick(placement.label);
  return (
    <Box
      position="absolute"
      style={{
        left: placement.left,
        top: labelTop(placement, railY),
        width: placement.width,
        height: RAIL_LAYOUT.labelH,
        paddingLeft: RAIL_LAYOUT.labelPadLeft,
        paddingRight: RAIL_LAYOUT.labelPadRight,
      }}
      bg="bg"
      borderWidth={`${RAIL_LAYOUT.labelBorder}px`}
      borderColor={highlighted ? 'fg.muted' : 'border.emphasized'}
      borderRadius="0"
      display="flex"
      alignItems="center"
      justifyContent="center"
      cursor={activate === undefined && !hasLink ? 'default' : 'pointer'}
      css={hasLink ? STRETCHED_LINK_CSS : undefined}
      opacity={dimmed ? 0.4 : undefined}
      onMouseEnter={() => onEnter(placement.label)}
      onMouseLeave={onLeave}
      {...(onClick !== undefined && {
        'aria-haspopup': ariaHasPopup,
        onClick: peekClickHandler(() => onClick(placement.label)),
      })}
      // A caption with a link and `onClick` is a peek. Its anchor is the tab
      // stop, so only a caption without a link takes the button role.
      {...(activate !== undefined && {
        role: 'button',
        tabIndex: 0,
        onKeyDown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            activate();
          }
        },
      })}
    >
      <Box
        position="absolute"
        style={{
          left: -RAIL_LAYOUT.labelBorder,
          top: -RAIL_LAYOUT.labelBorder,
          bottom: -RAIL_LAYOUT.labelBorder,
          width: RAIL_LAYOUT.labelBarW,
          background: barColor,
        }}
      />
      <Text fontSize="xs" whiteSpace="nowrap" truncate>
        {placement.caption}
      </Text>
      {hasLink && <LinkOverlay>{link}</LinkOverlay>}
    </Box>
  );
});
