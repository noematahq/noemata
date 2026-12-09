import { BehaviorSubject } from 'rxjs';
import { describe, expect, test, vi } from 'vitest';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { Table } from '@noemata/table/table.ts';
import {
  compileOverView,
  createMockFrameRuntime,
} from '../nodes/testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../nodes/testing/create_test_engine.ts';
import { findSnapshotNode } from '../nodes/testing/find_snapshot_node.ts';
import { waitForSettled } from '../../runner/wait_for_settled.ts';
import { buildView, parameterizedViewOf, tableBinding } from '../../testing/view_fixtures.ts';
import { elementResult } from './reducer.ts';
import { useAsyncValue } from './hooks/use_async_value.ts';
import { useEffect } from './hooks/use_effect.ts';
import { currentOwnEntries, useFilterContext, type FilterAPI } from './filter_context.ts';
import { ownFilters } from './filter_test_helpers.ts';
import { buildFieldInFilter, useFieldInFilter } from './use_field_in_filter.ts';

/** Publishes the active FilterAPI so a test can assert on what the hook wrote. */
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

/** Drives `useFieldInFilter` from a subject the test controls. */
function makeSelectionBlock(field: string, selected$: BehaviorSubject<string[]>) {
  return {
    reduce: () => {
      useFieldInFilter(field, selected$);
      return elementResult({ '@element/capture': {} });
    },
  };
}

async function harness(field: string, selected$: BehaviorSubject<string[]>) {
  const captured: { api?: FilterAPI } = {};
  const engine = await createTestEngine({
    '@block/capture': makeCaptureBlock(captured),
    '@block/selection': makeSelectionBlock(field, selected$),
  });
  await renderAndSettle(engine, {
    '@block/filter_context': {
      '@block/column': { items: [{ '@block/selection': {} }, { '@block/capture': {} }] },
    },
  });
  return { engine, api: captured.api! };
}

/** Whether a query binds the selected service value. */
function readsSelection(input: QueryFragment): boolean {
  return Object.values(toFragmentObject(input).parameters ?? {}).includes('api');
}

