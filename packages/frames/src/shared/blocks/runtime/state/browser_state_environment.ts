import type { StateEnvironment, UrlStateMedium } from './state_environment.ts';
import { localStorageStore } from './local_storage_store.ts';
import { readParams, subscribeToUrl, writeParams } from './url_params.ts';

/**
 * URL medium backed by the live query string via the Navigation API (or the
 * patched-history fallback). A thin passthrough to {@link url_params}; in a
 * non-browser environment its reads are absent and writes are no-ops.
 */
const browserUrlStateMedium: UrlStateMedium = {
  read: readParams,
  write: writeParams,
  subscribe: subscribeToUrl,
};

/**
 * The default {@link StateEnvironment}: the URL query string and the shared
 * `window.localStorage`-backed {@link localStorageStore}. Used by the running
 * app and whenever no environment is explicitly seeded.
 */
export const browserStateEnvironment: StateEnvironment = {
  urlState: browserUrlStateMedium,
  localState: localStorageStore,
};
