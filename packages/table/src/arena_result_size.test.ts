import { expect, it } from 'vitest';
import { ArenaResultSize } from './arena_result_size.ts';

it('follows a larger result at once and a smaller result by one 64th per result', () => {
  const size = new ArenaResultSize();
  const sizes = [6_400, 64_000, 6_400, 6_400, 64_000, 128_000].map((needed) => {
    size.record(needed);
    return size.bytes;
  });
  expect(sizes).toEqual([6_400, 64_000, 63_000, 62_016, 64_000, 128_000]);
});
