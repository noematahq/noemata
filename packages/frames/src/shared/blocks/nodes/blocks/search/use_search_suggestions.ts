import { ensureError } from '@noemata/std/error.ts';
import { activeNodeTelemetryContext, withNodeTelemetryContext } from '@noemata/telemetry';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import type {
  CompletionKind,
  SQLCompletionSuggestionRequest,
  SQLValidationResult,
  Suggestion,
  SuggestionResult,
} from '@noemata/db/sql_completion/completion_types.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useEffect } from '../../../runtime/hooks/use_effect.ts';
import { RootFrameContext, useFrameRuntime } from '../../../runtime/db_runtime_context.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useOptionalContext } from '../../../runtime/hooks/use_context.ts';
import { statementIdentity } from '../../../runtime/statement_identity.ts';
import { firstValueWithAbort } from '../../../util/first_value_with_abort.ts';

/** Provides SQL suggestions and validation for `@block/search` and `@block/filter_bar`. */
const ALLOWED_KINDS: ReadonlySet<CompletionKind> = new Set([
  'column',
  'function',
  'aggregate',
  'value',
]);

export interface SearchSuggestionCallbacks {
  getSuggestions: (
    request: SQLCompletionSuggestionRequest,
    options: { signal: AbortSignal },
  ) => Promise<SuggestionResult>;
  validate: (input: string, options: { signal: AbortSignal }) => Promise<SQLValidationResult>;
  /**
   * The tables a committed predicate must be scoped to: the authored `table`
   * alone, or every view table when unscoped. Suggestions are the intersection
   * over exactly this set, so anything the bar offered resolves against all of
   * them — which is what makes tagging the filter with the whole set correct
   * rather than optimistic.
   */
  targetTables: readonly string[];
}

export interface SearchSuggestionScope {
  /**
   * The bar's authored `table` scope (a view-table identifier). When set,
   * autocomplete + validation scope to it alone; when omitted, they span every
   * view table. Identity-based, never positional — safe across a view-tables
   * array→record change.
   */
  table?: string;
}

