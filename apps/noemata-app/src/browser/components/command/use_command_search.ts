import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  BehaviorSubject,
  catchError,
  combineLatest,
  distinctUntilChanged,
  map,
  merge,
  of,
  shareReplay,
  startWith,
  switchMap,
  timer,
} from 'rxjs';
import { ensureError } from '@noemata/std/error.ts';
import type { CommandStore } from './command_store.ts';
import type { Command } from './command_types.ts';

export interface UseCommandSearchOptions {
  /**
   * How long (ms) a query must stay unanswered before the "searching" indicator
   * appears (default `100`). Providers receive the raw query and debounce their
   * own DB work, so this never gates provider results — it only delays the dim,
   * and an arriving result clears it immediately. A fast, in-memory answer (e.g.
   * the empty-query frame list, which resolves before the debounce) therefore
   * never flashes — nor latches — the spinner.
   */
  debounceMs?: number;
  /** When provided, only commands matching the predicate are returned. */
  filter?: (command: Command) => boolean;
}

export interface UseCommandSearchResult {
  /** Grouped results, ordered by group name then label. */
  commands: Command[];
  /**
   * `true` while async providers are catching up with the latest query —
   * either no provider has answered it yet, or one has answered partially
   * (`pending` on its emission) and more results may still arrive.
   */
  isSearching: boolean;
  /**
   * Set when one or more async providers errored. Successful providers' results
   * are still returned in `commands` — the error is surfaced as a non-blocking
   * banner so a single failing provider doesn't hide the rest. Multiple failures
   * are combined into an `AggregateError`.
   */
  error?: Error;
}

/** Per-provider stream result, tagged with any error it raised. */
interface TaggedResult {
  commands: Command[];
  /** The provider's own `pending` flag — more results outstanding. */
  pending: boolean;
  error: Error | undefined;
}

/**
 * Searches registered commands and providers.
 *
 * Static commands are matched synchronously on every render. Each provider is a
 * stream subscribed once for the life of this hook (the command modal session):
 * the live query (a shared {@link BehaviorSubject}) is handed to every provider
 * raw, their result streams are merged, and each emission both updates the list
 * and clears the searching indicator. Providers cancel their own stale work via
 * `switchMap`, so there is no abort signal to thread; unsubscribing on unmount
 * releases whatever they hold warm.
 *
 * A provider that errors surfaces its error (combined across providers into the
 * returned `error`) while the others keep flowing. Its session stream ends on
 * the error; reopening the palette resubscribes and retries.
 */
