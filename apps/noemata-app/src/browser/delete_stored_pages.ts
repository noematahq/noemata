/** The name of the Cache Storage cache where earlier service workers stored the last loaded page. */
const PAGE_CACHE = 'navigation';

/**
 * Deletes the page that earlier service workers stored in Cache Storage. That
 * page contains the bootstrap data of the user who loaded it last. The current
 * service worker does not store pages. Cache Storage is not available outside
 * secure contexts.
 */
export function deleteStoredPages(): void {
  if (!('caches' in globalThis)) {
    return;
  }
  globalThis.caches.delete(PAGE_CACHE).catch(() => {});
}