describe('useFieldInFilter', () => {
  test('waits for a selection before reading schemas and cancels a cleared selection', async () => {
    const selected$ = new BehaviorSubject<string[]>([]);
    const runtime = disjointRuntime({ traces: ['ServiceName'], parts: ['name'] });
    const pending = Promise.withResolvers<ReadonlySet<string>>();
    const columns = vi
      .spyOn(runtime.engine.metadata(runtime.frame.view), 'columnNames')
      .mockImplementation(() => pending.promise);
    const captured: { api?: FilterAPI } = {};
    const engine = await createTestEngine(
      {
        '@block/capture': makeCaptureBlock(captured),
        '@block/selection': makeSelectionBlock('ServiceName', selected$),
      },
      undefined,
      undefined,
      runtime,
    );
    await renderAndSettle(engine, {
      '@block/filter_context': {
        '@block/column': { items: [{ '@block/selection': {} }, { '@block/capture': {} }] },
      },
    });
    expect(columns).not.toHaveBeenCalled();
    selected$.next(['api']);
    expect(columns.mock.calls.map(([table]) => table)).toEqual(['traces', 'parts']);
    expect(await ownFilters(captured.api!)).toEqual([]);
    await vi.waitFor(() =>
      expect(engine.buildSnapshot()).toMatchObject({ loading: true, settled: false }),
    );
    selected$.next([]);
    expect(columns.mock.calls.every(([, { signal }]) => signal.aborted)).toBe(true);
    await engine.waitUntilSettled();
    expect(engine.buildSnapshot()).toMatchObject({ loading: false, settled: true, errorCount: 0 });
    pending.resolve(new Set(['ServiceName']));
    expect(await ownFilters(captured.api!)).toEqual([]);
    engine.dispose();
  });

  test.each(['field_filter', 'facet'] as const)(
    '%s keeps engine and CLI waiters pending through scope discovery and the filtered query',
    async (block) => {
      const schema = Promise.withResolvers<ReadonlySet<string>>();
      const filteredData = Promise.withResolvers<Table>();
      const selected$ = new BehaviorSubject(['api']);
      const view = buildView({ tables: { traces: tableBinding({ table: 'otel_traces' }) } });
      const query = vi.fn(async (input: QueryFragment) => {
        return readsSelection(input)
          ? filteredData.promise
          : Table.fromDocuments([{ ServiceName: 'unfiltered' }]);
      });
      const runtime = createMockFrameRuntime({
        view,
        compileViewQuery: compileOverView(view),
        metadata: { columnNames: () => schema.promise },
        engine: { query },
      });
      const engine = await createTestEngine(undefined, undefined, undefined, runtime);
      const onSettled = vi.fn();
      const subscription = engine.renderComplete$.subscribe(() => {
        if (engine.buildSnapshot().settled) {
          onSettled();
        }
      });
      const completed = { engine: false, cli: false };
      try {
        engine.render({
          '@block/filter_context': {
            '@block/column': {
              items: [
                {
                  [`@block/${block}`]: {
                    field: 'ServiceName',
                    selected: { '@expr/raw': selected$ },
                  },
                },
                {
                  '@block/table': {
                    from: { '@expr/query': 'SELECT ServiceName FROM traces' },
                    overflow: { scroll: {} },
                  },
                },
              ],
            },
          },
        });
        const engineSettled = engine.waitUntilSettled().then(() => {
          completed.engine = true;
        });
        const cliSettled = waitForSettled(engine, 5_000).then((settled) => {
          completed.cli = true;
          return settled;
        });
        const tableChildren = () =>
          findSnapshotNode(engine.buildSnapshot().root, '@element/table')?.props?.children;

        await vi.waitFor(() =>
          expect(tableChildren()).toMatchObject({
            rows: [{ c0: { props: { text: 'unfiltered' } } }],
          }),
        );
        expect(completed).toEqual({ engine: false, cli: false });
        expect(onSettled).not.toHaveBeenCalled();

        schema.resolve(new Set(['ServiceName']));
        await vi.waitFor(() =>
          expect(query.mock.calls.some(([input]) => readsSelection(input))).toBe(true),
        );
        expect(engine.buildSnapshot()).toMatchObject({
          loading: true,
          settled: false,
          errorCount: 0,
        });
        expect(completed).toEqual({ engine: false, cli: false });
        expect(onSettled).not.toHaveBeenCalled();

        filteredData.resolve(Table.fromDocuments([{ ServiceName: 'api' }]));
        expect(await Promise.all([engineSettled, cliSettled])).toEqual([undefined, true]);
        expect(tableChildren()).toMatchObject({
          rows: [{ c0: { props: { text: 'api' } } }],
        });
        expect(engine.buildSnapshot()).toMatchObject({
          loading: false,
          settled: true,
          errorCount: 0,
        });
        expect(onSettled).toHaveBeenCalled();
      } finally {
        subscription.unsubscribe();
        engine.dispose();
        schema.resolve(new Set());
        filteredData.resolve(Table.fromDocuments([]));
      }
    },
  );

  test.each(['field_filter', 'facet'] as const)(
    '%s suspends until the latest selection is scoped and committed',
    async (block) => {
      const selected$ = new BehaviorSubject<string[]>([]);
      const runtime = disjointRuntime({ traces: ['ServiceName'] });
      const pending = Promise.withResolvers<ReadonlySet<string>>();
      const columns = vi
        .spyOn(runtime.engine.metadata(runtime.frame.view), 'columnNames')
        .mockImplementation(() => pending.promise);
      const captured: { api?: FilterAPI } = {};
      const engine = await createTestEngine(
        { '@block/capture': makeCaptureBlock(captured) },
        undefined,
        undefined,
        runtime,
      );
      try {
        await renderAndSettle(engine, {
          '@block/filter_context': {
            '@block/column': {
              items: [
                {
                  [`@block/${block}`]: {
                    field: 'ServiceName',
                    selected: { '@expr/raw': selected$ },
                  },
                },
                { '@block/capture': {} },
              ],
            },
          },
        });
        expect(columns).not.toHaveBeenCalled();
        selected$.next(['api']);
        await vi.waitFor(() =>
          expect(engine.buildSnapshot()).toMatchObject({
            loading: true,
            settled: false,
            errorCount: 0,
          }),
        );
        expect(await ownFilters(captured.api!)).toEqual([]);

        selected$.next(['web']);
        expect(columns.mock.calls[0][1].signal.aborted).toBe(true);
        pending.resolve(new Set(['ServiceName']));
        await engine.waitUntilSettled();
        expect(engine.buildSnapshot()).toMatchObject({
          loading: false,
          settled: true,
          errorCount: 0,
        });
        expect(await ownFilters(captured.api!)).toMatchObject([
          { label: 'ServiceName: web', tables: ['traces'] },
        ]);
      } finally {
        engine.dispose();
      }
    },
  );

  test('suspends an initial selection and cancels its lookup when the block is removed', async () => {
    const selected$ = new BehaviorSubject<string[]>(['api']);
    const runtime = disjointRuntime({ traces: ['ServiceName'] });
    const pending = Promise.withResolvers<ReadonlySet<string>>();
    const columns = vi
      .spyOn(runtime.engine.metadata(runtime.frame.view), 'columnNames')
      .mockImplementation(() => pending.promise);
    const engine = await createTestEngine(
      { '@block/selection': makeSelectionBlock('ServiceName', selected$) },
      undefined,
      undefined,
      runtime,
    );
    try {
      engine.render({ '@block/filter_context': { '@block/selection': {} } });
      await vi.waitFor(() => {
        expect(columns).toHaveBeenCalledOnce();
        expect(engine.buildSnapshot()).toMatchObject({
          loading: true,
          settled: false,
          errorCount: 0,
        });
      });
      await renderAndSettle(engine, { '@block/text': 'Removed' });
      expect(columns.mock.calls[0][1].signal.aborted).toBe(true);
      expect(engine.buildSnapshot()).toMatchObject({
        loading: false,
        settled: true,
        errorCount: 0,
      });
    } finally {
      engine.dispose();
      pending.resolve(new Set(['ServiceName']));
    }
  });

  test('contributes an IN predicate for the selection', async () => {
    const selected$ = new BehaviorSubject<string[]>(['api']);
    const { engine, api } = await harness('ServiceName', selected$);

    expect(await ownFilters(api)).toMatchObject([{ label: 'ServiceName: api' }]);
    engine.dispose();
  });

  test('a changed selection edits the entry in place, in one write', async () => {
    const selected$ = new BehaviorSubject<string[]>(['api']);
    const { engine, api } = await harness('ServiceName', selected$);
    api.add({ expression: { sql: 'other = 1', parameters: {} }, label: 'sibling' });

    const emissions: string[][] = [];
    const sub = api.allFilters$.subscribe((filters) =>
      emissions.push(filters.map((filter) => filter.label ?? '')),
    );
    selected$.next(['api', 'web']);
    sub.unsubscribe();

    // The replay, then one write — a remove/add pair would show an intermediate
    // list without the selection, and move it behind the sibling.
    expect(emissions).toEqual([
      ['ServiceName: api', 'sibling'],
      ['ServiceName: api, web', 'sibling'],
    ]);
    engine.dispose();
  });

  test('an empty selection retires the predicate, leaving siblings alone', async () => {
    const selected$ = new BehaviorSubject<string[]>(['api']);
    const { engine, api } = await harness('ServiceName', selected$);
    api.add({ expression: { sql: 'other = 1', parameters: {} }, label: 'sibling' });

    selected$.next([]);

    expect(await ownFilters(api)).toMatchObject([{ label: 'sibling' }]);
    engine.dispose();
  });

  test('re-selecting after an empty selection contributes again', async () => {
    const selected$ = new BehaviorSubject<string[]>(['api']);
    const { engine, api } = await harness('ServiceName', selected$);

    selected$.next([]);
    selected$.next(['web']);

    expect(await ownFilters(api)).toMatchObject([{ label: 'ServiceName: web' }]);
    engine.dispose();
  });

  test('a filter the reader removed is re-added rather than silently dropped', async () => {
    const selected$ = new BehaviorSubject<string[]>(['api']);
    const { engine, api } = await harness('ServiceName', selected$);

    // The filter bar can remove any pill, including this one.
    api.remove(currentOwnEntries(api)[0].handle);
    selected$.next(['web']);

    expect(await ownFilters(api)).toMatchObject([{ label: 'ServiceName: web' }]);
    engine.dispose();
  });
});

