import type { RunOptionsConfig } from '@noemata/app-bootstrap/types.ts';

/** The `--round-timerange` flag of commands that render frames headlessly. */
export const ROUND_TIMERANGE_FLAG_OPTIONS = {
  'round-timerange': {
    type: 'boolean',
    default: true,
    description:
      'Expand each query window to the bucket grid for its range length, as the app does (10 seconds for a 15-minute range, 15 minutes for a 24-hour range). Use --no-round-timerange to query the exact window.',
  },
} satisfies RunOptionsConfig;
