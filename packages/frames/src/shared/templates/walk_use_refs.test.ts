import { expect, test } from 'vitest';
import { visitTemplateUses } from './walk_use_refs.ts';

const from = { '@expr/use': '#source' };
const as = {
  as: { '@expr/use': '#parse_as' },
  from: { '@expr/use': '#parse_from' },
  columns: { '@expr/use': '#parse_columns' },
};

test.each([
  { '@expr/map': { from, as } },
  { '@expr/map': [from, { as }] },
  { '@expr/pipeline': [from, { '@expr/map': { as } }] },
])('finds map source and every column template: %j', (expression) => {
  const refs: Record<string, string> = {};
  visitTemplateUses(expression, (ref, kind) => {
    refs[ref] = kind;
  });
  expect(refs).toEqual({
    '#source': 'expression',
    '#parse_as': 'expression',
    '#parse_from': 'expression',
    '#parse_columns': 'expression',
  });
});

test('finds references in pipeline sources, steps, and context entries', () => {
  const refs: Record<string, string> = {};
  visitTemplateUses(
    {
      '@expr/pipeline': {
        from: { '@expr/use': '#source' },
        steps: [
          { '@expr/use': '#first' },
          {
            '@expr/set_context': {
              entries: {
                parsed: { '@expr/use': '#parse' },
                other: {
                  '@expr/pipeline': {
                    from: { '@expr/use': '#value' },
                    steps: [{ '@expr/use': '#last' }],
                  },
                },
              },
            },
          },
        ],
      },
    },
    (ref, kind) => {
      refs[ref] = kind;
    },
  );
  expect(refs).toEqual({
    '#source': 'expression',
    '#first': 'expression',
    '#parse': 'expression',
    '#value': 'expression',
    '#last': 'expression',
  });
});

test('data field names do not change reference identity', () => {
  const refs: Record<string, string> = {};
  visitTemplateUses(
    {
      '@expr/resolve': {
        steps: [{ '@expr/use': '#first' }, { '@expr/use': '#second' }],
        as: { '@expr/use': '#third' },
        ignored: { '@expr/literal': { '@expr/use': '#data' } },
      },
    },
    (ref, kind) => {
      refs[ref] = kind;
    },
  );
  expect(refs).toEqual({ '#first': 'expression', '#second': 'expression', '#third': 'expression' });
});
