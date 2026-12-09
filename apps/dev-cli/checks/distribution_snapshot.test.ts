import { describe, expect, it } from 'vitest';
import { formatSize, parseSize, recordedSizes } from './distribution_snapshot.mts';

describe('formatSize and parseSize', () => {
  it('round-trips the two units', () => {
    expect({
      kB: formatSize(72_400),
      MB: formatSize(63_149_000),
      parsedKB: parseSize('72 kB'),
      parsedMB: parseSize('63.1 MB'),
      unknown: parseSize('63.1 GB'),
    }).toEqual({
      kB: '72 kB',
      MB: '63.1 MB',
      parsedKB: 72_000,
      parsedMB: 63_100_000,
      unknown: undefined,
    });
  });
});

describe('recordedSizes', () => {
  it('keeps a recorded size within the tolerance of the build and replaces one beyond it', () => {
    expect(
      recordedSizes(
        {
          within: 64_300_000,
          beyond: 64_500_000,
          shrunk: 61_000_000,
          added: 9_400_000,
          unreadable: 7_000,
        },
        {
          within: '63.1 MB',
          beyond: '63.1 MB',
          shrunk: '63.1 MB',
          unreadable: 'seven kB',
          removed: '1.0 MB',
        },
      ),
    ).toEqual({
      within: '63.1 MB',
      beyond: '64.5 MB',
      shrunk: '61.0 MB',
      added: '9.4 MB',
      unreadable: '7 kB',
    });
  });
});
