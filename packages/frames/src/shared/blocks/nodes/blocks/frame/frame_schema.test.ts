import { describe, expect, test } from 'vitest';
import { blocksDocument } from '@noemata/frames-schema/schema_documents.ts';
// Registers the Block schema that the validated schema references.
import '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import {
  blockFrameInputSchema,
  frameReferenceSchema,
} from '@noemata/frames-schema/blocks/nodes/blocks/frame/frame_schema.ts';

/**
 * `@block/frame` accepts either reference form — a `{ route, params }` pattern or a
 * concrete `{ frame_id }` — plain, with an explicit `block`, or with an
 * inline `@block/...` child (the `WithBlock` form). The `oneOf` must match each
 * exactly once, so every plain branch is closed and rejects stray keys — and the
 * two forms must stay mutually exclusive rather than both matching a mixed object.
 */
describe('blockFrameInputSchema', () => {
  const validator = blocksDocument.toValidator({ root: blockFrameInputSchema });
  const validate = (value: unknown): boolean => validator.validate(value).valid;

  const cases: Array<[string, unknown, boolean]> = [
    // A reference with no child renders nothing, so the schema rejects it.
    ['plain { route }', { route: 'services' }, false],
    ['plain { route, params }', { route: 'services/{Name}', params: { Name: 'web' } }, false],
    [
      '{ route, params } with an explicit block',
      { route: 'services/{Name}', params: { Name: 'web' }, block: { '@block/text': 'hi' } },
      true,
    ],
    ['explicit block', { route: 'services', block: { '@block/text': 'hi' } }, true],
    ['inline @block child', { route: 'services', '@block/text': 'hi' }, true],
    ['plain { frame_id }', { frame_id: 'services/checkout' }, false],
    [
      '{ frame_id } with an explicit block',
      { frame_id: 'services/checkout', block: { '@block/text': 'hi' } },
      true,
    ],
    [
      '{ frame_id } with an inline @block child',
      { frame_id: 'services/checkout', '@block/text': 'hi' },
      true,
    ],
    [
      '{ frame_id } from an expression',
      { frame_id: { '@expr/get': 'subject' }, block: { '@block/text': 'hi' } },
      true,
    ],
    ['an empty frame_id', { frame_id: '', block: { '@block/text': 'hi' } }, false],
    ['missing route', { block: { '@block/text': 'hi' } }, false],
    ['unknown key (typo)', { route: 'services', bock: {} }, false],
    ['both route and frame_id', { route: 'services/{Name}', frame_id: 'services/web' }, false],
    ['params on the frame id form', { frame_id: 'services/web', params: { Name: 'web' } }, false],
  ];

  test.each(cases)('%s', (_name, value, expected) => {
    expect(validate(value)).toBe(expected);
  });
});

describe('frameReferenceSchema', () => {
  const validator = blocksDocument.toValidator({ root: frameReferenceSchema });
  const validate = (value: unknown): boolean => validator.validate(value).valid;

  const cases: Array<[string, unknown, boolean]> = [
    ['bare route string', 'services/checkout', true],
    ['route form', { route: 'services/{Name}', params: { Name: 'web' } }, true],
    ['frame id form', { frame_id: 'services/checkout' }, true],
    ['frame id form from an expression', { frame_id: { '@expr/get': 'subject' } }, true],
    // A `@block/*` child belongs to `@block/frame`, not to a bare reference
    // (`@block/context`'s `frame` option takes this schema).
    ['a child on a reference', { route: 'services', '@block/text': 'hi' }, false],
  ];

  test.each(cases)('%s', (_name, value, expected) => {
    expect(validate(value)).toBe(expected);
  });
});
