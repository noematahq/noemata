import { describe, expect, it } from 'vitest';
import { FileDependentCache, type FileDerived } from './file_dependent_cache.ts';

describe('FileDependentCache', () => {
  it('shares one derivation among concurrent loads and caches it', async () => {
    const cache = new FileDependentCache<string>();
    let derived = 0;
    const derive = async () => {
      derived += 1;
      return { value: `v${derived}`, paths: ['a.json'] };
    };
    expect(await Promise.all([cache.load('a', derive), cache.load('a', derive)])).toEqual([
      'v1',
      'v1',
    ]);
    expect(await cache.load('a', derive)).toBe('v1');
    expect(derived).toBe(1);
  });

  it('derives again for a load that joins in-flight work whose paths changed since it started', async () => {
    const cache = new FileDependentCache<string>();
    const gate = Promise.withResolvers<void>();
    let derived = 0;
    const derive = async () => {
      derived += 1;
      const value = `v${derived}`;
      if (value === 'v1') {
        await gate.promise;
      }
      return { value, paths: ['a.json'] };
    };
    const original = cache.load('a', derive);
    cache.invalidate(new Set(['a.json']));
    const joined = cache.load('a', derive);
    gate.resolve();
    expect(await original).toBe('v1');
    expect(await joined).toBe('v2');
    expect(await cache.load('a', derive)).toBe('v2');
    expect(derived).toBe(2);
  });

  it('keeps in-flight work that an unrelated invalidation did not touch', async () => {
    const cache = new FileDependentCache<string>();
    const gate = Promise.withResolvers<void>();
    let derived = 0;
    const derive = async () => {
      derived += 1;
      await gate.promise;
      return { value: `v${derived}`, paths: ['a.json'] };
    };
    const original = cache.load('a', derive);
    cache.invalidate(new Set(['b.json']));
    const joined = cache.load('a', derive);
    gate.resolve();
    expect(await Promise.all([original, joined])).toEqual(['v1', 'v1']);
    expect(await cache.load('a', derive)).toBe('v1');
    expect(derived).toBe(1);
  });

  it('returns the dropped ids and the ids of loads in flight', async () => {
    const cache = new FileDependentCache<string>();
    const gate = Promise.withResolvers<void>();
    await cache.load('a', async () => ({ value: 'a', paths: ['a.json'] }));
    await cache.load('b', async () => ({ value: 'b', paths: ['b.json'] }));
    const pending = cache.load('c', async () => {
      await gate.promise;
      return { value: 'c', paths: ['c.json'] };
    });
    expect(cache.invalidate(new Set(['a.json']))).toEqual(['a', 'c']);
    gate.resolve();
    await pending;
  });

  it('does not cache a rejected derivation', async () => {
    const cache = new FileDependentCache<string>();
    let derived = 0;
    const derive = async () => {
      derived += 1;
      if (derived === 1) {
        throw new Error('first');
      }
      return { value: 'ok', paths: ['a.json'] };
    };
    await expect(cache.load('a', derive)).rejects.toThrow('first');
    expect(await cache.load('a', derive)).toBe('ok');
  });

  it('shares a transient value among concurrent loads and derives again for the next load', async () => {
    const cache = new FileDependentCache<string>();
    let derived = 0;
    const derive = async (): Promise<FileDerived<string>> => {
      derived += 1;
      return derived === 1
        ? { transient: 'failed', paths: ['a.json'] }
        : { value: 'ok', paths: ['a.json'] };
    };
    expect(await Promise.all([cache.load('a', derive), cache.load('a', derive)])).toEqual([
      'failed',
      'failed',
    ]);
    expect(await cache.load('a', derive)).toBe('ok');
    expect(await cache.load('a', derive)).toBe('ok');
    expect(derived).toBe(2);
  });

  it('drops each settled value that leaves the cache, and no value it did not keep', async () => {
    const dropped: string[] = [];
    const cache = new FileDependentCache<string>((value) => dropped.push(value));
    const gate = Promise.withResolvers<void>();
    await cache.load('a', async () => ({ value: 'a', paths: ['a.json'] }));
    await cache.load('b', async () => ({ value: 'b', paths: ['b.json'] }));
    await cache.load('t', async () => ({ transient: 'transient', paths: ['t.json'] }));
    const overtaken = cache.load('c', async () => {
      await gate.promise;
      return { value: 'c', paths: ['c.json'] };
    });
    cache.invalidate(new Set(['a.json', 'c.json', 't.json']));
    const invalidated = [...dropped];
    gate.resolve();
    const started = await overtaken;
    const kept = [...cache.values()];
    cache.clear();

    expect({ invalidated, started, kept, cleared: dropped, left: [...cache.values()] }).toEqual({
      invalidated: ['a'],
      started: 'c',
      kept: ['b'],
      cleared: ['a', 'b'],
      left: [],
    });
  });

  it('keeps no value of a derivation that was in flight during a clear', async () => {
    const dropped: string[] = [];
    const cache = new FileDependentCache<string>((value) => dropped.push(value));
    const gate = Promise.withResolvers<void>();
    let derived = 0;
    const derive = async () => {
      derived += 1;
      const value = `v${derived}`;
      if (derived === 1) {
        await gate.promise;
      }
      return { value, paths: ['a.json'] };
    };
    const original = cache.load('a', derive);
    cache.clear();
    const joined = cache.load('a', derive);
    gate.resolve();

    expect({
      values: await Promise.all([original, joined]),
      kept: [...cache.values()],
      dropped,
    }).toEqual({ values: ['v1', 'v2'], kept: ['v2'], dropped: [] });
  });
});
