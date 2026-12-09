import { describe, expect, it } from 'vitest';
import { reuseUnchanged } from './graph_reuse.ts';

type Item = { id: string; value: number };
const same = (a: Item, b: Item) => a.value === b.value;

describe('reuseUnchanged', () => {
  it('returns the previous array when nothing changed', () => {
    const prev = [
      { id: 'a', value: 1 },
      { id: 'b', value: 2 },
    ];
    expect(
      reuseUnchanged(
        prev,
        prev.map((item) => ({ ...item })),
        same,
      ),
    ).toBe(prev);
  });

  it('keeps the previous element where it is equal and takes the new one where it is not', () => {
    const prev = [
      { id: 'a', value: 1 },
      { id: 'b', value: 2 },
    ];
    const next = [
      { id: 'a', value: 1 },
      { id: 'b', value: 3 },
    ];
    const merged = reuseUnchanged(prev, next, same);

    expect(merged).not.toBe(prev);
    expect(merged[0]).toBe(prev[0]);
    expect(merged[1]).toBe(next[1]);
  });

  it('follows the order and membership of the new elements', () => {
    const prev = [
      { id: 'a', value: 1 },
      { id: 'b', value: 2 },
    ];
    const next = [
      { id: 'c', value: 5 },
      { id: 'a', value: 1 },
    ];
    const merged = reuseUnchanged(prev, next, same);

    expect(merged.map((item) => item.id)).toEqual(['c', 'a']);
    expect(merged[1]).toBe(prev[0]);
  });
});
