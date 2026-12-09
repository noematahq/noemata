import { describe, expect, test } from 'vitest';
import { blocksDocument } from '@noemata/frames-schema/schema_documents.ts';
import { blockUseInputSchema } from '@noemata/frames-schema/blocks/nodes/blocks/use/use_schema.ts';

/**
 * `@block/use` accepts a bare ref or `{ ref, params, id }`. `id` names the use
 * site; `params` is free-form, so the object form has to stay closed for a
 * misspelled key to be caught.
 */
describe('blockUseInputSchema', () => {
  const validator = blocksDocument.toValidator({ root: blockUseInputSchema });
  const validate = (value: unknown): boolean => validator.validate(value).valid;

  const cases: Array<[string, unknown, boolean]> = [
    ['bare ref', '#/block/card', true],
    ['ref object', { ref: '#/block/card' }, true],
    ['ref object with params', { ref: '#/block/card', params: { name: 'checkout' } }, true],
    ['ref object with id', { ref: '#/block/card', id: 'requests_recent' }, true],
    [
      'ref object with params and id',
      { ref: '#/block/card', params: { name: 'checkout' }, id: 'requests_recent' },
      true,
    ],
    ['id with no ref', { id: 'requests_recent' }, false],
    ['malformed id', { ref: '#/block/card', id: 'not a valid id' }, false],
    ['unknown property', { ref: '#/block/card', name: 'x' }, false],
  ];

  test.each(cases)('%s', (_name, value, expected) => {
    expect(validate(value)).toBe(expected);
  });
});
