import { IDBFactory } from 'fake-indexeddb';
import { expect, it, vi } from 'vitest';
import type { TestContext } from 'vitest';
import { withHash } from '@noemata/cwd/file_system';
import { clearBrowserFileContents, IndexedDBContentCache } from './indexed_db_content_cache.ts';

function fixture(
  t: TestContext,
  factory = new IDBFactory(),
  scope = 'one',
  maxBytes = 4096,
  maxEntryBytes = 4096,
) {
  const controller = new AbortController();
  const cache = new IndexedDBContentCache({
    factory,
    scope,
    signal: controller.signal,
    maxBytes,
    maxEntryBytes,
  });
  t.onTestFinished(() => {
    controller.abort();
    cache.dispose();
  });
  return { cache, signal: controller.signal, controller, factory };
}
const file = (path: string, string = path) => withHash({ path, contents: { string } });

it('rejects late writes from unopened instances after authentication cleanup', async (t) => {
  const before = fixture(t);
  const open = vi.spyOn(before.factory, 'open');
  clearBrowserFileContents();
  const content = file('private.json');
  await before.cache.putMany([content], before.signal);
  expect(await before.cache.getMany([content], before.signal)).toEqual([null]);
  expect(open).not.toHaveBeenCalled();
  const after = fixture(t, before.factory);
  expect(await after.cache.getMany([content], after.signal)).toEqual([null]);
  await after.cache.putMany([content], after.signal);
  expect(await after.cache.getMany([content], after.signal)).toEqual([content]);
});

it('invalidates a cache whose connection is opening during authentication cleanup', async (t) => {
  const before = fixture(t);
  const content = file('private.json');
  const pending = before.cache.putMany([content], before.signal);
  clearBrowserFileContents();
  await pending;
  expect(await before.cache.getMany([content], before.signal)).toEqual([null]);
  const after = fixture(t, before.factory);
  expect(await after.cache.getMany([content], after.signal)).toEqual([null]);
});

it('persists text and binary across instances without sharing workspace scopes', async (t) => {
  const a = fixture(t);
  const files = [
    file('a.json'),
    withHash({ path: 'b.bin', contents: { binary: new Uint8Array([0, 255]) } }),
  ];
  await a.cache.putMany(files, a.signal);
  a.cache.dispose();
  const b = fixture(t, a.factory);
  expect(await b.cache.getMany(files, b.signal)).toEqual(files);
  const other = fixture(t, a.factory, 'two');
  expect(await other.cache.getMany(files, other.signal)).toEqual([null, null]);
});

it('only reuses the exact requested revision', async (t) => {
  const { cache, signal } = fixture(t);
  const before = file('a.json', 'old');
  const after = file('a.json', 'new');
  await cache.putMany([before], signal);
  expect(await cache.getMany([after, before], signal)).toEqual([null, before]);
});

it('evicts old entries under one budget across scopes and skips oversized files', async (t) => {
  const a = fixture(t, new IDBFactory(), 'one', 700, 700);
  const before = file('a');
  await a.cache.putMany([before], a.signal);
  const b = fixture(t, a.factory, 'two', 700, 700);
  const after = file('b');
  await b.cache.putMany([after], b.signal);
  expect(await a.cache.getMany([before], a.signal)).toEqual([null]);
  expect(await b.cache.getMany([after], b.signal)).toEqual([after]);
  await b.cache.putMany([file('large', 'x'.repeat(1000))], b.signal);
  expect(await b.cache.getMany([after], b.signal)).toEqual([after]);
});

it('falls back when storage is prohibited or its lifetime ends', async (t) => {
  const a = fixture(t);
  vi.spyOn(a.factory, 'open').mockImplementation(() => {
    throw new DOMException('denied', 'SecurityError');
  });
  expect(await a.cache.getMany([file('a')], a.signal)).toEqual([null]);
  await expect(a.cache.putMany([file('a')], a.signal)).resolves.toBeUndefined();
  const b = fixture(t);
  b.controller.abort();
  expect(await b.cache.getMany([file('a')], b.signal)).toEqual([null]);
});

it('does not serve corrupted cached contents under a valid hash', async (t) => {
  const { cache, signal } = fixture(t);
  const original = file('a');
  await cache.putMany([{ ...original, contents: { string: 'corrupt' } }], signal);
  expect(await cache.getMany([original], signal)).toEqual([null]);
});

it('retains recently read contents when evicting under the byte budget', async (t) => {
  let now = 1;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now++);
  t.onTestFinished(() => {
    clock.mockRestore();
  });
  const { cache, signal } = fixture(t, new IDBFactory(), 'one', 1000, 1000);
  const a = file('a');
  const b = file('b');
  const c = file('c');
  await cache.putMany([a, b], signal);
  expect(await cache.getMany([a], signal)).toEqual([a]);
  await cache.putMany([c], signal);
  expect(await cache.getMany([a, b, c], signal)).toEqual([a, null, c]);
});

it('keeps the listings of pinned revisions by revision and file scope, and evicts the least recently used', async (t) => {
  let now = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => ++now);
  t.onTestFinished(() => {
    vi.restoreAllMocks();
  });
  const { cache, signal } = fixture(t);
  const scope = { patterns: ['@frames/**'], exclude: [] };
  const tree = (hash: string) => ({
    entries: new Map([['@frames/a.json', { path: '@frames/a.json', hash }]]),
  });
  await cache.putTree('r1', scope, tree('one'), signal);
  expect(await cache.getTree('r1', scope, signal)).toEqual(tree('one'));
  expect(await cache.getTree('r1', { patterns: ['**'], exclude: [] }, signal)).toBeNull();
  expect(await cache.getTree('r2', scope, signal)).toBeNull();

  for (let index = 2; index <= 17; index++) {
    await cache.putTree(`r${index}`, scope, tree(String(index)), signal);
  }
  expect(await cache.getTree('r1', scope, signal)).toBeNull();
  expect(await cache.getTree('r17', scope, signal)).toEqual(tree('17'));
});

it('adds the store of revision listings to a database of the first version', async (t) => {
  const factory = new IDBFactory();
  await new Promise<void>((resolve, reject) => {
    const request = factory.open('noemata-file-contents-v1', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('files');
      request.result.createObjectStore('access', { keyPath: 'key' });
    };
    request.onsuccess = () => {
      request.result.close();
      resolve();
    };
    request.onerror = () => reject(request.error);
  });
  const { cache, signal } = fixture(t, factory);
  const scope = { patterns: ['**'], exclude: [] };
  const tree = { entries: new Map([['a.md', { path: 'a.md', hash: 'h' }]]) };
  await cache.putTree('r1', scope, tree, signal);
  expect(await cache.getTree('r1', scope, signal)).toEqual(tree);
});
