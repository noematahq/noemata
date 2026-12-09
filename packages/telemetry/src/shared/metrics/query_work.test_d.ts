import { expectTypeOf, test } from 'vitest';
import { measureQueryWork } from './query_work.ts';

test('only synchronous callbacks can be timed as CPU work', () => {
  expectTypeOf(measureQueryWork<number>)
    .parameter(1)
    .toEqualTypeOf<() => number>();
  expectTypeOf(measureQueryWork<Promise<number>>)
    .parameter(1)
    .toEqualTypeOf<() => never>();
});
