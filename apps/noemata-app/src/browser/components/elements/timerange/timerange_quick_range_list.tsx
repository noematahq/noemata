import { Box, Separator, Stack, Text } from '@chakra-ui/react';
import { Fragment, useMemo } from 'react';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import { DEFAULT_DATE_PATTERN } from '@noemata/format/format.ts';
import { TimerangePresetRow } from './timerange_preset_row.tsx';
import type { QuickRangeGroup } from './timerange_quick_ranges.ts';
import { parseTimeInput } from './timerange_parse.ts';
import { formatDate } from './timerange_format.ts';
import { findActiveQuickRangeIndex, toRelativeTimerange } from './timerange_quick_range_match.ts';

interface TimerangeQuickRangeListProps {
  /** Titled sections of quick ranges (relative, calendar, …). */
  groups: QuickRangeGroup[];
  filterText: string;
  dateFormat?: string;
  /** Current (draft) range — highlights its matching preset and sizes the chrono guess. */
  currentRange: Timerange;
  /**
   * Controlled highlight index (the trigger's keyboard navigation drives this).
   * When omitted, the list highlights the preset matching `currentRange`.
   */
  activeIndex?: number;
  /** Listbox id for aria wiring; when set, each row gets `${listboxId}-option-${i}`. */
  listboxId?: string;
  onSelect: (timerange: Timerange) => void;
}

export function TimerangeQuickRangeList({
  groups,
  filterText,
  dateFormat = DEFAULT_DATE_PATTERN,
  currentRange,
  activeIndex,
  listboxId,
  onSelect,
}: TimerangeQuickRangeListProps) {
  const trimmed = filterText.trim().toLowerCase();

  const filteredGroups = useMemo(() => {
    if (!trimmed) return groups;
    return groups
      .map((group) => ({
        ...group,
        ranges: group.ranges.filter((range) => range.label.toLowerCase().includes(trimmed)),
      }))
      .filter((group) => group.ranges.length > 0);
  }, [groups, trimmed]);

  const chronoParsed = useMemo(() => {
    if (!trimmed) return null;
    const parsed = parseTimeInput(filterText);
    if (!parsed) return null;
    const startMs = parsed.getTime();
    const endMs = startMs + (currentRange.end - currentRange.start);
    return {
      label: `${formatDate(startMs, dateFormat)} — ${formatDate(endMs, dateFormat)}`,
      startMs,
      endMs,
    };
  }, [trimmed, filterText, currentRange, dateFormat]);

  // Highlight: the controlled index from the trigger's keyboard nav, else the
  // preset matching the current range (idle) or the first result (filtering).
  const flatRanges = useMemo(() => groups.flatMap((group) => group.ranges), [groups]);
  const internalActiveIndex = trimmed ? 0 : findActiveQuickRangeIndex(flatRanges, currentRange);
  const highlightIndex = activeIndex ?? internalActiveIndex;

  const hasResults = chronoParsed !== null || filteredGroups.length > 0;
  const optionId = (index: number) => (listboxId ? `${listboxId}-option-${index}` : undefined);

  // Flat selectable index across the chrono entry (when present, index 0) and
  // every group row in order.
  let flatIndex = chronoParsed ? 1 : 0;

  return (
    <Box
      role="listbox"
      id={listboxId}
      overflowY="auto"
      scrollSnapType="y mandatory"
      minW="dropdownMinWidth"
      padding="lg"
    >
      {!hasResults && (
        <Text textStyle="caption" p="sm">
          No matching ranges
        </Text>
      )}
      {chronoParsed && (
        <TimerangePresetRow
          id={optionId(0)}
          selected={highlightIndex === 0}
          label={chronoParsed.label}
          onSelect={() => onSelect({ start: chronoParsed.startMs, end: chronoParsed.endMs })}
        />
      )}
      {filteredGroups.map((group, groupIndex) => (
        <Fragment key={group.label}>
          {groupIndex > 0 && <Separator mx="sm" my="md" />}
          <Stack gap="none" role="group" aria-label={group.label}>
            {group.ranges.map((range) => {
              const itemIndex = flatIndex++;
              const timerange = toRelativeTimerange(range);
              return (
                <TimerangePresetRow
                  key={range.label}
                  id={optionId(itemIndex)}
                  selected={itemIndex === highlightIndex}
                  label={range.label}
                  onSelect={() => onSelect(timerange)}
                />
              );
            })}
          </Stack>
        </Fragment>
      ))}
    </Box>
  );
}
