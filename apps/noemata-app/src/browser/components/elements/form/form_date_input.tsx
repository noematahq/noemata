import { Box, Button, HStack, Input, Popover, Portal, Separator } from '@chakra-ui/react';
import { UTCDate } from '@date-fns/utc/date';
import { addDays } from 'date-fns/addDays';
import { format } from 'date-fns/format';
import { startOfDay } from 'date-fns/startOfDay';
import { useState } from 'react';
import { isISODate } from '@noemata/std/iso_date.ts';
import { TimerangeCalendar } from '../timerange/timerange_calendar.tsx';

/** The -1px gutter overlaps the popover's top border with the input's bottom border. */
const POSITIONING = { placement: 'bottom-start', gutter: -1 } as const;

/** The calendar day that `value` names, or today for text that is not an ISO date. */
function dayOf(value: string): UTCDate {
  const parsed = isISODate(value) ? new UTCDate(value) : new UTCDate();
  return startOfDay(parsed);
}

/**
 * An ISO date input with a calendar: typing accepts a date or a date-time
 * with a zone, and the calendar picks a single UTC day. The calendar keeps a
 * draft until Apply.
 */
export function FormDateInput({
  value,
  setValue,
  disabled,
  invalid,
}: {
  value: string;
  setValue(value: string): void;
  disabled: boolean;
  invalid: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() => dayOf(value));
  const [displayedMonth, setDisplayedMonth] = useState(() => dayOf(value));
  const [calendarView, setCalendarView] = useState<'month' | 'year'>('month');

  const openPicker = () => {
    const day = dayOf(value);
    setDraft(day);
    setDisplayedMonth(day);
    setCalendarView('month');
    setOpen(true);
  };

  return (
    <Popover.Root
      open={open}
      onOpenChange={(details) => (details.open ? openPicker() : setOpen(false))}
      positioning={POSITIONING}
      lazyMount
      unmountOnExit
    >
      <Popover.Anchor asChild>
        <Input
          size="sm"
          value={value}
          placeholder="YYYY-MM-DD"
          disabled={disabled}
          aria-invalid={invalid || undefined}
          onChange={(event) => setValue(event.target.value)}
          onFocus={() => {
            if (!open) {
              openPicker();
            }
          }}
        />
      </Popover.Anchor>
      <Portal>
        <Popover.Positioner>
          <Popover.Content width="auto">
            <Box padding="lg">
              <TimerangeCalendar
                displayedMonth={displayedMonth}
                calendarView={calendarView}
                rangeStart={draft.getTime()}
                rangeEnd={addDays(draft, 1).getTime()}
                onDisplayedMonthChange={setDisplayedMonth}
                onCalendarViewChange={setCalendarView}
                onDaySelect={(day) => {
                  setDraft(startOfDay(day));
                  setDisplayedMonth(day);
                }}
              />
            </Box>
            <Separator />
            <HStack justify="flex-end" gap="sm" p="md">
              <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  setValue(format(draft, 'yyyy-MM-dd'));
                  setOpen(false);
                }}
              >
                Apply
              </Button>
            </HStack>
          </Popover.Content>
        </Popover.Positioner>
      </Portal>
    </Popover.Root>
  );
}
