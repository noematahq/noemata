import { describe, expect, test } from 'vitest';
import {
  isBlock,
  isElement,
  isNode,
  parseBlock,
  parseElement,
  parseNode,
  type AbstractElement,
  type AbstractNode,
} from '@noemata/frames/shared/blocks/runtime/node.ts';
import { type AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';

describe('parseNode', () => {
  test('parses a block node', () => {
    const node: AbstractNode = { '@block/panel': { title: 'Hello' } };
    expect(parseNode(node)).toEqual({
      kind: 'block',
      type: '@block/panel',
      props: { title: 'Hello' },
    });
  });

  test('parses an element node', () => {
    const node: AbstractNode = { '@element/text': { content: 'Hi' } };
    expect(parseNode(node)).toEqual({
      kind: 'element',
      type: '@element/text',
      props: { content: 'Hi' },
    });
  });

  test('throws on zero keys', () => {
    expect(() => parseNode({} as AbstractNode)).toThrow('expected exactly one');
  });

  test('throws on multiple keys', () => {
    expect(() => parseNode({ '@block/a': {}, '@block/b': {} } as unknown as AbstractNode)).toThrow(
      'expected exactly one',
    );
  });

  test('throws on invalid key prefix', () => {
    expect(() => parseNode({ foo: {} } as unknown as AbstractNode)).toThrow('does not start with');
  });
});

describe('isNode', () => {
  test('returns true for blocks and elements', () => {
    expect(isNode({ '@block/panel': {} })).toBe(true);
    expect(isNode({ '@element/text': {} })).toBe(true);
  });

  test('returns false for non-nodes', () => {
    expect(isNode(null)).toBe(false);
    expect(isNode(42)).toBe(false);
    expect(isNode([])).toBe(false);
    expect(isNode({})).toBe(false);
    expect(isNode({ foo: {} })).toBe(false);
    expect(isNode({ '@block/a': {}, '@block/b': {} })).toBe(false);
  });
});

describe('parseBlock (composed)', () => {
  test('parses a block', () => {
    const block: AbstractBlock = { '@block/panel': { title: 'Hello' } };
    expect(parseBlock(block)).toEqual({
      type: '@block/panel',
      props: { title: 'Hello' },
    });
  });

  test('throws on element input', () => {
    expect(() => parseBlock({ '@element/text': {} } as unknown as AbstractBlock)).toThrow(
      'Expected a block',
    );
  });
});

describe('parseElement (composed)', () => {
  test('parses an element', () => {
    const element: AbstractElement = { '@element/text': { content: 'Hi' } };
    expect(parseElement(element)).toEqual({
      type: '@element/text',
      props: { content: 'Hi' },
    });
  });

  test('throws on block input', () => {
    expect(() => parseElement({ '@block/panel': {} } as unknown as AbstractElement)).toThrow(
      'Expected an element',
    );
  });
});

describe('isBlock', () => {
  test('returns true for valid blocks', () => {
    expect(isBlock({ '@block/panel': {} })).toBe(true);
    expect(isBlock({ '@block/line': { source: 'foo' } })).toBe(true);
  });

  test('returns false for non-blocks', () => {
    expect(isBlock(null)).toBe(false);
    expect(isBlock(42)).toBe(false);
    expect(isBlock([])).toBe(false);
    expect(isBlock({})).toBe(false);
    expect(isBlock({ '@element/text': {} })).toBe(false);
    expect(isBlock({ '@block/a': {}, '@block/b': {} })).toBe(false);
  });
});

describe('isElement', () => {
  test('returns true for valid elements', () => {
    expect(isElement({ '@element/text': {} })).toBe(true);
  });

  test('returns false for non-elements', () => {
    expect(isElement(null)).toBe(false);
    expect(isElement({ '@block/panel': {} })).toBe(false);
  });
});
