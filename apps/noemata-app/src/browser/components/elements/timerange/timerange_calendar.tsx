import { Box, HStack } from '@chakra-ui/react';
import type { UTCDate } from '@date-fns/utc/date';
import { addMonths } from 'date-fns/addMonths';
import { subMonths } from 'date-fns/subMonths';
import { format } from 'date-fns/format';
import { setYear } from 'date-fns/setYear';
import { LuChevronLeft, LuChevronRight } from 'react-icons/lu';
import { IconButton } from '../../../ui/icon_button.tsx';
import { TimerangeCalendarMonth } from './timerange_calendar_month.tsx';
import { TimerangeCalendarYear } from './timerange_calendar_year.tsx';

/**
 * Every date the calendar holds is a `UTCDate`, so the date-fns calls it makes
 * — month stepping, the header's `format`, the month grid's day arithmetic —
 * read and write UTC components. A day the user picks then covers the
 * midnight-to-midnight the picker's inputs and the chart axes show.
 */
interface TimerangeCalendarProps {
  displayedMonth: UTCDate;
  calendarView: 'month' | 'year';
  rangeStart: number;
  rangeEnd: number;
  onDisplayedMonthChange: (month: UTCDate) => void;
  onCalendarViewChange: (view: 'month' | 'year') => void;
  onDaySelect: (day: UTCDate) => void;
}

export function TimerangeCalendar({
  displayedMonth,
  calendarView,
  rangeStart,
  rangeEnd,
  onDisplayedMonthChange,
  onCalendarViewChange,
  onDaySelect,
}: TimerangeCalendarProps) {
  if (calendarView === 'year') {
    return (
      <TimerangeCalendarYear
        displayedYear={displayedMonth.getFullYear()}
        onYearChange={(year) => onDisplayedMonthChange(setYear(displayedMonth, year))}
        onMonthSelect={(month) => {
          onDisplayedMonthChange(month);
          onCalendarViewChange('month');
        }}
      />
    );
  }

  return (
    <Box>
      <HStack justify="space-between" mb="sm">
        <IconButton
          aria-label="Previous month"
          size="xs"
          variant="ghost"
          onClick={() => onDisplayedMonthChange(subMonths(displayedMonth, 1))}
        >
          <LuChevronLeft />
        </IconButton>
        <Box
          as="button"
          fontWeight="medium"
          fontSize="sm"
          cursor="pointer"
          _hover={{ color: 'fg.muted' }}
          onClick={() => onCalendarViewChange('year')}
          aria-label="Select year"
        >
          {format(displayedMonth, 'MMMM yyyy')}
        </Box>
        <IconButton
          aria-label="Next month"
          size="xs"
          variant="ghost"
          onClick={() => onDisplayedMonthChange(addMonths(displayedMonth, 1))}
        >
          <LuChevronRight />
        </IconButton>
      </HStack>
      <TimerangeCalendarMonth
        displayedMonth={displayedMonth}
        rangeStart={rangeStart}
        rangeEnd={rangeEnd}
        onDaySelect={onDaySelect}
      />
    </Box>
  );
}
