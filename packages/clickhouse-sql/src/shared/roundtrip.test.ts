import { describe, expect, it } from 'vitest';
import { parse } from './parser.ts';
import { print } from './print.ts';
import { verifiedRoundTrips } from './testing/fixtures.ts';

/** Replays parse/print pairs verified against ClickHouse. */
describe('verified round trips', () => {
  const pairs = verifiedRoundTrips();

  it('holds the pairs ClickHouse confirmed', () => {
    expect(pairs.length).toBeGreaterThan(600);
  });

  it.each(pairs.map((pair, index) => [index, pair] as const))(
    'pair %i prints as ClickHouse approved',
    (_index, { original, printed }) => {
      expect(print(parse(original))).toBe(printed);
      expect(print(parse(printed))).toBe(printed);
    },
  );
});
