// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { concat, map, type Observable, of, switchMap, tap, timer } from 'rxjs';
import { createCommandStore } from './command_store.ts';
import type { Command, CommandSearchProvider, CommandSearchResult } from './command_types.ts';
import { useCommandSearch } from './use_command_search.ts';

function frameCommand(id: string): Command {
  return { id, label: id, run: () => {} } as unknown as Command;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useCommandSearch', () => {
  it('delivers the initial (empty) query to providers and clears the spinner', async () => {
    const store = createCommandStore();
    const received: string[] = [];
    // An in-memory provider that answers synchronously — models the empty-query
    // frame list (non-parameterized frames, no DB).
    const provider: CommandSearchProvider = (query$) =>
      query$.pipe(
        tap((q) => received.push(q)),
        map((q) => ({
          commands: q === '' ? [frameCommand('frame:a')] : [frameCommand('frame:b')],
        })),
      );
    store.registerProvider(provider);

    const { result } = renderHook(() => useCommandSearch('', store, { debounceMs: 100 }));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });

    expect(received).toContain('');
    expect(result.current.commands.map((c) => c.id)).toContain('frame:a');
    // A synchronous, in-memory answer must never leave the spinner stuck on.
    expect(result.current.isSearching).toBe(false);
  });

  it('shows searching while a query is outstanding, then clears when results arrive', async () => {
    const store = createCommandStore();
    // Answers 500ms after each query — models a DB-backed expansion.
    const provider: CommandSearchProvider = (query$): Observable<CommandSearchResult> =>
      query$.pipe(
        switchMap((q) =>
          q === ''
            ? of({ commands: [] })
            : timer(500).pipe(map(() => ({ commands: [frameCommand('frame:b')] }))),
        ),
      );
    store.registerProvider(provider);

    const { result, rerender } = renderHook(
      ({ query }) => useCommandSearch(query, store, { debounceMs: 100 }),
      {
        initialProps: { query: '' },
      },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(result.current.isSearching).toBe(false);

    // Type a query: the spinner appears once the debounce elapses with no result.
    rerender({ query: 'svc' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(result.current.isSearching).toBe(true);

    // ...and clears as soon as the result lands.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(result.current.isSearching).toBe(false);
    expect(result.current.commands.map((c) => c.id)).toContain('frame:b');
  });

  it('shows searching from the start when opened with a query and a slow provider', async () => {
    const store = createCommandStore();
    const provider: CommandSearchProvider = (query$): Observable<CommandSearchResult> =>
      query$.pipe(
        switchMap(() => timer(500).pipe(map(() => ({ commands: [frameCommand('frame:b')] })))),
      );
    store.registerProvider(provider);

    // A prefilled query (e.g. `open('service')`): before the provider's first
    // answer the state is "searching", not a "No results" flash — the
    // provider's startWith placeholder counts as pending.
    const { result } = renderHook(() => useCommandSearch('svc', store, { debounceMs: 100 }));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(result.current.isSearching).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(result.current.isSearching).toBe(false);
    expect(result.current.commands.map((c) => c.id)).toContain('frame:b');
  });

  it('keeps searching on across partial (pending) emissions until the last settles', async () => {
    const store = createCommandStore();
    // A staged provider: in-memory matches immediately (still pending), the
    // expansion 500ms later settles the query.
    const provider: CommandSearchProvider = (query$): Observable<CommandSearchResult> =>
      query$.pipe(
        switchMap((q) =>
          q === ''
            ? of({ commands: [] })
            : concat(
                of({ commands: [frameCommand('frame:direct')], pending: true }),
                timer(500).pipe(
                  map(() => ({
                    commands: [frameCommand('frame:direct'), frameCommand('frame:expanded')],
                  })),
                ),
              ),
        ),
      );
    store.registerProvider(provider);

    const { result, rerender } = renderHook(
      ({ query }) => useCommandSearch(query, store, { debounceMs: 100 }),
      {
        initialProps: { query: '' },
      },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });

    // The partial answer renders immediately but keeps the spinner on.
    rerender({ query: 'svc' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(result.current.commands.map((c) => c.id)).toContain('frame:direct');
    expect(result.current.isSearching).toBe(true);

    // The settling emission appends and clears the spinner.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(result.current.isSearching).toBe(false);
    expect(result.current.commands.map((c) => c.id)).toContain('frame:expanded');
  });
});
