import { describe, expect, test } from 'vitest';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import { normalizeChildren } from './normalize_children.ts';

describe('normalizeChildren', () => {
  test('returns null for undefined', () => {
    expect(normalizeChildren(undefined)).toBe(null);
  });

  test('wraps single block in a map with key "0"', () => {
    const block: AbstractBlock = { '@block/line': {} };
    const result = normalizeChildren(block);
    expect(result).toEqual(new Map([['0', block]]));
  });

  test('maps array children by index', () => {
    const a: AbstractBlock = { '@block/a': {} };
    const b: AbstractBlock = { '@block/b': {} };
    const result = normalizeChildren([a, b]);
    expect(result).toEqual(
      new Map([
        ['0', a],
        ['1', b],
      ]),
    );
  });

  test('returns null for empty array', () => {
    expect(normalizeChildren([])).toBe(null);
  });

  test('maps record children by key', () => {
    const header: AbstractBlock = { '@block/header': {} };
    const body: AbstractBlock = { '@block/body': {} };
    const result = normalizeChildren({ header, body });
    expect(result).toEqual(
      new Map([
        ['header', header],
        ['body', body],
      ]),
    );
  });

  test('returns null for empty record', () => {
    expect(normalizeChildren({})).toBe(null);
  });

  test('traverses nested arrays with compound keys', () => {
    const a: AbstractBlock = { '@block/a': {} };
    const b: AbstractBlock = { '@block/b': {} };
    const c: AbstractBlock = { '@block/c': {} };

    // Simulate { header: [a, b], rows: [[c]] }
    const result = normalizeChildren({
      header: [a, b],
      rows: [[c]],
    } as any);

    expect(result).toEqual(
      new Map([
        ['header/0', a],
        ['header/1', b],
        ['rows/0/0', c],
      ]),
    );
  });

  test('traverses deeply nested records', () => {
    const a: AbstractBlock = { '@block/a': {} };
    const b: AbstractBlock = { '@block/b': {} };

    const result = normalizeChildren({
      section: { title: a, body: b },
    } as any);

    expect(result).toEqual(
      new Map([
        ['section/title', a],
        ['section/body', b],
      ]),
    );
  });

  test('skips non-block/non-element values in nested structures', () => {
    const a: AbstractBlock = { '@block/a': {} };

    const result = normalizeChildren({
      header: [a],
      label: 'plain string',
      count: 42,
    } as any);

    // Only the block is extracted; primitives are ignored
    expect(result).toEqual(new Map([['header/0', a]]));
  });

  test('returns null when nested structure has no blocks', () => {
    const result = normalizeChildren({
      header: ['plain', 'strings'],
      count: 42,
    } as any);

    expect(result).toBe(null);
  });
});
