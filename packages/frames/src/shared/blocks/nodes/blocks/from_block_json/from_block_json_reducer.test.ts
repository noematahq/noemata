import { describe, expect, test } from 'vitest';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { innermostErrorMessage } from '../../testing/innermost_error_message.ts';
import { blocksFromJSON } from './from_block_json_reducer.ts';
import { InvalidBlockJSONError } from './from_block_json_errors.ts';

describe('blocksFromJSON', () => {
  test('returns a block or a list of blocks given as values or as JSON text', () => {
    const text = { '@block/text': 'a' };
    expect(blocksFromJSON(text)).toEqual(text);
    expect(blocksFromJSON([text, text])).toEqual([text, text]);
    expect(blocksFromJSON(JSON.stringify(text))).toEqual(text);
  });

  test('holds no blocks for null and undefined', () => {
    expect(blocksFromJSON(null)).toBeNull();
    expect(blocksFromJSON(undefined)).toBeNull();
  });

  test.each([
    ['a plain object', { title: 'x' }],
    ['a list holding a non-block', [{ '@block/text': 'a' }, 1]],
    ['an expression', { '@expr/get': 'x' }],
    ['malformed JSON text', '{"@block/text"'],
  ])('rejects %s', (_name, value) => {
    expect(() => blocksFromJSON(value)).toThrow(InvalidBlockJSONError);
  });
});

/** Extracts text and empty-state messages from a snapshot, or its innermost error message. */
function texts(node: SnapshotNode | null): string[] {
  if (node === null || typeof node !== 'object') {
    return [];
  }
  if (node.error !== undefined) {
    return [`error: ${innermostErrorMessage(node.error)}`];
  }
  if (node.type === '@element/text') {
    return [String(node.props?.text)];
  }
  const own = node.type === '@element/empty' ? [`empty: ${String(node.props?.message)}`] : [];
  const children: unknown = node.props?.children;
  const nested = Array.isArray(children)
    ? children
    : children !== null && typeof children === 'object' && !('type' in children)
      ? Object.values(children)
      : [children];
  return [...own, ...nested.flatMap((child) => texts((child ?? null) as SnapshotNode | null))];
}

/** Renders `value` through `@block/from_block_json`, in the `{ value, empty }` form when `empty` is set. */
async function render(value: unknown, empty?: unknown): Promise<string[]> {
  const engine = await createTestEngine();
  const source = { '@expr/get_context': 'definition' };
  try {
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: { definition: { '@expr/literal': value } },
        '@block/from_block_json': empty === undefined ? source : { value: source, empty },
      },
    } as AbstractBlock);
    return texts(snapshot.root);
  } finally {
    engine.dispose();
  }
}

describe('@block/from_block_json', () => {
  test('renders the blocks its expression resolves to', async () => {
    expect(
      await render([
        { '@block/text': 'first' },
        {
          '@block/context': {
            extend: { n: { '@expr/literal': 'second' } },
            '@block/text': { '@expr/get': 'n' },
          },
        },
      ]),
    ).toEqual(['first', 'second']);
  });

  test('renders a block given as JSON text', async () => {
    expect(await render(JSON.stringify({ '@block/text': 'from text' }))).toEqual(['from text']);
  });

  test('renders nothing for null', async () => {
    expect(await render(null)).toEqual([]);
  });

  test.each([
    ['null', null],
    ['an empty list', []],
  ])('shows the empty state when the value is %s', async (_name, value) => {
    expect(await render(value, 'Nothing here.')).toEqual(['empty: Nothing here.']);
    expect(await render(value, { '@block/text': 'Set one up' })).toEqual([
      'empty: Nothing to show.',
      'Set one up',
    ]);
  });

  test('renders the blocks of the { value, empty } form when the value holds some', async () => {
    expect(await render({ '@block/text': 'present' }, 'Nothing here.')).toEqual(['present']);
  });

  test('fails for a value that holds no block', async () => {
    expect(await render({ title: 'x' })).toEqual([
      'error: @block/from_block_json expected a block, a list of blocks, or JSON text holding one, but got Object.',
    ]);
  });
});
