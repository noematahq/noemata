import { describe, expect, test } from 'vitest';
import { collectUsedTypes, mergeUsedTypes } from './used_fragment_types.ts';

function serialize(types: ReturnType<typeof collectUsedTypes>) {
  return {
    blocks: [...types.blocks].sort(),
    elements: [...types.elements].sort(),
    expressions: [...types.expressions].sort(),
  };
}

describe('collectUsedTypes', () => {
  test('collects fragment types from a nested templates subtree', () => {
    const templates = {
      blocks: {
        card: {
          reference: { '@block/table': { value: { '@expr/get': 'count' } } },
        },
        badge: { reference: { '@element/badge': { label: 'x' } } },
      },
    };
    expect(serialize(collectUsedTypes(templates))).toEqual({
      blocks: ['@block/table'],
      elements: ['@element/badge'],
      expressions: ['@expr/get'],
    });
  });

  test('collects withBlock-shorthand properties inside multi-key objects', () => {
    // A `@`-typed property inside a larger object is the `withBlock` /
    // `withExpression` shorthand — its reducer must be preloaded like any
    // single-key fragment's, or it lazy-loads mid-render (a content jump).
    const value = {
      '@block/context': {
        extend: { greeting: 'hello' },
        '@block/grid': { items: [{ '@block/text': 'hi' }] },
      },
    };
    expect(serialize(collectUsedTypes(value))).toEqual({
      blocks: ['@block/context', '@block/grid', '@block/text'],
      elements: [],
      expressions: [],
    });
  });

  test('returns empty sets for undefined / non-fragment input', () => {
    expect(serialize(collectUsedTypes(undefined))).toEqual({
      blocks: [],
      elements: [],
      expressions: [],
    });
  });
});

describe('mergeUsedTypes', () => {
  test('unions blocks, elements, and expressions across parts', () => {
    const merged = mergeUsedTypes([
      collectUsedTypes({ '@block/grid': { items: [{ '@block/stat': {} }] } }),
      collectUsedTypes({ '@expr/query': {} }),
    ]);
    expect(serialize(merged)).toEqual({
      blocks: ['@block/grid', '@block/stat'],
      elements: [],
      expressions: ['@expr/query'],
    });
  });
});
