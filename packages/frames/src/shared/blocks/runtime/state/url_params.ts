/**
 * URL query-string access for `@expr/url_state`.
 *
 * Changes are observed via the Navigation API's `currententrychange` when
 * available (it fires for `pushState` / `replaceState` and traversals alike).
 * Otherwise we fall back to `popstate` (traversals) plus a small patch of
 * `history.pushState` / `replaceState` — a minimal, dependency-free stand-in
 * for the Navigation API's change event, so programmatic navigations by any
 * code (ours, or e.g. a router) still notify. Browser-only; in non-browser
 * environments reads fall back to absent and writes are no-ops.
 *
 * A write applies every changed param in a single history entry, so a
 * multi-param value (a timerange's `from` / `to`) is one entry.
 */

interface NavigationLike {
  addEventListener(type: 'currententrychange', listener: () => void): void;
  removeEventListener(type: 'currententrychange', listener: () => void): void;
}

function getNavigation(): NavigationLike | undefined {
  if (typeof window === 'undefined') {
    return undefined;
  }
  return (window as Window & { navigation?: NavigationLike }).navigation;
}

/**
 * Encode a value as a query-param string. Scalars stay readable
 * (`theme=dark`, `count=5`); objects use JSON. A string that would itself
 * parse as JSON is quoted so it round-trips as a string.
 */
export function encodeParam(value: unknown): string {
  if (typeof value === 'string') {
    try {
      JSON.parse(value);
      return JSON.stringify(value);
    } catch {
      return value;
    }
  }
  return JSON.stringify(value);
}

/** Decode a query-param string, mirroring {@link encodeParam}. */
export function decodeParam(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/** Current decoded values for the given param names (absent → `undefined`). */
export function readParams(names: readonly string[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const search = typeof window === 'undefined' ? '' : window.location.search;
  const params = new URLSearchParams(search);
  for (const name of names) {
    const raw = params.get(name);
    result[name] = raw === null ? undefined : decodeParam(raw);
  }
  return result;
}

export interface WriteParamsOptions {
  /** Replace the current history entry instead of pushing a new one. */
  replace?: boolean;
}

/**
 * Apply `values` to the query string in a single history entry — `undefined`
 * removes a param. No-ops when the resulting query string is unchanged. The
 * resulting `pushState` / `replaceState` notifies subscribers via the observer
 * (the Navigation API event, or the patched history below).
 */
export function writeParams(values: Record<string, unknown>, options?: WriteParamsOptions): void {
  if (typeof window === 'undefined') {
    return;
  }
  const url = new URL(window.location.href);
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) {
      url.searchParams.delete(name);
    } else {
      url.searchParams.set(name, encodeParam(value));
    }
  }
  if (url.href === window.location.href) {
    return;
  }
  if (options?.replace) {
    window.history.replaceState(window.history.state, '', url.href);
  } else {
    window.history.pushState(window.history.state, '', url.href);
  }
}

const listeners = new Set<() => void>();
let attached = false;
let restoreHistory: (() => void) | undefined;

function notify(): void {
  for (const onChange of [...listeners]) {
    onChange();
  }
}

const handleChange = (): void => notify();

/**
 * Wrap `history.pushState` / `replaceState` so programmatic navigations notify.
 * Returns a teardown that restores the originals. Used only when the Navigation
 * API is unavailable.
 */
function patchHistory(): () => void {
  const { history } = window;
  const originalPush = history.pushState.bind(history);
  const originalReplace = history.replaceState.bind(history);
  const pushState = (...args: Parameters<History['pushState']>) => {
    originalPush(...args);
    handleChange();
  };
  history.pushState = pushState;
  const replaceState = (...args: Parameters<History['replaceState']>) => {
    originalReplace(...args);
    handleChange();
  };
  history.replaceState = replaceState;
  return () => {
    history.pushState = originalPush;
    history.replaceState = originalReplace;
  };
}

/** Subscribe to URL changes (own writes, back/forward, other navigations). */
export function subscribeToUrl(onChange: () => void): () => void {
  listeners.add(onChange);
  if (!attached && typeof window !== 'undefined') {
    const navigation = getNavigation();
    if (navigation) {
      navigation.addEventListener('currententrychange', handleChange);
    } else {
      window.addEventListener('popstate', handleChange);
      restoreHistory = patchHistory();
    }
    attached = true;
  }
  return () => {
    listeners.delete(onChange);
    if (attached && listeners.size === 0 && typeof window !== 'undefined') {
      const navigation = getNavigation();
      if (navigation) {
        navigation.removeEventListener('currententrychange', handleChange);
      } else {
        window.removeEventListener('popstate', handleChange);
        restoreHistory?.();
        restoreHistory = undefined;
      }
      attached = false;
    }
  };
}
