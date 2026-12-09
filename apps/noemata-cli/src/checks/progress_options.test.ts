import { describe, expect, test } from 'vitest';
import { parseProgress } from './progress_options.ts';

describe('parseProgress', () => {
  test('defaults to spinner on a TTY and lines otherwise; --more-progress selects lines', () => {
    expect([
      parseProgress(undefined, false, true),
      parseProgress(undefined, false, false),
      parseProgress('spinner', false, false),
      parseProgress(undefined, true, true),
    ]).toEqual([
      { mode: 'spinner', more: false },
      { mode: 'lines', more: false },
      { mode: 'spinner', more: false },
      { mode: 'lines', more: true },
    ]);
  });

  test('rejects an unknown mode and --more-progress with the spinner', () => {
    expect(() => parseProgress('dots', false, true)).toThrow(/spinner or lines/);
    expect(() => parseProgress('spinner', true, true)).toThrow(/--more-progress/);
  });
});
