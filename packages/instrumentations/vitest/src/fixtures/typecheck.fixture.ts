import { expectTypeOf, it } from 'vitest';

it('checks a type', () => {
  expectTypeOf<number>().toEqualTypeOf<number>();
});
