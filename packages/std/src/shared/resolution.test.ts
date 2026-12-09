import { describe, expect, it } from 'vitest';
import {
  formatResolution,
  parseResolution,
  parseTimeInterval,
  type Resolution,
} from './resolution.ts';

describe('parseTimeInterval', () => {
  it.each([
    ['5m', { value: 5, unit: 'minutes' }],
    ['-1d', { value: -1, unit: 'days' }],
    ['2M', { value: 2, unit: 'months' }],
    ['500ms', { value: 500, unit: 'milliseconds' }],
  ])('parses %s', (text, interval) => {
    expect(parseTimeInterval(text)).toEqual(interval);
  });

  it.each(['high', '5 m', '5x', '', 'm'])('returns undefined for %j', (text) => {
    expect(parseTimeInterval(text)).toBeUndefined();
  });
});

describe('parseResolution', () => {
  const resolutions: Resolution[] = [
    'low',
    'high',
    { interval: { value: 5, unit: 'minutes' } },
    { high: { min_interval: { value: 1, unit: 'minutes' } } },
    { low: { max_interval: { value: 1, unit: 'hours' } } },
    {
      high: {
        min_interval: { value: 30, unit: 'seconds' },
        max_interval: { value: 1, unit: 'days' },
      },
    },
  ];

  it.each(resolutions)('inverts formatResolution for %j', (resolution) => {
    expect(parseResolution(formatResolution(resolution))).toEqual(resolution);
  });

  it.each(['medium', 'high[]', 'high[1m]', 'high[>=soon]', '5m[>=1m]', ''])(
    'returns undefined for %j',
    (label) => {
      expect(parseResolution(label)).toBeUndefined();
    },
  );
});
