import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { localStorageStore } from '@noemata/frames/shared/blocks/runtime/state/local_storage_store.ts';

export interface UseLocalStorageOptions {
  /**
   * Called whenever a read, write, or parse operation on `localStorage`
   * throws. Useful for logging or surfacing storage errors to the user.
   * When omitted, errors are silently swallowed and the fallback value is
   * used instead.
   */
  onError?: (error: unknown) => void;
}

export type UseLocalStorageValue<T> = [T, (value: T | ((prev: T) => T)) => void];

/**
 * A localStorage-backed state hook, implemented as a thin React wrapper over
 * the framework-agnostic {@link localStorageStore} singleton.
 *
 * State is bound to the store via {@link useSyncExternalStore}: the component
 * subscribes to the key and reads its snapshot through `get`. The setter writes
 * through to the store out-of-band; the store's same-window notification turns
 * that write back into a snapshot update. Because the store notifies same-window
 * writes as well as cross-window `storage` events, this keeps the component in
 * sync with its own writes, with other hook instances on the same key, and with
 * other tabs / windows.
 *
 * @param key     - The `localStorage` key, should be stable.
 * @param init    - Factory for the default value when the key is absent.
 * @param options - Optional behaviour flags.
 */
export function useLocalStorage<T>(
  key: string,
  init: () => T,
  options?: UseLocalStorageOptions,
): UseLocalStorageValue<T> {
  const { onError } = options ?? {};

  // Keep a stable ref to onError so subscribe / getSnapshot read the latest
  // handler without re-subscribing. Mutated in an effect (not during render)
  // to stay compatible with the React Compiler.
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  });

  // A single stable default for this hook instance: `useState`'s lazy
  // initialiser calls `init` once and keeps the same reference for the
  // component's lifetime, so the snapshot for an absent key is referentially
  // stable (required by useSyncExternalStore to avoid an infinite loop).
  const [defaultValue] = useState(init);

  const subscribe = useCallback(
    (onChange: () => void) =>
      localStorageStore.subscribe(key, onChange, (error) => onErrorRef.current?.(error)),
    [key],
  );

  const getSnapshot = useCallback(
    () => localStorageStore.get(key, () => defaultValue, onErrorRef.current),
    [key, defaultValue],
  );

  const value = useSyncExternalStore(subscribe, getSnapshot);

  const set = useCallback(
    (update: T | ((prev: T) => T)) => {
      // Write through to the store out-of-band; the subscription turns the
      // store's notification back into a snapshot update. Only read `prev` for
      // the functional-updater form.
      const next =
        typeof update === 'function'
          ? (update as (prev: T) => T)(
              localStorageStore.get(key, () => defaultValue, onErrorRef.current),
            )
          : update;
      localStorageStore.set(key, next, onErrorRef.current);
    },
    [key, defaultValue],
  );

  return [value, set];
}
