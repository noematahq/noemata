import { memo, useMemo, useState, type ReactNode, type KeyboardEvent } from 'react';
import { Badge, Box, HStack, Text } from '@chakra-ui/react';
import { DETECTION_SEVERITY_BADGE_COLOR } from '@noemata/frames/shared/blocks/nodes/blocks/detection_severity.ts';
import type {
  TimelineItem,
  TimelineItemAriaHasPopup,
  TimelineTallConfig,
} from '@noemata/frames/shared/blocks/nodes/blocks/timeline/timeline_element.ts';
import { resolveNodePalette } from '../util/resolve_color_token.ts';
import { LinkOverlay } from '../util/link_overlay.tsx';
import { peekClickHandler, STRETCHED_LINK_CSS } from '../util/stretched_link.ts';
import { timelineRowCaption } from './timeline_row_caption.ts';
import { TimelineMarker } from './timeline_marker.tsx';
import { TIMELINE_SEVERITY_COLOR } from './timeline_severity.ts';
import { timelineTimeFormatter } from './timeline_time.ts';
import { timelineWindowSpans, type TimelineWindowSpan } from './timeline_windows.ts';

/** Center rail column width; the ring centers on it. */
const RAIL_WIDTH = 32;
/** Placeholder width reserved for an `append` block while its defer is in flight. */
const APPEND_PLACEHOLDER_WIDTH = '120px';

const SEVERITY_RANK: Record<TimelineItem['severity'], number> = {
  critical: 4,
  warning: 3,
  ok: 2,
  info: 1,
  neutral: 0,
};

/**
 * The color of the rail segment between two adjacent feed rows: the most
 * severe window both rows fall inside, the plain border otherwise — so a
 * critical window nested in a warning one reads critical regardless of the
 * order the windows query emitted them. The feed is latest-first, so `later`
 * is the row above `earlier`.
 */
function segmentColor(
  later: TimelineItem,
  earlier: TimelineItem,
  windows: readonly TimelineWindowSpan[],
): string {
  let covering: TimelineWindowSpan | undefined;
  for (const candidate of windows) {
    if (
      earlier.t >= candidate.start &&
      later.t <= candidate.end &&
      (covering === undefined ||
        SEVERITY_RANK[candidate.item.severity] > SEVERITY_RANK[covering.item.severity])
    ) {
      covering = candidate;
    }
  }
  return covering === undefined
    ? 'var(--chakra-colors-border)'
    : TIMELINE_SEVERITY_COLOR[covering.item.severity];
}

/**
 * Memoized so a selection change re-renders only the affected rows. The rail
 * segment colors arrive precomputed, so a row needs neither the feed nor its
 * position in it.
 */
const FeedRow = memo(function FeedRow({
  item,
  topColor,
  bottomColor,
  formatTime,
  onItemClick,
  itemAriaHasPopup,
  selected,
  link,
  append,
  pendingAppend,
  compact,
}: {
  item: TimelineItem;
  topColor?: string;
  bottomColor?: string;
  formatTime: (t: number) => string;
  onItemClick?: (item: TimelineItem) => void;
  itemAriaHasPopup?: TimelineItemAriaHasPopup;
  selected: boolean;
  /** Link anchor rendered over the row. */
  link?: ReactNode;
  /** The per-row block rendered right-aligned; null when no append was declared. */
  append: ReactNode | null;
  /**
   * True when the block declared an `append` but a defer entry it depends on
   * hasn't landed yet — the row reserves its width so nothing shifts as
   * defers arrive.
   */
  pendingAppend: boolean;
  /** Compact rows: label only, no caption row, smaller marker. */
  compact: boolean;
}) {
  const hasLink = link !== undefined && link !== null;
  // A row with a link and `onItemClick` is a peek. Its anchor is the tab stop,
  // so only a row without a link takes the button role.
  const clickable = onItemClick !== undefined && !hasLink;
  const markerSize = compact ? 9 : selected ? 14 : 12;
  const content = (
    <Box
      minW="0"
      position={hasLink ? 'relative' : undefined}
      css={hasLink ? STRETCHED_LINK_CSS : undefined}
      bg={selected ? 'bg.subtle' : undefined}
      cursor={clickable || hasLink ? 'pointer' : undefined}
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : undefined}
      aria-haspopup={onItemClick === undefined ? undefined : itemAriaHasPopup}
      onClick={onItemClick === undefined ? undefined : peekClickHandler(() => onItemClick(item))}
      onKeyDown={
        clickable
          ? (event: KeyboardEvent) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onItemClick(item);
              }
            }
          : undefined
      }
    >
      <HStack gap="xs" minW="0">
        {item.transition !== undefined && item.transition !== '' && (
          <Badge
            size="sm"
            variant="surface"
            colorPalette={resolveNodePalette(DETECTION_SEVERITY_BADGE_COLOR[item.severity])}
            flexShrink={0}
          >
            {transitionWord(item.transition)}
          </Badge>
        )}
        <Text fontSize="sm" lineHeight="short" truncate>
          {item.label}
        </Text>
      </HStack>
      {!compact && (
        <Text textStyle="caption" marginTop="xs" truncate>
          {timelineRowCaption(item, formatTime)}
        </Text>
      )}
      {hasLink && <LinkOverlay>{link}</LinkOverlay>}
    </Box>
  );
  const appendSlot =
    append !== null ? (
      append
    ) : pendingAppend ? (
      <Box width={APPEND_PLACEHOLDER_WIDTH} height="30px" bg="bg.subtle" borderRadius="xs" />
    ) : null;
  return (
    <>
      <Box position="relative" alignSelf="stretch" style={{ width: RAIL_WIDTH }}>
        {topColor !== undefined && (
          <Box
            position="absolute"
            style={{
              left: RAIL_WIDTH / 2 - 0.5,
              top: -12,
              height: 20,
              width: 1,
              background: topColor,
            }}
          />
        )}
        {bottomColor !== undefined && (
          <Box
            position="absolute"
            style={{
              left: RAIL_WIDTH / 2 - 0.5,
              top: compact ? 6 : 8,
              bottom: -12,
              width: 1,
              background: bottomColor,
            }}
          />
        )}
        <Box position="relative" display="flex" justifyContent="center" style={{ marginTop: 2.5 }}>
          <TimelineMarker severity={item.severity} size={markerSize} />
        </Box>
      </Box>
      {content}
      <Box justifySelf="end" alignSelf="center" minW="0">
        {appendSlot}
      </Box>
    </>
  );
});

