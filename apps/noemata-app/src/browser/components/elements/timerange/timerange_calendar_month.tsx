import { Box, Grid, Text } from '@chakra-ui/react';
import { UTCDate } from '@date-fns/utc/date';
import { startOfMonth } from 'date-fns/startOfMonth';
import { endOfMonth } from 'date-fns/endOfMonth';
import { startOfWeek } from 'date-fns/startOfWeek';
import { endOfWeek } from 'date-fns/endOfWeek';
import { eachDayOfInterval } from 'date-fns/eachDayOfInterval';
import { isSameMonth } from 'date-fns/isSameMonth';
import { isSameDay } from 'date-fns/isSameDay';
import { startOfDay } from 'date-fns/startOfDay';
import { format } from 'date-fns/format';
import { useCallback, useMemo } from 'react';

const WEEKDAY_LABELS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

interface TimerangeCalendarMonthProps {
  displayedMonth: UTCDate;
  /** Inclusive lower bound (unix ms) */
  rangeStart: number;
  /** Exclusive upper bound (unix ms) */
  rangeEnd: number;
  onDaySelect: (day: UTCDate) => void;
}

export function TimerangeCalendarMonth({
  displayedMonth,
  rangeStart,
  rangeEnd,
  onDaySelect,
}: TimerangeCalendarMonthProps) {
  const monthStart = startOfMonth(displayedMonth);
  const monthEnd = endOfMonth(displayedMonth);
  const calendarStart = startOfWeek(monthStart);
  const calendarEnd = endOfWeek(monthEnd);
  const days = eachDayOfInterval({ start: calendarStart, end: calendarEnd });

  // rangeEnd is exclusive, so the last included day is the day containing (rangeEnd - 1).
  // If rangeEnd falls exactly on midnight, the last included day is the day before.
  const visualStartDay = useMemo(() => startOfDay(new UTCDate(rangeStart)), [rangeStart]);
  const visualEndDay = useMemo(() => {
    if (rangeEnd <= rangeStart) return visualStartDay;
    return startOfDay(new UTCDate(rangeEnd - 1));
  }, [rangeEnd, rangeStart, visualStartDay]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent, day: UTCDate) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onDaySelect(day);
      }
    },
    [onDaySelect],
  );

  return (
    <Box colorPalette="brand">
      <Grid templateColumns="repeat(7, 1fr)" gap="none" textAlign="center" maxW="280px">
        {WEEKDAY_LABELS.map((label) => (
          <Text key={label} textStyle="label" color="fg.muted" py="xs">
            {label}
          </Text>
        ))}
        {days.map((day) => {
          const inMonth = isSameMonth(day, displayedMonth);
          const dayStart = startOfDay(day).getTime();
          const isStart = isSameDay(day, visualStartDay);
          const isEnd = isSameDay(day, visualEndDay);
          const isSingleDay = isStart && isEnd;
          const inRange =
            !isSingleDay &&
            dayStart >= visualStartDay.getTime() &&
            dayStart <= visualEndDay.getTime();

          const isEndpoint = isStart || isEnd;
          const dayColor = isEndpoint
            ? 'colorPalette.contrast'
            : !inMonth
              ? 'fg.subtle'
              : undefined;

          return (
            <Box
              key={day.toISOString()}
              as="button"
              tabIndex={inMonth ? 0 : -1}
              aspectRatio="1"
              display="flex"
              alignItems="center"
              justifyContent="center"
              fontSize="sm"
              padding="2xs"
              borderRadius="none"
              // `bgColor` (not `bg`): the `background` shorthand resets
              // `background-clip` back to border-box, defeating the inset.
              backgroundClip="content-box"
              cursor={inMonth ? 'pointer' : 'default'}
              color={dayColor}
              bgColor={
                isEndpoint ? 'colorPalette.solid' : inRange ? 'colorPalette.muted' : undefined
              }
              _hover={
                inMonth
                  ? { bgColor: isEndpoint ? 'colorPalette.emphasized' : 'bg.subtle' }
                  : undefined
              }
              onClick={() => inMonth && onDaySelect(day)}
              onKeyDown={(e) => handleKeyDown(e, day)}
              aria-label={format(day, 'MMMM d, yyyy')}
            >
              {format(day, 'd')}
            </Box>
          );
        })}
      </Grid>
    </Box>
  );
}
