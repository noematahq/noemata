import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import type { Suggestion, SuggestionResult } from '@noemata/db/sql_completion/completion_types.ts';
import type { DBViewMetadata } from '../../../../db/db_view_metadata.ts';
import type { Filter, FilterAPI } from '../../../runtime/filter_context.ts';
import { useFilterContext } from '../../../runtime/filter_context.ts';
import { ownFilters } from '../../../runtime/filter_test_helpers.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useEffect } from '../../../runtime/hooks/use_effect.ts';
import { elementResult } from '../../../runtime/reducer.ts';
import { createMockFrameRuntime, compileMockNode } from '../../testing/create_mock_db_runtime.ts';
import { createTestEngine, renderUnwrappedAndSettle } from '../../testing/create_test_engine.ts';
import { parameterizedViewOf } from '../../../../testing/view_fixtures.ts';

/**
 * Capture-block helper: snapshots the active FilterAPI into the test
 * scope so we can assert on what `@block/search` writes when wrapped
 * in `@block/filter_context`. Used as a sibling of `@block/search` so
 * both see the same FilterAPI.
 */
function makeCaptureBlock(captured: { api?: FilterAPI }) {
  return {
    reduce: () => {
      const api = useAsyncValue(useFilterContext());
      useEffect(() => {
        if (api) {
          captured.api = api;
        }
        return undefined;
      }, [api]);
      return elementResult({ '@element/capture': {} });
    },
  };
}

function suggestion(label: string, kind: Suggestion['kind']): Suggestion {
  return { label, insertText: label, kind };
}

interface AutocompleteOverrides {
  /** Suggestions to return regardless of context. */
  complete?: SuggestionResult;
  /** Columns to surface for `intersection` mode lookups. */
  intersectionColumns?: ReadonlyArray<{ name: string; type: string }>;
}

function makeAutocomplete(overrides: AutocompleteOverrides = {}): DBViewMetadata {
  const completeResult: SuggestionResult = overrides.complete ?? {
    suggestions: [],
    range: { start: 0, end: 0 },
  };
  const intersection = overrides.intersectionColumns ?? [];
  return {
    complete: async () => completeResult,
    columns: async (opts) => (opts.mode === 'intersection' ? intersection.slice() : []),
    values: (async () => []) as DBViewMetadata['values'],
    columnNames: async () => new Set(),
    checkSeries: async () => [],
    check: async () => {},
  };
}

