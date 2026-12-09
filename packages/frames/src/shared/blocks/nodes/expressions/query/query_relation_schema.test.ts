import { expect, test } from 'vitest';
import { blocksDocument } from '@noemata/frames-schema/schema_documents.ts';
import { exprQuerySchema } from '@noemata/frames-schema/blocks/nodes/expressions/query/query_schema.ts';

const validator = blocksDocument.toValidator({ root: exprQuerySchema });
const valid = (body: unknown): boolean => validator.validate({ '@expr/query': body }).valid;

/** A relation position holding `relation`: `from`, a union arm, or a join target's `from`. */
const POSITIONS: Record<string, (relation: unknown) => unknown> = {
  from: (relation) => ({ from: relation }),
  'a union arm': (relation) => ({ union_all: ['events', relation] }),
  "a join target's from": (relation) => ({
    from: 'events',
    left_join: { from: relation, using: 'id' },
  }),
};

const caseOf = (cases: Record<string, unknown>, fallback: unknown) => ({
  '@expr/case': { lookup: { from: { '@expr/get': 'mode' }, cases, default: fallback } },
});

test.each(
  Object.entries(POSITIONS).flatMap(([position, at]) => [
    [position, 'a context read', at({ '@expr/get': 'section_table' }), true],
    [position, 'a table-producing expression', at({ '@expr/query': 'SELECT 1' }), true],
    [
      position,
      'case branches that are relations',
      at(caseOf({ a: 'events', b: { query: { from: 'spans' } } }, 'numbers(10)')),
      true,
    ],
    [position, 'a case branch that is a number', at(caseOf({ a: 'events' }, 42)), false],
    [position, 'an expression that returns an array', at({ '@expr/concat': [] }), false],
  ]),
)('%s: %s is %s', (_position, _label, body, expected) => {
  expect(valid(body)).toBe(expected);
});
