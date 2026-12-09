// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useSuggestionState, visibleSuggestions } from './search_suggestion_state.ts';
import type { Suggestion, SuggestionResult } from './search_types.ts';

function suggestion(label: string, kind: Suggestion['kind'] = 'column'): Suggestion {
  return { label, insertText: label, kind };
}

function result(labels: string[], range = { start: 0, end: 0 }): SuggestionResult {
  return { suggestions: labels.map((l) => suggestion(l)), range };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
}

function defer<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('useSuggestionState', () => {
  it('fetches on mount when enabled and surfaces ready state', async () => {
    const getSuggestions = vi.fn().mockResolvedValue(result(['status', 'span_kind']));
    const { result: hook } = renderHook(() =>
      useSuggestionState({ value: '', cursor: 0, enabled: true, getSuggestions }),
    );

    // Mount transitions synchronously to `loading` (so the spinner
    // is visible immediately); the actual fetch is debounced by one
    // macrotask to coalesce focus + cursor-change settling.
    expect(hook.current.state.status).toBe('loading');

    await act(async () => {
      await Promise.resolve();
    });

    // Default highlight is -1 ("nothing chosen"); user must press
    // ArrowDown/Tab to pick a row. Auto-selecting first would
    // accidentally accept on Tab.
    expect(hook.current.state).toMatchObject({
      status: 'ready',
      highlighted: -1,
      suggestions: [
        { label: 'status', insertText: 'status' },
        { label: 'span_kind', insertText: 'span_kind' },
      ],
    });
  });

  it('does not fetch when disabled and resets to idle', async () => {
    const getSuggestions = vi.fn().mockResolvedValue(result(['x']));
    const { result: hook, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useSuggestionState({ value: '', cursor: 0, enabled, getSuggestions }),
      { initialProps: { enabled: false } },
    );

    expect(hook.current.state.status).toBe('idle');
    expect(getSuggestions).not.toHaveBeenCalled();

    // Enable → fetches.
    await act(async () => {
      rerender({ enabled: true });
      await Promise.resolve();
    });
    expect(hook.current.state.status).toBe('ready');

    // Disable → resets to idle, in-flight aborts.
    await act(async () => {
      rerender({ enabled: false });
    });
    expect(hook.current.state.status).toBe('idle');
  });

  it('keeps previous suggestions visible while loading the next request', async () => {
    let pending: Deferred<SuggestionResult>;
    const getSuggestions = vi.fn().mockImplementation(() => {
      pending = defer<SuggestionResult>();
      return pending.promise;
    });

    const { result: hook, rerender } = renderHook(
      ({ value }: { value: string }) =>
        useSuggestionState({ value, cursor: value.length, enabled: true, getSuggestions }),
      { initialProps: { value: 'sta' } },
    );

    // Let the deferred fetch actually fire so `pending` is assigned.
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      pending!.resolve(result(['status']));
      await Promise.resolve();
    });
    expect(hook.current.state.status).toBe('ready');

    // Second fetch starts; previous should be carried forward.
    rerender({ value: 'stat' });
    expect(hook.current.state.status).toBe('loading');
    const visible = visibleSuggestions(hook.current.state);
    expect(visible?.suggestions.map((s) => s.label)).toEqual(['status']);
  });

  it('preserves previous suggestions across error states', async () => {
    const fetches: Deferred<SuggestionResult>[] = [];
    const getSuggestions = vi.fn().mockImplementation(() => {
      const d = defer<SuggestionResult>();
      fetches.push(d);
      return d.promise;
    });

    const { result: hook, rerender } = renderHook(
      ({ value }: { value: string }) =>
        useSuggestionState({ value, cursor: value.length, enabled: true, getSuggestions }),
      { initialProps: { value: 'sta' } },
    );

    // Drain timer so the first fetch fires and lands in `fetches[0]`.
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      fetches[0].resolve(result(['status']));
      await Promise.resolve();
    });

    await act(async () => {
      rerender({ value: 'stat' });
      await Promise.resolve();
    });
    await act(async () => {
      fetches[1].reject(new Error('network down'));
      await Promise.resolve();
    });

    expect(hook.current.state).toMatchObject({ status: 'error', message: 'network down' });
    const visible = visibleSuggestions(hook.current.state);
    expect(visible?.suggestions.map((s) => s.label)).toEqual(['status']);
  });

  it('ignores resolutions from aborted requests', async () => {
    const fetches: Deferred<SuggestionResult>[] = [];
    const getSuggestions = vi.fn().mockImplementation(() => {
      const d = defer<SuggestionResult>();
      fetches.push(d);
      return d.promise;
    });

    const { result: hook, rerender } = renderHook(
      ({ value }: { value: string }) =>
        useSuggestionState({ value, cursor: value.length, enabled: true, getSuggestions }),
      { initialProps: { value: 'a' } },
    );

    // Drain timer so the first fetch is in flight (promise pending).
    await act(async () => {
      await Promise.resolve();
    });
    expect(fetches).toHaveLength(1);

    // Rerender aborts the in-flight first fetch and starts a second.
    await act(async () => {
      rerender({ value: 'ab' });
      await Promise.resolve();
    });
    expect(fetches).toHaveLength(2);

    await act(async () => {
      fetches[0].resolve(result(['STALE']));
      fetches[1].resolve(result(['fresh']));
      await Promise.resolve();
    });

    expect(hook.current.state).toMatchObject({ status: 'ready' });
    const visible = visibleSuggestions(hook.current.state);
    expect(visible?.suggestions.map((s) => s.label)).toEqual(['fresh']);
  });

  it('returns idle when fetch yields zero suggestions', async () => {
    const getSuggestions = vi.fn().mockResolvedValue(result([]));
    const { result: hook } = renderHook(() =>
      useSuggestionState({ value: '', cursor: 0, enabled: true, getSuggestions }),
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(hook.current.state.status).toBe('idle');
  });

  it('moves highlight without wrapping past list bounds', async () => {
    const getSuggestions = vi.fn().mockResolvedValue(result(['a', 'b', 'c']));
    const { result: hook } = renderHook(() =>
      useSuggestionState({ value: '', cursor: 0, enabled: true, getSuggestions }),
    );
    await act(async () => {
      await Promise.resolve();
    });

    // Default is -1 (nothing chosen). First ArrowDown jumps to 0.
    expect((hook.current.state as { highlighted: number }).highlighted).toBe(-1);
    act(() => hook.current.moveHighlight(1));
    expect((hook.current.state as { highlighted: number }).highlighted).toBe(0);
    act(() => hook.current.moveHighlight(1));
    expect((hook.current.state as { highlighted: number }).highlighted).toBe(1);
    act(() => hook.current.moveHighlight(1));
    expect((hook.current.state as { highlighted: number }).highlighted).toBe(2);
    // Clamps at last.
    act(() => hook.current.moveHighlight(1));
    expect((hook.current.state as { highlighted: number }).highlighted).toBe(2);
    // Down to zero, clamped at zero (does not return to -1 once chosen).
    act(() => hook.current.moveHighlight(-1));
    act(() => hook.current.moveHighlight(-1));
    act(() => hook.current.moveHighlight(-1));
    expect((hook.current.state as { highlighted: number }).highlighted).toBe(0);
  });

  it('resets highlight to 0 on new fetch result when the user had picked a row', async () => {
    const fetches: Deferred<SuggestionResult>[] = [];
    const getSuggestions = vi.fn().mockImplementation(() => {
      const d = defer<SuggestionResult>();
      fetches.push(d);
      return d.promise;
    });

    const { result: hook, rerender } = renderHook(
      ({ value }: { value: string }) =>
        useSuggestionState({ value, cursor: value.length, enabled: true, getSuggestions }),
      { initialProps: { value: 'a' } },
    );

    // Drain timer so the first fetch fires and lands in `fetches[0]`.
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      fetches[0].resolve(result(['a', 'b', 'c']));
      await Promise.resolve();
    });

    // From -1 → 0 → 1 (two ArrowDowns).
    act(() => hook.current.moveHighlight(1));
    act(() => hook.current.moveHighlight(1));
    expect((hook.current.state as { highlighted: number }).highlighted).toBe(1);

    await act(async () => {
      rerender({ value: 'ab' });
      await Promise.resolve();
    });
    await act(async () => {
      fetches[1].resolve(result(['ab1', 'ab2']));
      await Promise.resolve();
    });
    // The user had moved off -1 in the previous list, so the new
    // result resets to first row (0) rather than -1.
    expect((hook.current.state as { highlighted: number }).highlighted).toBe(0);
  });

  it('stays at -1 on new fetch result when the user had not picked a row', async () => {
    const fetches: Deferred<SuggestionResult>[] = [];
    const getSuggestions = vi.fn().mockImplementation(() => {
      const d = defer<SuggestionResult>();
      fetches.push(d);
      return d.promise;
    });

    const { result: hook, rerender } = renderHook(
      ({ value }: { value: string }) =>
        useSuggestionState({ value, cursor: value.length, enabled: true, getSuggestions }),
      { initialProps: { value: 'a' } },
    );
    // Drain timer so the first fetch fires and lands in `fetches[0]`.
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      fetches[0].resolve(result(['a', 'b', 'c']));
      await Promise.resolve();
    });
    expect((hook.current.state as { highlighted: number }).highlighted).toBe(-1);

    await act(async () => {
      rerender({ value: 'ab' });
      await Promise.resolve();
    });
    await act(async () => {
      fetches[1].resolve(result(['ab1', 'ab2']));
      await Promise.resolve();
    });
    expect((hook.current.state as { highlighted: number }).highlighted).toBe(-1);
  });

  it('dismisses and re-opens automatically on the next value change', async () => {
    const getSuggestions = vi.fn().mockResolvedValue(result(['a', 'b']));
    const { result: hook, rerender } = renderHook(
      ({ value }: { value: string }) =>
        useSuggestionState({ value, cursor: value.length, enabled: true, getSuggestions }),
      { initialProps: { value: 'a' } },
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(hook.current.state.status).toBe('ready');

    act(() => hook.current.dismiss());
    expect(hook.current.state.status).toBe('dismissed');

    await act(async () => {
      rerender({ value: 'ab' });
      await Promise.resolve();
    });
    expect(hook.current.state.status).toBe('ready');
  });

  it('dismiss aborts the in-flight fetch — a late resolve does NOT re-open the popover', async () => {
    const fetches: Deferred<SuggestionResult>[] = [];
    const signals: AbortSignal[] = [];
    const getSuggestions = vi.fn(
      (_input: string, _cursor: number, signal: AbortSignal): Promise<SuggestionResult> => {
        const d = defer<SuggestionResult>();
        fetches.push(d);
        signals.push(signal);
        return d.promise;
      },
    );

    const { result: hook } = renderHook(() =>
      useSuggestionState({ value: 'a', cursor: 1, enabled: true, getSuggestions }),
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(hook.current.state.status).toBe('loading');
    expect(signals[0].aborted).toBe(false);

    act(() => hook.current.dismiss());
    // Dismiss must abort the in-flight controller — otherwise a late
    // resolve dispatches fetch_success and the popover re-opens after
    // the user explicitly closed it.
    expect(signals[0].aborted).toBe(true);
    expect(hook.current.state.status).toBe('dismissed');

    await act(async () => {
      fetches[0].resolve(result(['a']));
      await Promise.resolve();
    });

    expect(hook.current.state.status).toBe('dismissed');
  });

  it('reopen() refetches even when value and cursor have not changed', async () => {
    const getSuggestions = vi.fn().mockResolvedValue(result(['a']));
    const { result: hook } = renderHook(() =>
      useSuggestionState({ value: 'a', cursor: 1, enabled: true, getSuggestions }),
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(getSuggestions).toHaveBeenCalledTimes(1);

    act(() => hook.current.dismiss());
    expect(hook.current.state.status).toBe('dismissed');

    await act(async () => {
      hook.current.reopen();
      await Promise.resolve();
    });
    expect(getSuggestions).toHaveBeenCalledTimes(2);
    expect(hook.current.state.status).toBe('ready');
  });

  it('suppressUntilNextEdit keeps the popover dismissed across the matching value/cursor change', async () => {
    const getSuggestions = vi.fn().mockResolvedValue(result(['a']));
    const { result: hook, rerender } = renderHook(
      ({ value, cursor }: { value: string; cursor: number }) =>
        useSuggestionState({ value, cursor, enabled: true, getSuggestions }),
      { initialProps: { value: 'a', cursor: 1 } },
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(hook.current.state.status).toBe('ready');
    expect(getSuggestions).toHaveBeenCalledTimes(1);

    // Caller signals "the next render with these coordinates is the
    // accept's own setState — don't fetch, stay dismissed".
    act(() => hook.current.suppressUntilNextEdit('accepted_value', 14));
    expect(hook.current.state.status).toBe('dismissed');

    // Parent renders with the post-accept value/cursor (the setState
    // the accept triggered). Hook stays dismissed; no extra fetch.
    await act(async () => {
      rerender({ value: 'accepted_value', cursor: 14 });
      await Promise.resolve();
    });
    expect(hook.current.state.status).toBe('dismissed');
    expect(getSuggestions).toHaveBeenCalledTimes(1);

    // First real edit clears the suppression and triggers a fresh fetch.
    await act(async () => {
      rerender({ value: 'accepted_valuex', cursor: 15 });
      await Promise.resolve();
    });
    expect(getSuggestions).toHaveBeenCalledTimes(2);
    expect(hook.current.state.status).toBe('ready');
  });

  it('reopen() clears a pending suppression so the explicit gesture wins', async () => {
    const getSuggestions = vi.fn().mockResolvedValue(result(['a']));
    const { result: hook } = renderHook(() =>
      useSuggestionState({ value: 'a', cursor: 1, enabled: true, getSuggestions }),
    );
    await act(async () => {
      await Promise.resolve();
    });

    act(() => hook.current.suppressUntilNextEdit('a', 1));
    expect(hook.current.state.status).toBe('dismissed');

    await act(async () => {
      hook.current.reopen();
      await Promise.resolve();
    });
    expect(getSuggestions).toHaveBeenCalledTimes(2);
    expect(hook.current.state.status).toBe('ready');
  });
});

describe('visibleSuggestions', () => {
  it('returns null for idle and dismissed', () => {
    expect(visibleSuggestions({ status: 'idle' })).toBeNull();
    expect(visibleSuggestions({ status: 'dismissed' })).toBeNull();
  });

  it('returns the ready list and range', () => {
    expect(
      visibleSuggestions({
        status: 'ready',
        suggestions: [suggestion('a')],
        range: { start: 1, end: 2 },
        highlighted: 0,
      }),
    ).toEqual({
      suggestions: [suggestion('a')],
      range: { start: 1, end: 2 },
      highlighted: 0,
    });
  });

  it('falls back to previous during loading and error', () => {
    const prev = [suggestion('a')];
    const range = { start: 0, end: 1 };
    // Without previousHighlighted, the carry-forward visible defaults
    // to -1 (nothing highlighted) so the popover doesn't auto-pick.
    expect(visibleSuggestions({ status: 'loading', previous: prev, previousRange: range })).toEqual(
      { suggestions: prev, range, highlighted: -1 },
    );
    expect(
      visibleSuggestions({
        status: 'error',
        message: 'oops',
        previous: prev,
        previousRange: range,
      }),
    ).toEqual({ suggestions: prev, range, highlighted: -1 });
  });

  it('carries previousHighlighted through loading and error', () => {
    const prev = [suggestion('a'), suggestion('b')];
    const range = { start: 0, end: 1 };
    expect(
      visibleSuggestions({
        status: 'loading',
        previous: prev,
        previousRange: range,
        previousHighlighted: 1,
      }),
    ).toEqual({ suggestions: prev, range, highlighted: 1 });
  });
});
