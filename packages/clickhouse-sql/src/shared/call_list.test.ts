import { expect, it } from 'vitest';
import { parseCallList } from './call_list.ts';

it('reads names with optional arguments and reports the offset of other text', () => {
  expect({
    codecs: parseCallList('Delta(8), ZSTD(1)'),
    bare: parseCallList('minmax'),
    named: parseCallList("text(tokenizer = 'splitByNonAlpha', separators = [',', ')'])"),
    empty: parseCallList(''),
    trailing: parseCallList('ZSTD(1)) ENGINE = Memory'),
    unclosed: parseCallList('bloom_filter(0.01'),
    quote: parseCallList("text('a)"),
    crossed: parseCallList('set([1)]'),
    separator: parseCallList('Delta,'),
  }).toEqual({
    codecs: {
      items: [
        { name: 'Delta', arguments: '8', text: 'Delta(8)' },
        { name: 'ZSTD', arguments: '1', text: 'ZSTD(1)' },
      ],
    },
    bare: { items: [{ name: 'minmax', arguments: null, text: 'minmax' }] },
    named: {
      items: [
        {
          name: 'text',
          arguments: "tokenizer = 'splitByNonAlpha', separators = [',', ')']",
          text: "text(tokenizer = 'splitByNonAlpha', separators = [',', ')'])",
        },
      ],
    },
    empty: { failure: { reason: 'expected a name', offset: 0 } },
    trailing: { failure: { reason: 'unexpected trailing input', offset: 7 } },
    unclosed: { failure: { reason: 'expected )', offset: 17 } },
    quote: { failure: { reason: 'unreadable token', offset: 5 } },
    crossed: { failure: { reason: 'unbalanced bracket', offset: 6 } },
    separator: { failure: { reason: 'expected a name', offset: 6 } },
  });
});
