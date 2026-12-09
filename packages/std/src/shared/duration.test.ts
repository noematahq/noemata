import { expect, it } from 'vitest';
import { parseDuration } from './duration.ts';

it('parses a positive integer count with a unit into milliseconds, and rejects anything else', () => {
  const outcome = (value: string) => {
    try {
      return parseDuration(value);
    } catch {
      return 'rejected';
    }
  };
  const values = ['500ms', '30s', '5m', '24h', '7d', '0s', '1.5h', '1w', '24', 'h'];
  expect(Object.fromEntries(values.map((value) => [value, outcome(value)]))).toEqual({
    '500ms': 500,
    '30s': 30_000,
    '5m': 300_000,
    '24h': 86_400_000,
    '7d': 604_800_000,
    '0s': 'rejected',
    '1.5h': 'rejected',
    '1w': 'rejected',
    '24': 'rejected',
    h: 'rejected',
  });
});
