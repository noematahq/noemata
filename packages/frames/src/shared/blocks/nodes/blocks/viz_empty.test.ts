import { describe, expect, test } from 'vitest';
import { blocksDocument } from '@noemata/frames-schema/schema_documents.ts';
// Registers the Block schema that the validated schema references.
import '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { vizEmptyElement } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty.ts';
import { vizEmptySchema } from '@noemata/frames-schema/blocks/nodes/blocks/viz_empty.ts';

/**
 * `VizEmpty` is a two-arm union — a message (plain or expression) or a block.
 * The `oneOf` must match each arm exactly once: a block is not expression-
 * shaped, so it must not fall through to the string arm, and vice versa.
 */
describe('vizEmptySchema', () => {
  const validator = blocksDocument.toValidator({ root: vizEmptySchema });
  const validate = (value: unknown): boolean => validator.validate(value).valid;

  const cases: Array<[string, unknown, boolean]> = [
    ['literal message', 'No rows in this window.', true],
    ['expression message', { '@expr/get': 'empty_reason' }, true],
    ['block', { '@block/link': { route: { route: 'docs', text: 'Set up the collector' } } }, true],
    ['legacy { message } object', { message: 'No rows' }, false],
    ['legacy { block } object', { block: { '@block/text': 'hi' } }, false],
    ['number', 42, false],
  ];

  test.each(cases)('%s', (_name, value, expected) => {
    expect(validate(value)).toBe(expected);
  });
});

describe('vizEmptyElement', () => {
  const block = { '@block/text': 'Set up the collector' };

  test('is the emptiness verdict — nothing to render while there is data', () => {
    expect(vizEmptyElement(block, undefined, 'No rows', false)).toBeNull();
    expect(vizEmptyElement('No rows here', 'No rows here', 'No rows', false)).toBeNull();
    expect(vizEmptyElement(undefined, undefined, 'No rows', false)).toBeNull();
  });

  test('carries the authored message once empty', () => {
    expect(vizEmptyElement('No rows here', 'No rows here', 'No rows', true)).toEqual({
      '@element/empty': { message: 'No rows here' },
    });
  });

  test("falls back to the block's own default when nothing was authored", () => {
    expect(vizEmptyElement(undefined, undefined, 'No rows', true)).toEqual({
      '@element/empty': { message: 'No rows' },
    });
  });

  test('carries the block arm as the call-to-action, under the default message', () => {
    expect(vizEmptyElement(block, undefined, 'No rows', true)).toEqual({
      '@element/empty': { message: 'No rows', children: { block } },
    });
  });
});