/**
 * The tall feed: a latest-first list of events beside a center rail whose
 * segments between rows take the covering window's color, so an incident's
 * span reads in the rail itself. Each row can carry an `append` block
 * (right-aligned). When more events land than `tall.cap` allows, a trailing
 * "… N more" link either activates the block's `overflow.cap.click`
 * triggerable (e.g. opens a drawer) or expands the rest in place.
 */
export function TimelineFeed({
  items,
  domain,
  pendingDefers,
  tall,
  onItemClick,
  itemAriaHasPopup,
  itemLinks,
  selectedIndex,
  appends,
  onMoreClick,
  moreAriaHasPopup,
}: {
  items: TimelineItem[];
  domain: { start: number; end: number };
  pendingDefers: boolean;
  tall: TimelineTallConfig;
  onItemClick?: (item: TimelineItem) => void;
  itemAriaHasPopup?: TimelineItemAriaHasPopup;
  /** Link anchors aligned with `items` by `item.index`. */
  itemLinks?: ReactNode[];
  selectedIndex?: number;
  /**
   * Runtime-reduced `append` block per item, aligned to `items` by
   * `item.index`. Absent when no append was declared.
   */
  appends?: Array<ReactNode | null>;
  /** Fires when the user clicks the "… N more" link. */
  onMoreClick?: () => void;
  /** ARIA `aria-haspopup` advertised on the "… N more" link. */
  moreAriaHasPopup?: TimelineItemAriaHasPopup;
}) {
  const formatTime = useMemo(
    () => timelineTimeFormatter(domain.end - domain.start),
    [domain.start, domain.end],
  );
  const [expanded, setExpanded] = useState(false);
  const feed = useMemo(() => [...items].sort((a, b) => b.t - a.t), [items]);
  const visibleCount = expanded ? feed.length : Math.min(tall.cap, feed.length);
  const visible = useMemo(() => feed.slice(0, visibleCount), [feed, visibleCount]);
  const hiddenCount = feed.length - visibleCount;
  // One pass over the boundaries; row n's bottom is row n+1's top.
  const windows = useMemo(() => timelineWindowSpans(items, domain), [items, domain]);
  const segments = useMemo(
    () => visible.slice(1).map((earlier, index) => segmentColor(visible[index], earlier, windows)),
    [visible, windows],
  );
  return (
    <Box
      display="grid"
      gridTemplateColumns={`${RAIL_WIDTH}px minmax(0, 1fr) auto`}
      columnGap="lg"
      rowGap={tall.compact ? 'md' : 'lg'}
      alignItems="start"
    >
      {visible.map((item, index) => (
        <FeedRow
          key={item.index}
          item={item}
          topColor={index > 0 ? segments[index - 1] : undefined}
          bottomColor={index < visible.length - 1 ? segments[index] : undefined}
          formatTime={formatTime}
          onItemClick={onItemClick}
          itemAriaHasPopup={itemAriaHasPopup}
          link={itemLinks?.[item.index]}
          selected={selectedIndex === item.index}
          append={appends?.[item.index] ?? null}
          pendingAppend={pendingDefers && appends?.[item.index] === undefined}
          compact={tall.compact}
        />
      ))}
      {hiddenCount > 0 && (
        <>
          <Box />
          <Box
            role="button"
            tabIndex={0}
            cursor="pointer"
            marginTop="sm"
            aria-haspopup={onMoreClick !== undefined ? moreAriaHasPopup : undefined}
            onClick={onMoreClick ?? (() => setExpanded(true))}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                (onMoreClick ?? (() => setExpanded(true)))();
              }
            }}
          >
            <Text textStyle="caption" color="fg.subtle">
              … {hiddenCount} more
            </Text>
          </Box>
          <Box />
        </>
      )}
    </Box>
  );
}

/** `fired` reads `Fired`; the word is the transition's own, capitalized. */
function transitionWord(transition: string): string {
  return transition.charAt(0).toUpperCase() + transition.slice(1);
}
