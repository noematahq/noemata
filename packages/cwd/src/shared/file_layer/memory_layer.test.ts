import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withHash } from '../file_system/file_hash.ts';
import { FileNotFoundError } from '../file_system/file_errors.ts';
import { ALL_FILES } from './file_layer.ts';
import { localOnly } from './local_only.ts';
import { MemoryLayer } from './memory_layer.ts';
import { serializeListing } from './testing/serialize_listing.ts';

const file = (path: string, string: string) => withHash({ path, contents: { string } });
const PAGE = file('pages/index.page.json', 'page');
const NOTES = file('.local/notes.md', 'notes');

describe('MemoryLayer', () => {
  let lifetime: AbortController;
  let layer: MemoryLayer;

  beforeEach(() => {
    lifetime = new AbortController();
    layer = new MemoryLayer({ id: 'memory', files: [PAGE, NOTES] });
  });
  afterEach(() => lifetime.abort());

  it('lists the entries a scope selects', async () => {
    expect(serializeListing(await layer.list(ALL_FILES, null, lifetime.signal))).toEqual({
      [NOTES.path]: NOTES.hash,
      [PAGE.path]: PAGE.hash,
    });
    expect(
      serializeListing(
        await layer.list({ patterns: ['pages/**'], exclude: [] }, null, lifetime.signal),
      ),
    ).toEqual({ [PAGE.path]: PAGE.hash });
    expect(
      serializeListing(
        await layer.list({ patterns: ['**/*'], exclude: ['pages/**'] }, null, lifetime.signal),
      ),
    ).toEqual({ [NOTES.path]: NOTES.hash });
  });

  it('answers unchanged for the token of its current state and lists again after a mutation', async () => {
    const first = await layer.list(ALL_FILES, null, lifetime.signal);
    if (first === 'unchanged') {
      throw new Error('expected a listing');
    }
    expect(await layer.list(ALL_FILES, first.token, lifetime.signal)).toBe('unchanged');
    const edited = file(PAGE.path, 'edited');
    await layer.apply([{ write: edited }, { delete: { path: NOTES.path } }], lifetime.signal);
    expect(serializeListing(await layer.list(ALL_FILES, first.token, lifetime.signal))).toEqual({
      [NOTES.path]: 'deleted',
      [PAGE.path]: edited.hash,
    });
  });

  it('reads an entry by path and hash, and reports a replaced or deleted entry as not found', async () => {
    await layer.apply([{ delete: { path: NOTES.path } }], lifetime.signal);
    const results = await layer.read(
      [PAGE, { path: PAGE.path, hash: 'stale' }, NOTES],
      lifetime.signal,
    );
    expect(results[0]).toEqual({ file: PAGE });
    expect(
      results.slice(1).map((result) => 'error' in result && FileNotFoundError.is(result.error)),
    ).toEqual([true, true]);
  });

  it('notifies watchers after a mutation and after a discard that removed a path', async () => {
    const listener = vi.fn();
    const unsubscribe = layer.watch(listener);
    await layer.apply([], lifetime.signal);
    layer.discard(['absent.json']);
    expect(listener).not.toHaveBeenCalled();
    await layer.apply([{ delete: { path: PAGE.path } }], lifetime.signal);
    layer.discard([PAGE.path]);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(serializeListing(await layer.list(ALL_FILES, null, lifetime.signal))).toEqual({
      [NOTES.path]: NOTES.hash,
    });
    unsubscribe();
    layer.discard([NOTES.path]);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('rejects calls after cancellation', async () => {
    lifetime.abort();
    await expect(layer.list(ALL_FILES, null, lifetime.signal)).rejects.toThrow();
    await expect(layer.read([PAGE], lifetime.signal)).rejects.toThrow();
    await expect(layer.apply([{ write: PAGE }], lifetime.signal)).rejects.toThrow();
  });
});

describe('localOnly', () => {
  it('keeps the local entries and tombstones of the wrapped layer and its token', async () => {
    const lifetime = new AbortController();
    const inner = new MemoryLayer({ id: 'draft', files: [PAGE, NOTES] });
    await inner.apply([{ delete: { path: '.local/ben/check.json' } }], lifetime.signal);
    const layer = localOnly(inner);
    expect(layer.id).toBe('local(draft)');
    const listing = await layer.list(ALL_FILES, null, lifetime.signal);
    expect(serializeListing(listing)).toEqual({
      '.local/ben/check.json': 'deleted',
      [NOTES.path]: NOTES.hash,
    });
    if (listing === 'unchanged') {
      throw new Error('expected a listing');
    }
    expect(await layer.list(ALL_FILES, listing.token, lifetime.signal)).toBe('unchanged');
    expect(await layer.read([NOTES], lifetime.signal)).toEqual([{ file: NOTES }]);
  });
});
