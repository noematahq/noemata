import { afterEach, expect, it, vi } from 'vitest';
import { deleteStoredPages } from './delete_stored_pages.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('deletes the page cache of earlier service workers', () => {
  const remove = vi.fn(async () => true);
  vi.stubGlobal('caches', { delete: remove });
  deleteStoredPages();
  expect(remove.mock.calls).toEqual([['navigation']]);
});
