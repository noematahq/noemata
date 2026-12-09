import { useCallback, useMemo, useState } from 'react';
import { Box } from '@chakra-ui/react';
import type {
  TimelineChip,
  TimelineFacet,
  TimelineItem,
  TimelineLabel,
} from '@noemata/frames/shared/blocks/nodes/blocks/timeline/timeline_element.ts';
import { measureText } from '../util/measure_text.ts';
import { sharedLabelPrefix, withoutLabelPrefix } from '../util/shared_label_prefix.ts';
import { useDimensions } from '../util/use_dimensions.ts';
import { TimelineAxis } from './timeline_axis.tsx';
import { RailChips } from './timeline_rail_chips.tsx';
import { RAIL_LAYOUT } from './timeline_rail_layout.ts';
import { TimelineRailRow, type TimelineRailInteraction } from './timeline_rail_row.tsx';
import { timelineVisibleItems } from './use_timeline_hover.ts';

/** Font size the row titles are measured at: the `xs` token they render in. */
const ROW_TITLE_FONT_SIZE = 10;
/** Space between a row title and the strip. */
const ROW_TITLE_GAP = 8;
/** Widest the row-title gutter gets; a longer title is truncated. */
const MAX_GUTTER_WIDTH = 96;

const NO_LABELS: TimelineLabel[] = [];
const NO_CHIPS: TimelineChip[] = [];

/** Groups values by row index. Without rows, returns one group containing every value. */
function splitByRow<T extends { row?: number }>(values: T[], rows: number | null): T[][] {
  if (rows === null) {
    return [values];
  }
  const split: T[][] = Array.from({ length: rows }, () => []);
  for (const value of values) {
    if (value.row !== undefined) {
      split[value.row]?.push(value);
    }
  }
  return split;
}

/**
 * Renders toggle chips above one timeline row per `fy` value and a shared time
 * axis below the rows. Without `fy`, the rail has one row. Hidden chips remove
 * their events and captions from every row; hovering a chip dims events and
 * captions outside its group.
 */
export function TimelineRail({
  items,
  labels = NO_LABELS,
  chips = NO_CHIPS,
  fy,
  domain,
  ...interaction
}: {
  items: TimelineItem[];
  labels?: TimelineLabel[];
  chips?: TimelineChip[];
  fy?: TimelineFacet;
  domain: { start: number; end: number };
} & TimelineRailInteraction) {
  const { ref: axisRef, width: axisWidth } = useDimensions<HTMLDivElement>();

  const [hiddenChips, setHiddenChips] = useState<ReadonlySet<string>>(new Set());
  const toggleChip = useCallback((chip: TimelineChip) => {
    setHiddenChips((previous) => {
      const next = new Set(previous);
      if (!next.delete(chip.label)) {
        next.add(chip.label);
      }
      return next;
    });
  }, []);
  const [hoveredChip, setHoveredChip] = useState<TimelineChip | null>(null);
  const hiddenEvents = useMemo(() => {
    const hidden = new Set<number>();
    for (const chip of chips) {
      if (hiddenChips.has(chip.label)) {
        chip.events.forEach((index) => hidden.add(index));
      }
    }
    return hidden;
  }, [chips, hiddenChips]);

  const rowCount = fy?.rows.length ?? null;
  const rowItems = useMemo(
    () =>
      splitByRow(
        hiddenEvents.size === 0 ? items : items.filter((item) => !hiddenEvents.has(item.index)),
        rowCount,
      ),
    [items, hiddenEvents, rowCount],
  );
  const rowLabels = useMemo(
    () =>
      splitByRow(
        timelineVisibleItems(
          labels.filter(
            (label) =>
              label.events.length === 0 || label.events.some((index) => !hiddenEvents.has(index)),
          ),
          domain,
        ),
        rowCount,
      ),
    [labels, hiddenEvents, domain, rowCount],
  );

  // A hovered chip fades everything outside its group; a hidden chip has no
  // events on the rail to single out.
  const chipFocus = useMemo(
    () =>
      hoveredChip === null || hiddenChips.has(hoveredChip.label)
        ? null
        : new Set(hoveredChip.events),
    [hoveredChip, hiddenChips],
  );
  const dimmedEvents = useMemo(() => {
    const dimmed = new Set<number>();
    if (chipFocus !== null) {
      for (const item of items) {
        if (!chipFocus.has(item.index)) {
          dimmed.add(item.index);
        }
      }
    }
    return dimmed;
  }, [items, chipFocus]);
  const dimmedLabels = useMemo(() => {
    const dimmed = new Set<number>();
    if (chipFocus !== null) {
      for (const label of labels) {
        if (!label.events.some((index) => chipFocus.has(index))) {
          dimmed.add(label.index);
        }
      }
    }
    return dimmed;
  }, [labels, chipFocus]);

  // Every row strips the same prefix, so a caption keeps its text when chips
  // hide other labels.
  const captionText = useMemo(() => {
    const prefix = sharedLabelPrefix(labels.map((label) => label.text));
    return (text: string) => withoutLabelPrefix(text, prefix);
  }, [labels]);

  // The gutter fits the widest row title up to the cap, so the strips align.
  const rowTitles = useMemo(() => {
    if (fy === undefined || !fy.axis) {
      return null;
    }
    const prefix = sharedLabelPrefix(fy.rows);
    const titles = fy.rows.map((title) => withoutLabelPrefix(title, prefix));
    const widest = Math.max(
      0,
      ...titles.map((title) => measureText(title, { size: ROW_TITLE_FONT_SIZE })),
    );
    return { titles, gutter: Math.min(MAX_GUTTER_WIDTH, Math.ceil(widest) + ROW_TITLE_GAP) };
  }, [fy]);

  return (
    <Box height="100%" minH="16" display="flex" flexDirection="column">
      <RailChips
        chips={chips}
        hidden={hiddenChips}
        onToggle={toggleChip}
        onHover={setHoveredChip}
      />
      {rowItems.map((itemsOfRow, row) => (
        <TimelineRailRow
          key={fy?.rows[row] ?? row}
          items={itemsOfRow}
          labels={rowLabels[row] ?? NO_LABELS}
          domain={domain}
          dimmedEvents={dimmedEvents}
          dimmedLabels={dimmedLabels}
          title={
            rowTitles === null
              ? undefined
              : { text: rowTitles.titles[row] ?? '', gutter: rowTitles.gutter }
          }
          height={fy?.rowHeight}
          captionText={captionText}
          {...interaction}
        />
      ))}
      <Box
        style={{
          paddingLeft: (rowTitles?.gutter ?? 0) + RAIL_LAYOUT.stripInset,
          paddingRight: RAIL_LAYOUT.stripInset,
        }}
      >
        <Box ref={axisRef}>
          <TimelineAxis domain={domain} width={axisWidth} />
        </Box>
      </Box>
    </Box>
  );
}
