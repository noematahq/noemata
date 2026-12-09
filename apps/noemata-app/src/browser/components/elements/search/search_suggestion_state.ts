import { useCallback, useEffect, useReducer, useRef } from 'react';
import type { Suggestion, SuggestionResult, Range } from './search_types.ts';

/**
 * Public state of the suggestion popover.
 *
 * Modeled as a discriminated union on `status` so consumers branch
 * cleanly. The `loading` and `error` variants carry the previous
 * suggestion list so the popover can keep stale rows visible while a
 * new fetch is in flight.
 */
export type SuggestionState =
  | { status: 'idle' }
  | { status: 'dismissed' }
  | {
      status: 'loading';
      previous?: ReadonlyArray<Suggestion>;
      previousRange?: Range;
      /**
       * The highlight index of the carried-forward {@link previous}
       * list. `-1` means "nothing highlighted"; surfaced through
       * {@link visibleSuggestions} so the visible highlight stays
       * steady across refetches.
       */
      previousHighlighted?: number;
    }
  | {
      status: 'ready';
      suggestions: ReadonlyArray<Suggestion>;
      range: Range;
      /** `-1` = nothing highlighted; otherwise a 0-based row index. */
      highlighted: number;
    }
  | {
      status: 'error';
      message: string;
      previous?: ReadonlyArray<Suggestion>;
      previousRange?: Range;
      previousHighlighted?: number;
    };

type GetSuggestions = (
  input: string,
  cursor: number,
  signal: AbortSignal,
) => Promise<SuggestionResult>;

interface Args {
  value: string;
  cursor: number;
  /**
   * When `false`, the hook resets to `idle`, aborts in-flight fetches,
   * and does not start new ones. The parent flips this with focus —
   * blurring shouldn't keep a popover hovering.
   */
  enabled: boolean;
  getSuggestions: GetSuggestions;
}

interface Public {
  state: SuggestionState;
  /** Move highlight by ±1, clamped to the list bounds. No-op when no list. */
  moveHighlight: (delta: 1 | -1) => void;
  /** Force-dismiss the popover (ESC, outside click). */
  dismiss: () => void;
  /**
   * Force a fresh fetch even when value/cursor haven't changed.
   * Use to re-open the popover after a dismissal (e.g. Cmd+Space)
   * without requiring the user to type or move the caret first.
   */
  reopen: () => void;
  /**
   * Suppress fetching at the given `(value, cursor)`. The hook stays
   * `dismissed` while value+cursor match this snapshot — once either
   * changes, the suppression clears and normal fetching resumes.
   *
   * The intended use is "user accepted a suggestion": parent calls
   * this with the post-accept value/cursor so the auto-insert doesn't
   * immediately re-open the popover with new suggestions at the new
   * caret. The next real keystroke or caret move clears it.
   */
  suppressUntilNextEdit: (value: string, cursor: number) => void;
}

type Action =
  | { type: 'reset' }
  | { type: 'fetch_start' }
  | { type: 'fetch_success'; suggestions: ReadonlyArray<Suggestion>; range: Range }
  | { type: 'fetch_error'; message: string }
  | { type: 'dismiss' }
  | { type: 'move_highlight'; delta: 1 | -1 };

function reduce(state: SuggestionState, action: Action): SuggestionState {
  switch (action.type) {
    case 'reset': {
      return { status: 'idle' };
    }
    case 'fetch_start': {
      // Carry forward whatever list is currently visible (suggestions,
      // range, AND highlight). Both `ready` and `error` variants are
      // valid sources — a transient error should still let the next
      // loading state preserve the stale list.
      if (state.status === 'ready') {
        return {
          status: 'loading',
          previous: state.suggestions,
          previousRange: state.range,
          previousHighlighted: state.highlighted,
        };
      }
      if (state.status === 'loading' || state.status === 'error') {
        return {
          status: 'loading',
          previous: state.previous,
          previousRange: state.previousRange,
          previousHighlighted: state.previousHighlighted,
        };
      }
      return { status: 'loading' };
    }
    case 'fetch_success': {
      if (action.suggestions.length === 0) {
        return { status: 'idle' };
      }
      // Default: no row highlighted ("-1"). The user keyboard-drives
      // the highlight; auto-selecting first would steal agency and
      // accidentally accept on Tab.
      //
      // Exception: if the user had already moved off -1 in the previous
      // list, the suggestion set changed under them — reset to first so
      // the next Tab is predictable rather than re-introducing -1.
      const hadHighlight =
        state.status === 'loading' &&
        state.previousHighlighted !== undefined &&
        state.previousHighlighted >= 0;
      return {
        status: 'ready',
        suggestions: action.suggestions,
        range: action.range,
        highlighted: hadHighlight ? 0 : -1,
      };
    }
    case 'fetch_error': {
      if (state.status === 'loading') {
        return {
          status: 'error',
          message: action.message,
          previous: state.previous,
          previousRange: state.previousRange,
          previousHighlighted: state.previousHighlighted,
        };
      }
      return { status: 'error', message: action.message };
    }
    case 'dismiss': {
      return { status: 'dismissed' };
    }
    case 'move_highlight': {
      if (state.status !== 'ready') {
        return state;
      }
      const last = state.suggestions.length - 1;
      // Special case: from "nothing highlighted" (-1), ArrowDown jumps
      // straight to the first row. ArrowUp stays at -1 (no inverse
      // jump — moving up from "nothing" to the last row would be
      // surprising for keyboard users).
      if (state.highlighted === -1) {
        if (action.delta < 0) {
          return state;
        }
        return { ...state, highlighted: 0 };
      }
      const next = Math.max(0, Math.min(last, state.highlighted + action.delta));
      if (next === state.highlighted) {
        return state;
      }
      return { ...state, highlighted: next };
    }
  }
}

