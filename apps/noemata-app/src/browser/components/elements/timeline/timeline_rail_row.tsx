import { useCallback, useMemo, type ReactNode } from 'react';
import { Box, Text } from '@chakra-ui/react';
import type {
  TimelineItem,
  TimelineItemAriaHasPopup,
  TimelineLabel,
} from '@noemata/frames/shared/blocks/nodes/blocks/timeline/timeline_element.ts';
import { measureText } from '../util/measure_text.ts';
import { useDimensions } from '../util/use_dimensions.ts';
import { TimelineLaneMarker } from './timeline_marker.tsx';
import { RailConnectors } from './timeline_rail_connectors.tsx';
import { isRailLabel, useRailHover, type RailHoverTarget } from './timeline_rail_hover.ts';
import { RailLabel } from './timeline_rail_label.tsx';
import { RAIL_LINK_CSS } from './timeline_rail_link_css.ts';
import { useRailLinks } from './timeline_rail_links.tsx';
import { RAIL_LAYOUT, layoutRail, measureRailLabels, railX } from './timeline_rail_layout.ts';
import { timelineTimeFormatter } from './timeline_time.ts';
import { TimelineTooltip } from './timeline_tooltip.tsx';
import { TimelineWindowTints } from './timeline_window_tints.tsx';
import { timelineWindowSpans } from './timeline_windows.ts';
import { timelineStripActivation, timelineVisibleItems } from './use_timeline_hover.ts';

/** Fallback strip height for the initial render before `useDimensions` measures. */
const DEFAULT_STRIP_HEIGHT = 96;
/** Font size the label captions are measured at: the `xs` token they render in. */
const LABEL_FONT_SIZE = 10;
/** Height of the pointer hit-band centred on the rail line. */
const HIT_BAND_H = 20;

const measureLabel = (text: string) => measureText(text, { size: LABEL_FONT_SIZE });

/** The title of an `fy` row and the width of the gutter it is drawn in. */
interface TimelineRailRowTitle {
  text: string;
  /** Gutter width in pixels, shared by every row so the strips align. */
  gutter: number;
}

/** The click, link, and selection props every row of a rail receives unchanged. */
export interface TimelineRailInteraction {
  onItemClick?: (item: TimelineItem) => void;
  onLabelClick?: (label: TimelineLabel) => void;
  itemAriaHasPopup?: TimelineItemAriaHasPopup;
  labelAriaHasPopup?: TimelineItemAriaHasPopup;
  /** Link anchors aligned with events by `item.index`. */
  itemLinks?: ReactNode[];
  /** Caption links aligned with labels by `label.index`. */
  labelLinks?: ReactNode[];
  selectedIndex?: number;
  selectedLabelIndex?: number;
}

/**
 * Renders one rail row with event markers, window spans, and captions.
 * `TimelineRail` renders the time axis the rows share. Captions appear above the
 * rail unless `side` places them below.
 * Hovering an event highlights its captions; hovering a caption highlights
 * its events. The tooltip clears on scroll. When `title` is set, the row draws
 * it in the left gutter, centred on the rail line.
 */
