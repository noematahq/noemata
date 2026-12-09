import { expectTypeOf, test } from 'vitest';
import type { ParsedArgs } from './types.ts';

test('conditional options retain their parsed value types', () => {
  type Values = ParsedArgs<{
    frame?: { type: 'string'; multiple: true };
    round?: { type: 'boolean'; default: true };
  }>['values'];
  expectTypeOf<Values['frame']>().toEqualTypeOf<string[] | undefined>();
  expectTypeOf<Values['round']>().toEqualTypeOf<boolean | undefined>();
  expectTypeOf<Values['frame']>().not.toExtend<string>();
});
