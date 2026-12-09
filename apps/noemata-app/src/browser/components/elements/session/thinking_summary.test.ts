import { expect, it } from 'vitest';
import { thinkingSummary } from './thinking_summary.ts';

it('previews the first line of a thought without its title emphasis', () => {
  expect(
    [
      '**Returning pong.**',
      '**Planning the edit**\n\nThe file has two callers.',
      '__Checking the schema__',
      'The user wants a **short** answer.\nSecond line.',
      '**unbalanced',
      '',
    ].map(thinkingSummary),
  ).toEqual([
    'Returning pong.',
    'Planning the edit',
    'Checking the schema',
    'The user wants a **short** answer.',
    '**unbalanced',
    '',
  ]);
});