export function useSearchSuggestions({
  table,
}: SearchSuggestionScope = {}): SearchSuggestionCallbacks {
  const frameRuntime = useFrameRuntime();
  const rootFrame = useAsyncValue(useOptionalContext(RootFrameContext));

  // Lookups run from input callbacks outside the reducer cycle. The block's
  // node context is captured here, so a lookup records the identity that the
  // block's queries record.
  const consumer = activeNodeTelemetryContext();
  const consumerId = consumer?.nodeId;
  const traced = useMemo(() => {
    const node =
      consumer === undefined
        ? undefined
        : { ...consumer, identity: statementIdentity(rootFrame, frameRuntime.frame.route) };
    return <T>(lookup: () => Promise<T>): Promise<T> =>
      node === undefined ? lookup() : withNodeTelemetryContext(node, lookup);
  }, [consumerId, rootFrame, frameRuntime]);

  // The tables the predicate scopes to: the authored `table` alone, or every
  // view table when unscoped. The committed filter folds into each table's
  // WHERE, so autocomplete and validation both operate over this exact set —
  // no positionally-chosen "first" table.
  const targetTables = useMemo(() => {
    if (table !== undefined && table.length > 0) {
      return [table];
    }
    return [...frameRuntime.frame.view.lowered.relations.keys()];
  }, [frameRuntime, table]);

  // A signal scoped to this reducer's lifetime for the current runtime. The
  // cross-table lookup below is shared across suggestion requests (cached), so
  // it can't borrow any one request's signal — but it should still be
  // abandoned when the block unmounts or the runtime swaps (HMR / workspace
  // reactivity). `useEffect`'s cleanup aborts the previous controller on both.
  const lifetime = useMemo(() => new AbortController(), [frameRuntime]);
  useEffect(() => () => lifetime.abort(), [lifetime]);

  // Names of columns present in EVERY target table. Used to annotate
  // column-kind suggestions with `crossTable: true` so the popover can
  // bubble them to the top and draw a small "all" badge. Resolves to
  // `null` when there's 0 or 1 target table (no intersection needed; every
  // column is trivially in "all" tables).
  //
  // Deferred behind a getter so this per-table schema lookup fires only
  // when the bar is actually used (first suggestion request, i.e. on
  // focus) — NOT eagerly at block render / page load. The resolved
  // promise is cached for this `frameRuntime`/scope, so repeated suggestion
  // requests share a single fetch.
  const getCrossTableColumns = useMemo(() => {
    let cached: Promise<ReadonlySet<string> | null> | undefined;
    return (): Promise<ReadonlySet<string> | null> => {
      if (cached === undefined) {
        cached =
          targetTables.length <= 1
            ? Promise.resolve(null)
            : frameRuntime.engine
                .metadata(frameRuntime.frame.view)
                .columns({
                  field: '',
                  tables: targetTables,
                  mode: 'intersection',
                  signal: lifetime.signal,
                })
                .then((cols) => new Set(cols.map((c) => c.name)));
      }
      return cached;
    };
  }, [frameRuntime, lifetime, targetTables]);

  const getSuggestions = useMemo(
    () =>
      async (
        request: SQLCompletionSuggestionRequest,
        options: { signal: AbortSignal },
      ): Promise<SuggestionResult> => {
        // Start the cross-table lookup before awaiting completion so the two run
        // concurrently (the getter caches its promise across requests).
        const crossTablePromise = getCrossTableColumns();
        const result = await traced(() =>
          frameRuntime.engine.metadata(frameRuntime.frame.view).complete({
            kind: 'where',
            input: request.input,
            cursor: request.cursor,
            tables: targetTables,
            // The committed filter folds into every target table, so only a column
            // they all resolve is safely offerable. On a view whose tables share
            // nothing this is empty — which is the honest answer, and the signal
            // that the view wants splitting rather than the bar loosening.
            columnMode: 'intersection',
            signal: options.signal,
          }),
        );
        const shaped = shapeSuggestions(result.suggestions, await crossTablePromise);
        return { suggestions: shaped, range: result.range };
      },
    [frameRuntime, targetTables, getCrossTableColumns, traced],
  );

  const validate = useMemo(
    () =>
      async (input: string, options: { signal: AbortSignal }): Promise<SQLValidationResult> => {
        const text = input.trim();
        if (text === '' || targetTables.length === 0) {
          return { errors: [] };
        }
        const filter = { expression: { sql: text, parameters: {} } };
        // One LIMIT 0 probe per target table, in parallel — the predicate must
        // hold against each, since a committed filter folds into every one. A
        // compile-time throw becomes a rejected settle via the async callback.
        const probes = await Promise.allSettled(
          targetTables.map(async (from) => {
            const probe = frameRuntime.engine.plan(
              frameRuntime.engine.compileStatement(
                frameRuntime.frame.view,
                structuredQueryToNode({ select: { as: { valid: '1' } }, from, limit: 0 }),
                { filtered: true },
                { filters: [filter] },
              ),
              { closed: true },
            );
            // Reissued on every keystroke in the filter bar, so it carries the
            // same latency budget as autocomplete rather than a panel's.
            return traced(() =>
              firstValueWithAbort(
                frameRuntime.engine.execute(probe, { kind: 'autocomplete' }),
                options.signal,
              ),
            );
          }),
        );
        if (options.signal.aborted) {
          return { errors: [] };
        }
        const failure = probes.find((probe) => probe.status === 'rejected');
        if (failure && failure.status === 'rejected') {
          return { errors: [{ message: dbErrorMessage(failure.reason), severity: 'error' }] };
        }
        return { errors: [] };
      },
    [frameRuntime, targetTables, traced],
  );

  return useMemo(
    () => ({ getSuggestions, validate, targetTables }),
    [getSuggestions, validate, targetTables],
  );
}

/**
 * The database's error text, trimmed for the input's error banner:
 * ClickHouse wraps the useful part in `Code: N. DB::Exception: …` and
 * suffixes a `(version …)` tag; neither helps the predicate author.
 * The envelope regexes are ClickHouse-specific and no-op on anything
 * else — when a second dialect lands, this normalization belongs on
 * the engine, next to the other dialect-owned services.
 */
function dbErrorMessage(error: unknown): string {
  return (
    ensureError(error)
      .message.split('\n')[0]
      .replace(/^Code: \d+\.\s*DB::Exception:\s*/, '')
      .replace(/\s*\(version [^)]*\)\s*\.?\s*$/, '')
      .trim() || 'Invalid filter predicate'
  );
}

/**
 * Drop suggestions outside {@link ALLOWED_KINDS}, then bubble
 * cross-table columns to the front while preserving relative order
 * within each group.
 */
function shapeSuggestions(
  suggestions: ReadonlyArray<Suggestion>,
  crossTableNames: ReadonlySet<string> | null,
): ReadonlyArray<Suggestion> {
  const allowed = suggestions.filter((s) => ALLOWED_KINDS.has(s.kind));
  if (!crossTableNames) {
    return allowed;
  }
  const tagged = allowed.map((s) =>
    s.kind === 'column' && crossTableNames.has(s.label) ? { ...s, crossTable: true } : s,
  );
  // Stable partition: cross-table columns first, everything else after.
  const front: Suggestion[] = [];
  const back: Suggestion[] = [];
  for (const s of tagged) {
    if (s.crossTable) {
      front.push(s);
    } else {
      back.push(s);
    }
  }
  return front.concat(back);
}