describe('@block/search', () => {
  test('renders the element with no filter snapshot', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, { '@block/search': {} });

    expect(snapshot.root!.type).toBe('@element/search');
    expect(snapshot.root!.props).not.toHaveProperty('filters');
    expect(typeof snapshot.root!.props!.onFilterChange).toBe('function');
    expect(typeof snapshot.root!.props!.getSuggestions).toBe('function');
    expect(typeof snapshot.root!.props!.validate).toBe('function');
    engine.dispose();
  });

  test('forwards placeholder', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/search': { placeholder: 'Find spans…' },
    });

    expect(snapshot.root!.props).toMatchObject({ placeholder: 'Find spans…' });
    engine.dispose();
  });

  test('without a surrounding FilterContext, onFilterChange silently no-ops', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, { '@block/search': {} });

    const onFilterChange = snapshot.root!.props!.onFilterChange as (
      next: Filter | undefined,
    ) => void;
    // No throw, no observable side effect — the call just dead-ends.
    expect(() =>
      onFilterChange({
        expression: { sql: 'status = 200', parameters: {} },
        label: 'status = 200',
      }),
    ).not.toThrow();
    engine.dispose();
  });

  test('inside @block/filter_context: onFilterChange writes through the surrounding API', async () => {
    const captured: { api?: FilterAPI } = {};
    const engine = await createTestEngine({ '@block/capture': makeCaptureBlock(captured) });

    const searchSnapshot = await renderUnwrappedAndSettle(engine, {
      '@block/filter_context': { '@block/search': {} },
    });
    await renderUnwrappedAndSettle(engine, {
      '@block/filter_context': { '@block/capture': {} },
    });

    expect(captured.api).toBeDefined();
    const onFilterChange = searchSnapshot.root!.props!.onFilterChange as (
      next: Filter | undefined,
    ) => void;
    onFilterChange({ expression: { sql: 'service = 1', parameters: {} }, label: 'service' });

    expect(await ownFilters(captured.api!)).toMatchObject([
      { expression: { sql: 'service = 1' }, label: 'service' },
    ]);
    engine.dispose();
  });

  test('re-committing replaces the bar’s own filter rather than appending', async () => {
    const captured: { api?: FilterAPI } = {};
    const engine = await createTestEngine({ '@block/capture': makeCaptureBlock(captured) });

    const searchSnapshot = await renderUnwrappedAndSettle(engine, {
      '@block/filter_context': { '@block/search': {} },
    });
    await renderUnwrappedAndSettle(engine, {
      '@block/filter_context': { '@block/capture': {} },
    });

    const onFilterChange = searchSnapshot.root!.props!.onFilterChange as (
      next: Filter | undefined,
    ) => void;
    onFilterChange({ expression: { sql: 'service = 1', parameters: {} }, label: 'first' });
    onFilterChange({ expression: { sql: 'service = 2', parameters: {} }, label: 'second' });

    expect(await ownFilters(captured.api!)).toMatchObject([{ label: 'second' }]);
    engine.dispose();
  });

  /**
   * The bar is write-only, so it used to commit by replacing the context's
   * entire list — silently deleting filters registered by siblings (a
   * `@block/facet` selection, a filter-bar pill). It now owns exactly the one
   * entry it registered, and touches nothing else.
   */
  test('committing and clearing leave other contributors’ filters alone', async () => {
    const captured: { api?: FilterAPI } = {};
    const engine = await createTestEngine({ '@block/capture': makeCaptureBlock(captured) });

    const searchSnapshot = await renderUnwrappedAndSettle(engine, {
      '@block/filter_context': { '@block/search': {} },
    });
    await renderUnwrappedAndSettle(engine, {
      '@block/filter_context': { '@block/capture': {} },
    });

    captured.api!.add({ expression: { sql: 'from_facet = 1', parameters: {} }, label: 'facet' });

    const onFilterChange = searchSnapshot.root!.props!.onFilterChange as (
      next: Filter | undefined,
    ) => void;
    onFilterChange({ expression: { sql: 'typed = 1', parameters: {} }, label: 'typed' });

    expect(await ownFilters(captured.api!)).toMatchObject([{ label: 'facet' }, { label: 'typed' }]);

    // Empty Enter retires only the bar's own filter.
    onFilterChange(undefined);

    expect(await ownFilters(captured.api!)).toMatchObject([{ label: 'facet' }]);
    engine.dispose();
  });

  /**
   * Re-typing edits the bar's entry in place. Remove-then-add would emit
   * `allFilters$` twice — every query in the frame recompiling and running once
   * against a transient state with no filter — and would move the bar's pill to
   * the end of the list each time.
   */
  test('re-committing is one write that keeps the pill in place', async () => {
    const captured: { api?: FilterAPI } = {};
    const engine = await createTestEngine({ '@block/capture': makeCaptureBlock(captured) });

    const searchSnapshot = await renderUnwrappedAndSettle(engine, {
      '@block/filter_context': { '@block/search': {} },
    });
    await renderUnwrappedAndSettle(engine, {
      '@block/filter_context': { '@block/capture': {} },
    });

    const onFilterChange = searchSnapshot.root!.props!.onFilterChange as (
      next: Filter | undefined,
    ) => void;
    onFilterChange({ expression: { sql: 'typed = 1', parameters: {} }, label: 'first' });
    captured.api!.add({ expression: { sql: 'from_facet = 1', parameters: {} }, label: 'facet' });

    const emissions: string[][] = [];
    const sub = captured.api!.allFilters$.subscribe((filters) =>
      emissions.push(filters.map((filter) => filter.label ?? '')),
    );
    onFilterChange({ expression: { sql: 'typed = 2', parameters: {} }, label: 'second' });
    sub.unsubscribe();

    // The replay, then exactly one write — and the bar keeps its position.
    expect(emissions).toEqual([
      ['first', 'facet'],
      ['second', 'facet'],
    ]);
    engine.dispose();
  });

  test('getSuggestions drops kinds outside {column, function, aggregate, value}', async () => {
    const frameRuntime = createMockFrameRuntime({
      view: parameterizedViewOf({ spans: { table: 'spans', scalars: new Map() } }),
      metadata: makeAutocomplete({
        complete: {
          suggestions: [
            suggestion('SELECT', 'keyword'),
            suggestion('status_code', 'column'),
            suggestion('AND', 'post_rhs_operator'),
            suggestion('count', 'aggregate'),
            suggestion('toString', 'function'),
            suggestion('200', 'value'),
            suggestion('users', 'table'),
          ],
          range: { start: 0, end: 0 },
        },
      }),
    });
    const engine = await createTestEngine(undefined, undefined, undefined, frameRuntime);
    const snapshot = await renderUnwrappedAndSettle(engine, { '@block/search': {} });
    const getSuggestions = snapshot.root!.props!.getSuggestions as (
      req: { input: string; cursor: number },
      opts: { signal: AbortSignal },
    ) => Promise<SuggestionResult>;

    const result = await getSuggestions(
      { input: '', cursor: 0 },
      { signal: new AbortController().signal },
    );
    expect(result.suggestions.map((s) => s.label)).toEqual([
      'status_code',
      'count',
      'toString',
      '200',
    ]);
    engine.dispose();
  });

  test('getSuggestions annotates and bubbles cross-table columns to the top', async () => {
    const frameRuntime = createMockFrameRuntime({
      view: parameterizedViewOf({
        spans: { table: 'spans', scalars: new Map() },
        logs: { table: 'logs', scalars: new Map() },
      }),
      metadata: makeAutocomplete({
        complete: {
          suggestions: [
            suggestion('service_name', 'column'),
            suggestion('trace_id', 'column'),
            suggestion('span_kind', 'column'),
            suggestion('toString', 'function'),
          ],
          range: { start: 0, end: 0 },
        },
        // service_name + trace_id present in every table; span_kind isn't.
        intersectionColumns: [
          { name: 'service_name', type: 'String' },
          { name: 'trace_id', type: 'String' },
        ],
      }),
    });
    const engine = await createTestEngine(undefined, undefined, undefined, frameRuntime);
    const snapshot = await renderUnwrappedAndSettle(engine, { '@block/search': {} });
    const getSuggestions = snapshot.root!.props!.getSuggestions as (
      req: { input: string; cursor: number },
      opts: { signal: AbortSignal },
    ) => Promise<SuggestionResult>;

    const result = await getSuggestions(
      { input: '', cursor: 0 },
      { signal: new AbortController().signal },
    );
    expect(result.suggestions).toEqual([
      { label: 'service_name', insertText: 'service_name', kind: 'column', crossTable: true },
      { label: 'trace_id', insertText: 'trace_id', kind: 'column', crossTable: true },
      { label: 'span_kind', insertText: 'span_kind', kind: 'column' },
      { label: 'toString', insertText: 'toString', kind: 'function' },
    ]);
    engine.dispose();
  });

  test('does not fetch cross-table columns at block render — only on the first suggestion request, then caches', async () => {
    let intersectionCalls = 0;
    const autocomplete = makeAutocomplete({
      complete: {
        suggestions: [suggestion('service_name', 'column')],
        range: { start: 0, end: 0 },
      },
      intersectionColumns: [{ name: 'service_name', type: 'String' }],
    });
    const baseColumns = autocomplete.columns;
    autocomplete.columns = (async (opts) => {
      if (opts.mode === 'intersection') {
        intersectionCalls++;
      }
      return baseColumns(opts);
    }) as DBViewMetadata['columns'];

    const frameRuntime = createMockFrameRuntime({
      view: parameterizedViewOf({
        spans: { table: 'spans', scalars: new Map() },
        logs: { table: 'logs', scalars: new Map() },
      }),
      metadata: autocomplete,
    });
    const engine = await createTestEngine(undefined, undefined, undefined, frameRuntime);
    const snapshot = await renderUnwrappedAndSettle(engine, { '@block/search': {} });
    const getSuggestions = snapshot.root!.props!.getSuggestions as (
      req: { input: string; cursor: number },
      opts: { signal: AbortSignal },
    ) => Promise<SuggestionResult>;

    // The block has rendered (page load) without any suggestion request —
    // the (potentially expensive) cross-table schema lookup must not have run.
    expect(intersectionCalls).toBe(0);

    await getSuggestions({ input: '', cursor: 0 }, { signal: new AbortController().signal });
    expect(intersectionCalls).toBe(1);

    // A second request reuses the cached promise rather than refetching.
    await getSuggestions({ input: 's', cursor: 1 }, { signal: new AbortController().signal });
    expect(intersectionCalls).toBe(1);
    engine.dispose();
  });

  test('validate round-trips a LIMIT 0 probe with the predicate as a context filter', async () => {
    const capturedContexts: unknown[] = [];
    const executed: string[] = [];
    let failNext = false;
    const runtime = createMockFrameRuntime({
      view: parameterizedViewOf({ spans: { table: 'spans', scalars: new Map() } }),
      compileViewQuery: (query, context) => {
        capturedContexts.push(context);
        return compileMockNode(query);
      },
      engine: {
        query: async (query) => {
          executed.push(typeof query === 'string' ? query : query.sql);
          if (failNext) {
            failNext = false;
            throw new Error(
              "Code: 47. DB::Exception: Missing columns: 'nope' (UNKNOWN_IDENTIFIER) (version 25.1.1)",
            );
          }
          return Table.fromArrays({});
        },
      },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, runtime);
    const snapshot = await renderUnwrappedAndSettle(engine, { '@block/search': {} });
    const validate = snapshot.root!.props!.validate as (
      input: string,
      options: { signal: AbortSignal },
    ) => Promise<{ errors: ReadonlyArray<{ message: string; severity: string }> }>;
    const signal = new AbortController().signal;

    // Empty input short-circuits — no compile, no round-trip.
    await expect(validate('   ', { signal })).resolves.toEqual({ errors: [] });
    expect(executed).toHaveLength(0);

    failNext = true;
    const invalid = await validate('nope = 1', { signal });
    expect(invalid.errors).toEqual([
      { message: "Missing columns: 'nope' (UNKNOWN_IDENTIFIER)", severity: 'error' },
    ]);

    const valid = await validate('status = 200', { signal });
    expect(valid.errors).toEqual([]);

    // Each attempt compiled a LIMIT 0 probe carrying the predicate as a
    // query-context filter (the same fold a committed filter gets).
    expect(executed).toHaveLength(2);
    expect(executed.every((sql) => sql.includes('LIMIT 0'))).toBe(true);
    expect(capturedContexts).toEqual([
      { filtered: true, filters: [{ expression: { sql: 'nope = 1', parameters: {} } }] },
      { filtered: true, filters: [{ expression: { sql: 'status = 200', parameters: {} } }] },
    ]);
    engine.dispose();
  });

  test('tags committed filters with the authored `table` scope', async () => {
    const captured: { api?: FilterAPI } = {};
    const engine = await createTestEngine({ '@block/capture': makeCaptureBlock(captured) });

    const searchSnapshot = await renderUnwrappedAndSettle(engine, {
      '@block/filter_context': { '@block/search': { table: 'spans' } },
    });
    await renderUnwrappedAndSettle(engine, {
      '@block/filter_context': { '@block/capture': {} },
    });

    const onFilterChange = searchSnapshot.root!.props!.onFilterChange as (
      next: Filter | undefined,
    ) => void;
    onFilterChange({ expression: { sql: 'service = 1', parameters: {} }, label: 'service' });

    expect(await ownFilters(captured.api!)).toMatchObject([
      { expression: { sql: 'service = 1' }, tables: ['spans'] },
    ]);
    engine.dispose();
  });

  test('validate probes every target table so a predicate invalid on any of them fails', async () => {
    const executed: string[] = [];
    const runtime = createMockFrameRuntime({
      view: parameterizedViewOf({
        spans: { table: 'spans', scalars: new Map() },
        logs: { table: 'logs', scalars: new Map() },
      }),
      compileViewQuery: (query) => compileMockNode(query),
      engine: {
        query: async (query) => {
          const sql = typeof query === 'string' ? query : query.sql;
          executed.push(sql);
          if (sql.includes('logs')) {
            throw new Error(
              "Code: 47. DB::Exception: Missing columns: 'DurationMs' (UNKNOWN_IDENTIFIER) (version 25.1.1)",
            );
          }
          return Table.fromArrays({});
        },
      },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, runtime);
    const snapshot = await renderUnwrappedAndSettle(engine, { '@block/search': {} });
    const validate = snapshot.root!.props!.validate as (
      input: string,
      options: { signal: AbortSignal },
    ) => Promise<{ errors: ReadonlyArray<{ message: string; severity: string }> }>;

    const result = await validate('DurationMs > 5', { signal: new AbortController().signal });
    // One probe per view table — the predicate is valid on `spans` but not `logs`.
    expect(executed).toHaveLength(2);
    expect(result.errors).toEqual([
      { message: "Missing columns: 'DurationMs' (UNKNOWN_IDENTIFIER)", severity: 'error' },
    ]);
    engine.dispose();
  });

  /**
   * The committed filter folds into every target table, so the bar may only
   * offer a column all of them resolve. On a view whose tables share nothing
   * that set is empty — the honest answer, and the signal that the view wants
   * splitting rather than the bar loosening.
   */
  test('suggests the intersection of the target tables’ columns', async () => {
    const runtime = createMockFrameRuntime({
      view: parameterizedViewOf({
        spans: { table: 'spans', scalars: new Map() },
        logs: { table: 'logs', scalars: new Map() },
      }),
      metadata: {
        ...makeAutocomplete(),
        complete: async (request) => ({
          suggestions: [suggestion(request.columnMode ?? 'union', 'column')],
          range: { start: 0, end: 0 },
        }),
      },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, runtime);
    const snapshot = await renderUnwrappedAndSettle(engine, { '@block/search': {} });
    const getSuggestions = snapshot.root!.props!.getSuggestions as (
      req: { input: string; cursor: number },
      opts: { signal: AbortSignal },
    ) => Promise<SuggestionResult>;

    const result = await getSuggestions(
      { input: '', cursor: 0 },
      { signal: new AbortController().signal },
    );
    expect(result.suggestions.map((s) => s.label)).toEqual(['intersection']);
    engine.dispose();
  });

  test('a committed predicate names every table the bar suggested against', async () => {
    const captured: { api?: FilterAPI } = {};
    const runtime = createMockFrameRuntime({
      view: parameterizedViewOf({
        spans: { table: 'spans', scalars: new Map() },
        logs: { table: 'logs', scalars: new Map() },
      }),
    });
    const engine = await createTestEngine(
      { '@block/capture': makeCaptureBlock(captured) },
      undefined,
      undefined,
      runtime,
    );
    const searchSnapshot = await renderUnwrappedAndSettle(engine, {
      '@block/filter_context': { '@block/search': {} },
    });
    await renderUnwrappedAndSettle(engine, {
      '@block/filter_context': { '@block/capture': {} },
    });
    const onFilterChange = searchSnapshot.root!.props!.onFilterChange as (
      filter: Filter | undefined,
    ) => void;

    onFilterChange({ expression: { sql: 'ServiceName = 1', parameters: {} }, label: 's' });

    expect(await ownFilters(captured.api!)).toMatchObject([{ tables: ['spans', 'logs'] }]);
    engine.dispose();
  });

  test('an explicit `table` scopes validation to that table alone', async () => {
    const executed: string[] = [];
    const runtime = createMockFrameRuntime({
      view: parameterizedViewOf({
        spans: { table: 'spans', scalars: new Map() },
        logs: { table: 'logs', scalars: new Map() },
      }),
      compileViewQuery: (query) => compileMockNode(query),
      engine: {
        query: async (query) => {
          const sql = typeof query === 'string' ? query : query.sql;
          executed.push(sql);
          if (sql.includes('logs')) {
            throw new Error(
              "Code: 47. DB::Exception: Missing columns: 'x' (UNKNOWN_IDENTIFIER) (version 25.1.1)",
            );
          }
          return Table.fromArrays({});
        },
      },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, runtime);
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/search': { table: 'spans' },
    });
    const validate = snapshot.root!.props!.validate as (
      input: string,
      options: { signal: AbortSignal },
    ) => Promise<{ errors: ReadonlyArray<{ message: string; severity: string }> }>;

    const result = await validate('x = 1', { signal: new AbortController().signal });
    // Only `spans` is probed — `logs` (which would reject) is out of scope.
    expect(executed).toHaveLength(1);
    expect(executed[0]).toContain('spans');
    expect(result.errors).toEqual([]);
    engine.dispose();
  });

  test('an explicit single `table` skips the cross-table intersection lookup', async () => {
    let intersectionCalls = 0;
    const autocomplete = makeAutocomplete({
      complete: {
        suggestions: [suggestion('service_name', 'column')],
        range: { start: 0, end: 0 },
      },
      intersectionColumns: [{ name: 'service_name', type: 'String' }],
    });
    const baseColumns = autocomplete.columns;
    autocomplete.columns = (async (opts) => {
      if (opts.mode === 'intersection') {
        intersectionCalls++;
      }
      return baseColumns(opts);
    }) as DBViewMetadata['columns'];

    const frameRuntime = createMockFrameRuntime({
      view: parameterizedViewOf({
        spans: { table: 'spans', scalars: new Map() },
        logs: { table: 'logs', scalars: new Map() },
      }),
      metadata: autocomplete,
    });
    const engine = await createTestEngine(undefined, undefined, undefined, frameRuntime);
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/search': { table: 'spans' },
    });
    const getSuggestions = snapshot.root!.props!.getSuggestions as (
      req: { input: string; cursor: number },
      opts: { signal: AbortSignal },
    ) => Promise<SuggestionResult>;

    // Scoped to one table, there is no intersection to compute — the (possibly
    // expensive) cross-table schema lookup must not run.
    await getSuggestions({ input: '', cursor: 0 }, { signal: new AbortController().signal });
    expect(intersectionCalls).toBe(0);
    engine.dispose();
  });
});
