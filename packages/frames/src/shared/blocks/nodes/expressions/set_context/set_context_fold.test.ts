import { expect, it } from 'vitest';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { rewriteSetContextEntries } from './set_context_fold.ts';

const from: Expression = { '@expr/literal': 1 };

it('applies inherited sources and preserves explicit sources', () => {
  expect(
    rewriteSetContextEntries(
      {
        filtered: { '@expr/filter': { where: 'x > 1' } },
        captured: { '@expr/pipeline': { steps: [] } },
        configured: { '@expr/pipeline': { from: { '@expr/get': 'config' }, steps: [] } },
        parsed: { '@expr/use': '#parse' },
      },
      from,
    ),
  ).toEqual({
    filtered: { '@expr/filter': [from, { where: 'x > 1' }] },
    captured: { '@expr/pipeline': [from, { steps: [] }] },
    configured: { '@expr/pipeline': { from: { '@expr/get': 'config' }, steps: [] } },
    parsed: { '@expr/use': [from, '#parse'] },
  });
});