export function TimelineRailRow({
  items,
  labels,
  domain,
  dimmedEvents,
  dimmedLabels,
  title,
  height,
  captionText,
  onItemClick,
  onLabelClick,
  itemAriaHasPopup,
  labelAriaHasPopup,
  itemLinks,
  labelLinks,
  selectedIndex,
  selectedLabelIndex,
}: {
  /** The row's events, without those a chip hides. */
  items: TimelineItem[];
  /** The row's captions inside the domain, without those whose events are all hidden. */
  labels: TimelineLabel[];
  domain: { start: number; end: number };
  /** `TimelineItem.index` of the events a hovered chip fades. */
  dimmedEvents: ReadonlySet<number>;
  /** `TimelineLabel.index` of the captions a hovered chip fades. */
  dimmedLabels: ReadonlySet<number>;
  /** Present on a rail with `fy` whose row titles are shown. */
  title?: TimelineRailRowTitle;
  /** Fixed row height in pixels. Absent, the row takes an equal share of the rail's height. */
  height?: number;
  /** Converts a label's text to the caption shown on the rail. */
  captionText: (text: string) => string;
} & TimelineRailInteraction) {
  const { ref: stripRef, width, height: measuredHeight } = useDimensions<HTMLDivElement>();
  const stripHeight = measuredHeight > 0 ? measuredHeight : (height ?? DEFAULT_STRIP_HEIGHT);

  const visible = useMemo(() => timelineVisibleItems(items, domain), [items, domain]);
  const windowSpans = useMemo(() => timelineWindowSpans(items, domain), [items, domain]);
  const measured = useMemo(
    () => measureRailLabels(labels, measureLabel, captionText),
    [labels, captionText],
  );
  const { labels: layout, railY } = useMemo(
    () => layoutRail(measured, domain, width, stripHeight),
    [measured, domain, width, stripHeight],
  );
  const eventXs = useMemo(
    () => new Map(visible.map((item) => [item.index, railX(item.t, domain, width)])),
    [visible, domain, width],
  );
  const formatTime = useMemo(
    () => timelineTimeFormatter(domain.end - domain.start),
    [domain.start, domain.end],
  );

  const { hovered, pick, bindHitzone, anchor, captureOrigin, release } = useRailHover({
    visibleItems: visible,
    windowSpans,
    domain,
    layout,
    railY,
    width,
    stripRef,
  });

  const stripLabel = title === undefined ? 'Timeline events' : `Timeline events: ${title.text}`;
  // Events with links are real anchors in the hit band (see `useRailLinks`).
  // Without links, the band is one button that activates the hovered target.
  const railLinks = useRailLinks({
    links: itemLinks,
    items: visible,
    hovered,
    pick,
    onItemClick,
    ariaHasPopup: itemAriaHasPopup,
    label: stripLabel,
  });
  const activate = useMemo(() => {
    if (onItemClick === undefined) {
      return undefined;
    }
    return (target: RailHoverTarget) => {
      if (!isRailLabel(target)) {
        onItemClick(target);
      } else if (onLabelClick !== undefined) {
        onLabelClick(target);
      }
    };
  }, [onItemClick, onLabelClick]);
  const activation =
    railLinks?.bandProps ??
    timelineStripActivation<RailHoverTarget>({
      targets: visible,
      hovered,
      pick,
      activate,
      ariaHasPopup: itemAriaHasPopup,
      label: stripLabel,
    });

  // A hovered or selected caption raises the events it covers; a hovered
  // event highlights the captions covering it.
  const activeEvents = useMemo(() => {
    const active = new Set<number>();
    for (const label of labels) {
      if (label === hovered || label.index === selectedLabelIndex) {
        label.events.forEach((index) => active.add(index));
      }
    }
    if (hovered !== null && !isRailLabel(hovered)) {
      active.add(hovered.index);
    }
    if (selectedIndex !== undefined) {
      active.add(selectedIndex);
    }
    return active;
  }, [labels, hovered, selectedIndex, selectedLabelIndex]);
  const highlightedLabels = useMemo(() => {
    const highlighted = new Set<number>();
    for (const label of labels) {
      if (
        label === hovered ||
        label.index === selectedLabelIndex ||
        (hovered !== null && !isRailLabel(hovered) && label.events.includes(hovered.index))
      ) {
        highlighted.add(label.index);
      }
    }
    return highlighted;
  }, [labels, hovered, selectedLabelIndex]);

  const onLabelEnter = useCallback(
    (label: TimelineLabel) => {
      pick(label);
      captureOrigin();
    },
    [pick, captureOrigin],
  );

  return (
    <Box
      display="flex"
      minH="0"
      flex={height === undefined ? '1' : 'none'}
      style={height === undefined ? undefined : { height }}
    >
      {title !== undefined && (
        <Box position="relative" flexShrink="0" style={{ width: title.gutter }}>
          <Text
            position="absolute"
            left="0"
            right="sm"
            fontSize="xs"
            color="fg.muted"
            transform="translateY(-50%)"
            truncate
            title={title.text}
            style={{ top: railY }}
          >
            {title.text}
          </Text>
        </Box>
      )}
      <Box
        position="relative"
        flex="1"
        minW="0"
        ref={stripRef}
        style={{ marginInline: RAIL_LAYOUT.stripInset }}
      >
        <TimelineWindowTints
          spans={windowSpans}
          domain={domain}
          percent={9}
          activePercent={22}
          active={activeEvents}
          dimmed={dimmedEvents}
          band={{ top: railY - 7, height: 14 }}
        />
        <Box
          position="absolute"
          left="0"
          right="0"
          style={{ top: railY }}
          height="1px"
          bg="border.emphasized"
        />
        <RailConnectors
          layout={layout}
          railY={railY}
          eventXs={eventXs}
          highlighted={highlightedLabels}
          dimmed={dimmedLabels}
        />
        {layout.placements.map((placement) => (
          <RailLabel
            key={placement.label.index}
            placement={placement}
            railY={railY}
            highlighted={highlightedLabels.has(placement.label.index)}
            dimmed={dimmedLabels.has(placement.label.index)}
            onEnter={onLabelEnter}
            onLeave={release}
            onClick={onLabelClick}
            ariaHasPopup={labelAriaHasPopup}
            link={labelLinks?.[placement.label.index]}
          />
        ))}
        {visible.map((item) => (
          <TimelineLaneMarker
            key={item.index}
            item={item}
            domain={domain}
            active={activeEvents.has(item.index)}
            dimmed={dimmedEvents.has(item.index)}
            top={railY}
          />
        ))}
        {/*
         * Nearest-pick hit-band constrained to the rail line — hovering the
         * label rows or empty space above/below picks no marker. Captions
         * catch their own hovers directly through `RailLabel`.
         */}
        <Box
          position="absolute"
          left="0"
          right="0"
          style={{ top: railY - HIT_BAND_H / 2, height: HIT_BAND_H }}
          css={railLinks === null ? undefined : RAIL_LINK_CSS}
          {...activation}
          {...bindHitzone}
        >
          {railLinks?.anchors}
        </Box>
      </Box>
      {anchor !== null && hovered !== null && (
        <TimelineTooltip anchor={anchor} target={hovered} formatTime={formatTime} />
      )}
    </Box>
  );
}
