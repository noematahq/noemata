import { expect, it } from 'vitest';
import { formatElapsed } from './phase.ts';

it('formats elapsed time in seconds, then minutes and padded seconds', () => {
  expect([400, 7_200, 59_400, 65_000, 600_000].map(formatElapsed)).toEqual([
    '0s',
    '7s',
    '59s',
    '1m05s',
    '10m00s',
  ]);
});
