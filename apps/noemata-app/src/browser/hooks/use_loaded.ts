import { useEffect, useState } from 'react';
import { ensureError } from '@noemata/std/error.ts';

/** The state of a value that {@link useLoaded} loads. */
export type Loaded<T> =
  { loading: Record<string, never> } | { loaded: T } | { failed: { message: string } };

/**
 * Calls `load` after mount and again when `load` changes. The signal aborts
 * when `load` changes or the component unmounts. The hook keeps its current
 * state until the new call settles, so use a distinct `key` for each input
 * when each input needs its own loading state. Pass a memoized `load`.
 */
export function useLoaded<T>(load: (signal: AbortSignal) => Promise<T>): Loaded<T> {
  const [state, setState] = useState<Loaded<T>>({ loading: {} });

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    load(signal).then(
      (loaded) => {
        if (!signal.aborted) {
          setState({ loaded });
        }
      },
      (error: unknown) => {
        if (!signal.aborted) {
          setState({ failed: { message: ensureError(error).message } });
        }
      },
    );
    return () => controller.abort();
  }, [load]);

  return state;
}
