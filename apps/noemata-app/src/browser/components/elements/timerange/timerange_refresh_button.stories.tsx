import { useState } from 'react';
import { Stack, Text } from '@chakra-ui/react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import { resolveRelativeTimerange } from '@noemata/std/timerange/timerange_utils.ts';
import { TimerangeRefreshButton } from './timerange_refresh_button.tsx';

const meta = preview.meta({
  title: '@element/timerange',
  component: TimerangeRefreshButton,
  parameters: { layout: 'centered' },
});

/**
 * Drives the button with local state so clicking it re-materializes a
 * "Last 15 minutes" window against a fresh now — clearing the stale cue.
 */
function RefreshDemo({ initial }: { initial: Timerange }) {
  const [timerange, setTimerange] = useState<Timerange>(initial);
  return (
    <Stack gap="sm" align="flex-start">
      <TimerangeRefreshButton
        timerange={timerange}
        open={false}
        onRefresh={() =>
          setTimerange(resolveRelativeTimerange({ value: -15, unit: 'minutes' }, 'now'))
        }
      />
      <Text textStyle="caption">end: {new Date(timerange.end).toISOString()}</Text>
    </Stack>
  );
}

export const RefreshFresh = meta.story({
  name: 'Refresh · tracking now (fresh)',
  render: () => {
    const now = Date.now();
    return (
      <RefreshDemo
        initial={{
          start: now - 15 * 60_000,
          end: now,
          from: { value: -15, unit: 'minutes' },
          to: 'now',
        }}
      />
    );
  },
});

export const RefreshStale = meta.story({
  name: 'Refresh · behind now (stale, lit up)',
  render: () => {
    const now = Date.now();
    // A now-tracking range whose materialized end was frozen an hour ago: the
    // button lights up amber. Clicking it re-materializes to now.
    return (
      <RefreshDemo
        initial={{
          start: now - 75 * 60_000,
          end: now - 60 * 60_000,
          from: { value: -15, unit: 'minutes' },
          to: 'now',
        }}
      />
    );
  },
});
