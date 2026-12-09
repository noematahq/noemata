import type * as Monaco from 'monaco-editor';

let loaded: typeof Monaco | undefined;
const listeners = new Set<() => void>();

/**
 * Tracks which Monaco the app has loaded, so code that only *reacts* to Monaco
 * can wait for one without asking for one.
 *
 * Deliberately separate from `monaco_setup.ts`: importing that module to read
 * the instance would pull the editor's static imports into the initial bundle of
 * every page, editor or not. This module has no runtime imports at all.
 */
export function subscribeMonaco(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The loaded Monaco, or undefined until an {@link Editor} has loaded one. */
export function getLoadedMonaco(): typeof Monaco | undefined {
  return loaded;
}

/**
 * Publish the bundled runtime once it is assembled and ready. Called only by
 * `ensureMonaco`, which owns loading it.
 */
export function publishMonaco(monaco: typeof Monaco): void {
  loaded = monaco;
  for (const listener of listeners) {
    listener();
  }
}
