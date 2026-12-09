import { describe, expect, it } from 'vitest';
import { share } from './share.ts';

describe('share', () => {
  it('keeps partial shares off 0% and 100%', () => {
    expect([
      share(0, 0),
      share(0, 10),
      share(1, 1000),
      share(5, 10),
      share(999, 1000),
      share(10, 10),
    ]).toEqual(['–', '0%', '<1%', '50%', '>99%', '100%']);
  });
});
