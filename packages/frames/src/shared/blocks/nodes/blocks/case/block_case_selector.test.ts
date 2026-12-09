import { expect, test } from 'vitest';
import { blockCaseSelector } from './block_case_selector.ts';

const text = (value: string) => ({ '@block/text': value });
const from = { '@expr/get': 'v' };

test('wraps every block of a lookup or `when` case in `@expr/literal`', () => {
  expect({
    lookup: blockCaseSelector({
      lookup: { from, cases: { ok: text('ok') }, null: text('none'), default: text('other') },
    }),
    when: blockCaseSelector({
      when: { from, branches: [{ is: { equals: 1 }, then: text('one') }], else: text('other') },
    }),
  }).toEqual({
    lookup: {
      lookup: {
        from,
        cases: { ok: { '@expr/literal': text('ok') } },
        null: { '@expr/literal': text('none') },
        default: { '@expr/literal': text('other') },
      },
    },
    when: {
      when: {
        from,
        branches: [{ is: { equals: 1 }, then: { '@expr/literal': text('one') } }],
        else: { '@expr/literal': text('other') },
      },
    },
  });
});
