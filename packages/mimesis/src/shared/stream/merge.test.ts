import { describe, expect, it } from 'vitest';
import { collect } from './collect.ts';
import { merge } from './merge.ts';

async function* fromArray<T>(items: T[], delayMs = 0): AsyncIterable<T> {
  for (const item of items) {
    if (delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
    yield item;
  }
}

describe('merge', () => {
  it('drains all sources to completion', async () => {
    const merged = merge(fromArray([1, 2, 3]), fromArray([10, 20]));
    const out = await collect(merged);
    expect(out.sort((a, b) => a - b)).toEqual([1, 2, 3, 10, 20]);
  });

  it('emits nothing for zero sources', async () => {
    await expect(collect(merge<number>())).resolves.toEqual([]);
  });

  it('preserves per-source order while interleaving', async () => {
    const merged = merge(fromArray(['a1', 'a2', 'a3']), fromArray(['b1', 'b2']));
    const out = await collect(merged);
    const aIdx = out.filter((x) => x.startsWith('a')).map((x) => out.indexOf(x));
    const bIdx = out.filter((x) => x.startsWith('b')).map((x) => out.indexOf(x));
    expect(aIdx).toEqual([...aIdx].sort((x, y) => x - y));
    expect(bIdx).toEqual([...bIdx].sort((x, y) => x - y));
  });
});