/**
 * A runtime whose tables expose different columns, as a combined view does —
 * `@opentelemetry/views/combined` contributes `otel_traces` (which has
 * `ServiceName`) alongside `views/storage`'s `system.parts` (which does not).
 */
function disjointRuntime(columnsByTable: Record<string, string[]>) {
  return createMockFrameRuntime({
    view: parameterizedViewOf(
      new Map(Object.keys(columnsByTable).map((table) => [table, { table, scalars: new Map() }])),
    ),
    metadata: { columnNames: async (table: string) => new Set(columnsByTable[table] ?? []) },
  });
}

describe('useFieldInFilter table scope', () => {
  async function scopedHarness(columnsByTable: Record<string, string[]>) {
    const selected$ = new BehaviorSubject<string[]>(['api']);
    const captured: { api?: FilterAPI } = {};
    const engine = await createTestEngine(
      {
        '@block/capture': makeCaptureBlock(captured),
        '@block/selection': makeSelectionBlock('ServiceName', selected$),
      },
      undefined,
      undefined,
      disjointRuntime(columnsByTable),
    );
    await renderAndSettle(engine, {
      '@block/filter_context': {
        '@block/column': { items: [{ '@block/selection': {} }, { '@block/capture': {} }] },
      },
    });
    return { engine, api: captured.api! };
  }

  // The `system.parts` case: an unscoped predicate would be folded into every
  // table's WHERE and throw `UNKNOWN_IDENTIFIER` on the one that lacks it.
  test('scopes the predicate to the tables that define the field', async () => {
    const { engine, api } = await scopedHarness({
      traces: ['ServiceName', 'Timestamp'],
      parts: ['table', 'bytes_on_disk'],
    });

    expect(await ownFilters(api)).toMatchObject([{ tables: ['traces'] }]);
    engine.dispose();
  });

  test('does not publish an unscoped predicate when no table has the field', async () => {
    const { engine, api } = await scopedHarness({ parts: ['name'] });
    expect(await ownFilters(api)).toEqual([]);
    engine.dispose();
  });

  test('keeps every table when they all define the field', async () => {
    const { engine, api } = await scopedHarness({
      traces: ['ServiceName'],
      logs: ['ServiceName'],
    });

    expect(await ownFilters(api)).toMatchObject([{ tables: ['traces', 'logs'] }]);
    engine.dispose();
  });
});

describe('buildFieldInFilter', () => {
  test('refuses an empty selection rather than rendering `IN ()`', () => {
    expect(() => buildFieldInFilter('ServiceName', [])).toThrow(/no values/);
  });

  // The filter bar renders a node-built predicate as a read-only pill — there
  // is no SQL text to fall back on, so the label carries the selection.
  test('labels the field with its selected values', () => {
    expect(buildFieldInFilter('ServiceName', ['api', 'web']).label).toBe('ServiceName: api, web');
  });
});