export function useCommandSearch(
  query: string,
  store: CommandStore,
  options?: UseCommandSearchOptions,
): UseCommandSearchResult {
  const debounceMs = options?.debounceMs ?? 100;

  const subscribe = useCallback((cb: () => void) => store.subscribe(cb), [store]);
  const getSnapshot = useCallback(() => store.getSnapshot(), [store]);

  const snapshot = useSyncExternalStore(subscribe, getSnapshot);

  // A hot stream of the live query, seeded with the initial value. Created once
  // (lazy initial state), fed by the effect below, and completed on unmount so
  // provider streams end.
  const [query$] = useState(() => new BehaviorSubject(query));

  useEffect(() => {
    query$.next(query);
  }, [query, query$]);

  useEffect(() => () => query$.complete(), [query$]);

  const [asyncResults, setAsyncResults] = useState<Command[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [error, setError] = useState<Error | undefined>(undefined);

  useEffect(() => {
    const providers = [...snapshot.providers];

    // The live, de-duplicated query — handed to providers raw. Cancelling stale
    // work as the query changes is the provider's own concern (per the
    // `CommandSearchProvider` contract), so a provider can abort an in-flight
    // request the instant a key is pressed and debounce the next fire itself,
    // rather than only seeing the query after a central debounce.
    //
    // `shareReplay({ bufferSize: 1 })`, not plain `share()`: providers subscribe
    // *after* the "query" arm below, so a non-replaying multicast would deliver
    // the current query only to that first subscriber and the providers would
    // sit idle until the next keystroke — leaving the modal blank on open (the
    // initial query is `''`, which `distinctUntilChanged` then never re-emits).
    // Replaying the latest value hands every late subscriber the current query.
    // `refCount` tears the source down with the last subscriber (modal close).
    const live$ = query$.pipe(
      distinctUntilChanged(),
      shareReplay({ refCount: true, bufferSize: 1 }),
    );

    // Each provider's results tagged with any error. `startWith` lets
    // `combineLatest` emit before every provider has produced — tagged
    // `pending`, since a provider that hasn't answered the query yet IS
    // outstanding (otherwise this synchronous emission would supersede the
    // armed spinner timer and a prefilled-query palette would flash
    // "No results" until the first real answer). `catchError` turns a failing
    // provider into a tagged-empty result rather than stalling the others.
    // With no providers, results are a constant empty list.
    const results$ =
      providers.length === 0
        ? of<TaggedResult>({ commands: [], pending: false, error: undefined })
        : combineLatest(
            providers.map((provider) =>
              provider(live$).pipe(
                map((result): TaggedResult => ({
                  commands: result.commands,
                  pending: result.pending ?? false,
                  error: undefined,
                })),
                catchError((reason: unknown) =>
                  of<TaggedResult>({ commands: [], pending: false, error: ensureError(reason) }),
                ),
                startWith<TaggedResult>({ commands: [], pending: true, error: undefined }),
              ),
            ),
          ).pipe(
            map((tagged) => ({
              commands: tagged.flatMap((item) => item.commands),
              // Any provider still resolving keeps the searching indicator on.
              pending: tagged.some((item) => item.pending),
              error: combineErrors(tagged.flatMap((item) => (item.error ? [item.error] : []))),
            })),
          );

    // `isSearching` means "the live query's results are still outstanding", not
    // "the debounce elapsed". A query change arms a debounced spinner; a results
    // emission supersedes any armed timer and carries the providers' own
    // `pending` — a partial answer (in-memory matches while DB lookups still
    // run) renders immediately yet keeps the spinner on until the last stage
    // settles. This ordering is what keeps a fast, in-memory answer (the
    // empty-query frame list resolves before the debounce) from latching the
    // spinner on forever — the bug where opening the modal showed a
    // never-resolving loading state. Keeping the list update on the same stream
    // means a result both renders and updates the spinner in one emission, so
    // the two can never disagree.
    const subscription = merge(
      live$.pipe(map(() => ({ kind: 'query' as const }))),
      results$.pipe(map((result) => ({ kind: 'results' as const, result }))),
    )
      .pipe(
        switchMap((event) =>
          event.kind === 'results'
            ? of({ result: event.result, searching: event.result.pending })
            : // A pending query dims the list only if it stays unanswered past
              // the debounce; a result arriving (above) cancels this timer.
              timer(debounceMs).pipe(map(() => ({ result: undefined, searching: true }))),
        ),
      )
      .subscribe((update) => {
        if (update.result !== undefined) {
          setAsyncResults(update.result.commands);
          setError(update.result.error);
        }
        setIsSearching(update.searching);
      });

    return () => subscription.unsubscribe();
  }, [snapshot.providers, debounceMs, query$]);

  const filter = options?.filter;
  // Memoized so `commands` keeps its identity across unrelated re-renders
  // (highlight moves, spinner toggles) — downstream memos (the palette's
  // block building) key off it.
  const commands = useMemo(() => {
    const lowerQuery = query.toLowerCase();
    const staticMatches = [...snapshot.commands.values()].filter(
      (cmd) =>
        lowerQuery === '' ||
        cmd.label.toLowerCase().includes(lowerQuery) ||
        cmd.id.toLowerCase().includes(lowerQuery),
    );
    const allCommands = deduplicateCommands([...staticMatches, ...asyncResults]);
    return filter ? allCommands.filter(filter) : allCommands;
  }, [snapshot, query, asyncResults, filter]);

  return {
    commands,
    isSearching,
    error,
  };
}

/** Combines provider errors into a single Error (or `undefined` if none). */
function combineErrors(errors: Error[]): Error | undefined {
  if (errors.length === 0) {
    return undefined;
  }
  if (errors.length === 1) {
    return errors[0];
  }
  return new AggregateError(errors, `${errors.length} command providers failed`);
}

function deduplicateCommands(commands: Command[]): Command[] {
  const seen = new Set<string>();
  const result: Command[] = [];
  for (const cmd of commands) {
    if (!seen.has(cmd.id)) {
      seen.add(cmd.id);
      result.push(cmd);
    }
  }
  return result;
}