/**
 * Drives the suggestion popover lifecycle: fetches on every
 * value/cursor change while `enabled`, aborts on dependency change,
 * keeps stale rows visible while loading, and resets on disable.
 *
 * Suppression: parents can call {@link Public.suppressUntilNextEdit}
 * with the current value/cursor right after accepting a suggestion.
 * The hook stays `dismissed` while value+cursor match that snapshot
 * (the React-triggered effect run from the accept's own setState is
 * a no-op), and clears the suppression as soon as either changes.
 *
 * Dismissal interaction with re-fetch: pressing ESC dispatches
 * `dismiss`, which sets `status: 'dismissed'`. The next value/cursor
 * change re-fires the fetch effect, which dispatches `fetch_start` —
 * the reducer transitions `dismissed` straight to `loading`, so the
 * popover re-opens automatically on the next edit.
 */
export function useSuggestionState({ value, cursor, enabled, getSuggestions }: Args): Public {
  const [state, dispatch] = useReducer(reduce, { status: 'idle' });
  // Bumped by `reopen()` to force the fetch effect to re-fire even
  // when value/cursor haven't changed.
  const [reopenNonce, setReopenNonce] = useReducer((n: number) => n + 1, 0);

  // Current controller, surfaced as a ref so imperative actions
  // (`dismiss`) can abort the in-flight fetch synchronously — without
  // relying on the next value/cursor change to clean up the effect.
  const controllerRef = useRef<AbortController | null>(null);

  // Latched (value, cursor) under which the next fetch is skipped.
  // Set by `suppressUntilNextEdit`; cleared the first time the effect
  // runs against a different (value, cursor) pair.
  const suppressionRef = useRef<{ value: string; cursor: number } | null>(null);

  useEffect(() => {
    if (!enabled) {
      dispatch({ type: 'reset' });
      return;
    }
    const suppression = suppressionRef.current;
    if (suppression && suppression.value === value && suppression.cursor === cursor) {
      // The effect run was triggered by the accept's own setState.
      // Stay dismissed; the next real edit clears the suppression.
      dispatch({ type: 'dismiss' });
      return;
    }
    suppressionRef.current = null;
    const controller = new AbortController();
    controllerRef.current = controller;
    dispatch({ type: 'fetch_start' });
    // Include `getSuggestions` in the effect deps — when the parent
    // swaps callbacks (e.g. FrameRuntime hot-swap), the in-flight
    // fetch against the OLD callback must be aborted via cleanup
    // before a stale resolve can dispatch `fetch_success`. Parents
    // are expected to memoize the callback when its identity should
    // not trigger a refetch.
    getSuggestions(value, cursor, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) {
          return;
        }
        dispatch({
          type: 'fetch_success',
          suggestions: result.suggestions,
          range: result.range,
        });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        dispatch({ type: 'fetch_error', message });
      });
    return () => {
      controller.abort();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [value, cursor, enabled, reopenNonce, getSuggestions]);

  const moveHighlight = useCallback((delta: 1 | -1) => {
    dispatch({ type: 'move_highlight', delta });
  }, []);

  const reopen = useCallback(() => {
    // Reopen is an explicit user gesture — clear any pending
    // suppression so it doesn't immediately re-dismiss the fresh fetch.
    suppressionRef.current = null;
    setReopenNonce();
  }, []);

  const dismiss = useCallback(() => {
    // Abort the in-flight fetch so a late resolve doesn't revive the
    // popover via `fetch_success`. The abort check inside the effect's
    // `.then` / `.catch` will swallow the late result silently.
    controllerRef.current?.abort();
    dispatch({ type: 'dismiss' });
  }, []);

  const suppressUntilNextEdit = useCallback((nextValue: string, nextCursor: number) => {
    suppressionRef.current = { value: nextValue, cursor: nextCursor };
    controllerRef.current?.abort();
    dispatch({ type: 'dismiss' });
  }, []);

  return { state, moveHighlight, dismiss, reopen, suppressUntilNextEdit };
}

/**
 * The suggestion list and range that the popover should render right
 * now, or `null` if nothing should be shown.
 *
 * Falls back to the carried-forward `previous` list during loading and
 * error states so transient hiccups don't blank the popover. Returns
 * `null` for `idle` and `dismissed` — those are the only states where
 * the popover should disappear entirely.
 */
export function visibleSuggestions(state: SuggestionState): {
  suggestions: ReadonlyArray<Suggestion>;
  range: Range;
  highlighted: number;
} | null {
  if (state.status === 'ready') {
    return {
      suggestions: state.suggestions,
      range: state.range,
      highlighted: state.highlighted,
    };
  }
  if (
    (state.status === 'loading' || state.status === 'error') &&
    state.previous &&
    state.previousRange
  ) {
    return {
      suggestions: state.previous,
      range: state.previousRange,
      highlighted: state.previousHighlighted ?? -1,
    };
  }
  return null;
}
