import { Box, Button, Flex, HStack, Input, Separator, Text } from '@chakra-ui/react';
import { UTCDate } from '@date-fns/utc/date';
import { addDays } from 'date-fns/addDays';
import { startOfDay } from 'date-fns/startOfDay';
import { useCallback, useRef, useState } from 'react';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import { DEFAULT_DATE_PATTERN } from '@noemata/format/format.ts';
import { TimerangeCalendar } from './timerange_calendar.tsx';
import { formatDate } from './timerange_format.ts';
import { parseTimeInput } from './timerange_parse.ts';
import { TimerangeQuickRangeList } from './timerange_quick_range_list.tsx';
import { quickRangeGroups } from './timerange_quick_ranges.ts';

/**
 * The picker body shared by the `@element/timerange` component and the notebook
 * cell time-window picker: a quick-range list, start/end inputs, a calendar, and
 * an apply/cancel footer. It owns the draft state and seeds it from `timerange`
 * on mount, so hosts mount it fresh per open (e.g. via a `lazyMount`/
 * `unmountOnExit` popover) and read the result back through `onApply`. The
 * trigger and popover chrome are the host's; this is just the panel.
 */
export function TimerangePickerPanel({
  timerange,
  filterText = '',
  activeIndex,
  listboxId,
  onApply,
  onCancel,
}: {
  timerange: Timerange;
  /** Filters the quick-range list (e.g. from a trigger's type-ahead); '' shows all. */
  filterText?: string;
  /** Controlled quick-range highlight, driven by the trigger's keyboard nav. */
  activeIndex?: number;
  /** id for the quick-range listbox, for the trigger's combobox aria wiring. */
  listboxId?: string;
  onApply(timerange: Timerange): void;
  onCancel(): void;
}) {
  const [draft, setDraft] = useState<Timerange>(timerange);
  const [activeSide, setActiveSide] = useState<'start' | 'end'>('start');
  const [calendarView, setCalendarView] = useState<'month' | 'year'>('month');
  const [displayedMonth, setDisplayedMonth] = useState(() => new UTCDate(timerange.start));

  // Tracks user-edited text; null means "show the formatted draft value"
  const [startInputOverride, setStartInputOverride] = useState<string | null>(null);
  const [endInputOverride, setEndInputOverride] = useState<string | null>(null);

  const startInputRef = useRef<HTMLInputElement>(null);
  const endInputRef = useRef<HTMLInputElement>(null);

  const dateFormat = DEFAULT_DATE_PATTERN;

  const startInputValue = startInputOverride ?? formatDate(draft.start, dateFormat);
  const endInputValue = endInputOverride ?? formatDate(draft.end, dateFormat);

  // Day picker: swap start/end if the selected day exceeds the opposite side.
  const handleDaySelect = useCallback(
    (day: UTCDate) => {
      const dayStart = startOfDay(day).getTime();
      const dayEnd = addDays(startOfDay(day), 1).getTime(); // exclusive

      if (activeSide === 'start') {
        let newStart = dayStart;
        let newEnd = draft.end;
        if (dayStart >= draft.end) {
          newStart = startOfDay(new UTCDate(draft.end - 1)).getTime();
          newEnd = dayEnd;
        }
        setDraft({ start: newStart, end: newEnd });
        setActiveSide('end');
        setDisplayedMonth(day);
        requestAnimationFrame(() => endInputRef.current?.focus());
      } else {
        let newStart = draft.start;
        let newEnd = dayEnd;
        if (dayEnd <= draft.start) {
          newEnd = addDays(startOfDay(new UTCDate(draft.start)), 1).getTime();
          newStart = dayStart;
        }
        setDraft({ start: newStart, end: newEnd });
        setActiveSide('start');
        setDisplayedMonth(day);
        requestAnimationFrame(() => startInputRef.current?.focus());
      }
      setStartInputOverride(null);
      setEndInputOverride(null);
    },
    [activeSide, draft.start, draft.end],
  );

  const handleStartInputChange = useCallback((value: string) => {
    setStartInputOverride(value);
    const parsed = parseTimeInput(value);
    if (parsed) {
      setDisplayedMonth(new UTCDate(parsed));
    }
  }, []);

  const handleEndInputChange = useCallback((value: string) => {
    setEndInputOverride(value);
    const parsed = parseTimeInput(value);
    if (parsed) {
      setDisplayedMonth(new UTCDate(parsed));
    }
  }, []);

  const handleStartInputBlur = useCallback(() => {
    if (startInputOverride === null) return;
    const parsed = parseTimeInput(startInputOverride);
    if (parsed) {
      const newStart = parsed.getTime();
      if (newStart < draft.end) {
        setDraft({ start: newStart, end: draft.end });
      } else {
        setDraft({ start: draft.end, end: newStart });
      }
      setDisplayedMonth(new UTCDate(newStart));
    }
    setStartInputOverride(null);
  }, [startInputOverride, draft.end]);

  const handleEndInputBlur = useCallback(() => {
    if (endInputOverride === null) return;
    const parsed = parseTimeInput(endInputOverride);
    if (parsed) {
      const newEnd = parsed.getTime();
      if (newEnd > draft.start) {
        setDraft({ start: draft.start, end: newEnd });
      } else {
        setDraft({ start: newEnd, end: draft.start });
      }
      setDisplayedMonth(new UTCDate(newEnd));
    }
    setEndInputOverride(null);
  }, [endInputOverride, draft.start]);

  const handleInputKeyDown = useCallback(
    (e: React.KeyboardEvent, side: 'start' | 'end') => {
      if (e.key === 'Enter') {
        if (side === 'start') handleStartInputBlur();
        else handleEndInputBlur();
      }
    },
    [handleStartInputBlur, handleEndInputBlur],
  );

  const activeInputBorder = {
    borderColor: 'border.emphasized',
    boxShadow: '0 0 0 1px var(--chakra-colors-border-emphasized)',
  };

  return (
    <Box>
      <Flex>
        {/* Left panel: quick ranges */}
        <Box borderRightWidth="1px" borderColor="border" minW="dropdownMinWidth" maxW="180px">
          <TimerangeQuickRangeList
            groups={quickRangeGroups}
            filterText={filterText}
            dateFormat={dateFormat}
            currentRange={draft}
            activeIndex={activeIndex}
            listboxId={listboxId}
            onSelect={onApply}
          />
        </Box>

        {/* Right panel: inputs + calendar */}
        <Box flex="1" padding="lg">
          <HStack gap="sm" mb="md">
            <Box flex="1">
              <Text
                textStyle="label"
                color="fg.subtle"
                textTransform="uppercase"
                letterSpacing="wider"
                mb="sm"
              >
                Start
              </Text>
              <Input
                ref={startInputRef}
                size="sm"
                value={startInputValue}
                onChange={(e) => handleStartInputChange(e.target.value)}
                onBlur={handleStartInputBlur}
                onFocus={() => {
                  setActiveSide('start');
                  setDisplayedMonth(new UTCDate(draft.start));
                }}
                onKeyDown={(e) => handleInputKeyDown(e, 'start')}
                aria-label="Range start"
                css={activeSide === 'start' ? activeInputBorder : undefined}
              />
            </Box>
            <Box flex="1">
              <Text
                textStyle="label"
                color="fg.subtle"
                textTransform="uppercase"
                letterSpacing="wider"
                mb="sm"
              >
                End
              </Text>
              <Input
                ref={endInputRef}
                size="sm"
                value={endInputValue}
                onChange={(e) => handleEndInputChange(e.target.value)}
                onBlur={handleEndInputBlur}
                onFocus={() => {
                  setActiveSide('end');
                  setDisplayedMonth(new UTCDate(draft.end));
                }}
                onKeyDown={(e) => handleInputKeyDown(e, 'end')}
                aria-label="Range end"
                css={activeSide === 'end' ? activeInputBorder : undefined}
              />
            </Box>
          </HStack>

          <TimerangeCalendar
            displayedMonth={displayedMonth}
            calendarView={calendarView}
            rangeStart={draft.start}
            rangeEnd={draft.end}
            onDisplayedMonthChange={setDisplayedMonth}
            onCalendarViewChange={setCalendarView}
            onDaySelect={handleDaySelect}
          />
        </Box>
      </Flex>

      {/* Footer: spans both columns */}
      <Separator />
      <HStack justify="flex-end" gap="sm" p="md">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" onClick={() => onApply(draft)}>
          Apply
        </Button>
      </HStack>
    </Box>
  );
}
