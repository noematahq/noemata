import { describe, expect, test } from 'vitest';
import { blocksDocument } from '@noemata/frames-schema/schema_documents.ts';
import { blockFragmentInputSchema } from '@noemata/frames-schema/blocks/nodes/blocks/fragment/fragment_schema.ts';

/**
 * `@block/fragment` accepts children directly in several shapes or an `id`
 * with a single child, and no expression. The `oneOf` must match each exactly once —
 * in particular the named-child form and the record-of-children form both look
 * like objects that may carry an `id` key, and only a *string* `id` names the
 * node (a record's values are all blocks).
 */
describe('blockFragmentInputSchema', () => {
  const validator = blocksDocument.toValidator({ root: blockFragmentInputSchema });
  const validate = (value: unknown): boolean => validator.validate(value).valid;

  const cases: Array<[string, unknown, boolean]> = [
    ['single child', { '@block/text': 'hi' }, true],
    ['array children', [{ '@block/text': 'a' }, { '@block/text': 'b' }], true],
    ['record children', { header: { '@block/text': 'a' }, body: { '@block/text': 'b' } }, true],
    ['record children keyed "id"', { id: { '@block/text': 'a' } }, true],
    ['keyed child', { key: 'slot', value: { '@block/text': 'a' } }, true],
    ['null', null, true],
    ['an expression', { '@expr/state': 'a' }, false],
    ['an expression whose payload is a block', { '@expr/literal': { '@block/text': 'a' } }, false],
    ['id + inline child', { id: 'kpi_row', '@block/text': 'a' }, true],
    ['id + block child', { id: 'kpi_row', block: { '@block/text': 'a' } }, true],
    ['id with no child', { id: 'kpi_row' }, false],
    ['malformed id', { id: 'not a valid id', '@block/text': 'a' }, false],
  ];

  test.each(cases)('%s', (_name, value, expected) => {
    expect(validate(value)).toBe(expected);
  });
});
