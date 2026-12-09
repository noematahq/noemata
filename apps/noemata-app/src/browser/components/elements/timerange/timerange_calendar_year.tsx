import { Box, Button, Grid, HStack, Text } from '@chakra-ui/react';
import { UTCDate } from '@date-fns/utc/date';
import { format } from 'date-fns/format';
import { setMonth } from 'date-fns/setMonth';
import { LuChevronLeft, LuChevronRight } from 'react-icons/lu';
import { IconButton } from '../../../ui/icon_button.tsx';

const MONTHS = Array.from({ length: 12 }, (_, i) => i);

interface TimerangeCalendarYearProps {
  displayedYear: number;
  onYearChange: (year: number) => void;
  onMonthSelect: (month: UTCDate) => void;
}

export function TimerangeCalendarYear({
  displayedYear,
  onYearChange,
  onMonthSelect,
}: TimerangeCalendarYearProps) {
  const baseDate = new UTCDate(displayedYear, 0, 1);

  return (
    <Box>
      <HStack justify="space-between" mb="sm">
        <IconButton
          aria-label="Previous year"
          size="xs"
          variant="ghost"
          onClick={() => onYearChange(displayedYear - 1)}
        >
          <LuChevronLeft />
        </IconButton>
        <Text fontWeight="medium" fontSize="sm">
          {displayedYear}
        </Text>
        <IconButton
          aria-label="Next year"
          size="xs"
          variant="ghost"
          onClick={() => onYearChange(displayedYear + 1)}
        >
          <LuChevronRight />
        </IconButton>
      </HStack>
      <Grid templateColumns="repeat(3, 1fr)" gap="xs">
        {MONTHS.map((monthIndex) => {
          const monthDate = setMonth(baseDate, monthIndex);
          return (
            <Button
              key={monthIndex}
              size="sm"
              variant="ghost"
              onClick={() => onMonthSelect(monthDate)}
            >
              {format(monthDate, 'MMM')}
            </Button>
          );
        })}
      </Grid>
    </Box>
  );
}
