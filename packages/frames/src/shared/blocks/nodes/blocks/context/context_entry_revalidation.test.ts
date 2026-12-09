import { describe, expect, test } from 'vitest';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { Table } from '@noemata/table/table.ts';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import type { AbstractElement } from '../../../runtime/node.ts';
import { elementResult } from '../../../runtime/reducer.ts';
import type { Snapshot } from '../../../runtime/snapshot.ts';
import { useContext, useOptionalContext } from '../../../runtime/hooks/use_context.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import type { ReadableContext } from '../../../runtime/context/readable_context.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { createTestEngine } from '../../testing/create_test_engine.ts';
import { findSnapshotNode } from '../../testing/find_snapshot_node.ts';

function state(snapshot: Snapshot, type: string): { suspended: boolean; value: unknown } {
  const node = findSnapshotNode(snapshot.root, type);
  if (!node) {
    throw new Error(`no ${type} node in the snapshot`);
  }
  return { suspended: node.suspended ?? false, value: node.props?.['value'] };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A runtime whose queries are held until the test releases them, keyed by
 * the alias each query selects.
 */
function heldRuntime() {
  const held = new Map<string, Array<(table: Table) => void>>();
  const runtime = createMockFrameRuntime({
    engine: {
      query: async (query) => {
        const sql = toFragmentObject(query).sql;
        const name = /AS (\w+)/.exec(sql)![1]!;
        return new Promise<Table>((resolve) => {
          const resolvers = held.get(name) ?? [];
          resolvers.push(resolve);
          held.set(name, resolvers);
        });
      },
    },
  });
  const release = (name: string, value: number): void => {
    const resolvers = held.get(name) ?? [];
    held.set(name, []);
    for (const resolve of resolvers) {
      resolve(Table.fromArrays({ [name]: [value] }));
    }
  };
  const pending = (name: string): number => held.get(name)?.length ?? 0;
  return { runtime, release, pending };
}

/** Reads one `extend` entry and renders its first cell. */
function probe(key: string, onContext?: (context: ReadableContext) => void) {
  return {
    reduce: () => {
      onContext?.(useReadableContext());
      const table = useAsyncValue(useContext<Table>(key));
      const value = table.toRecords()[0]![key];
      return elementResult({ [`@element/${key}`]: { value } } as AbstractElement);
    },
  };
}

describe('a context with a fast and a slow extend query', () => {
  test('readers render independently and only suspend when their entry re-executes', async () => {
    const { runtime, release, pending } = heldRuntime();
    let context: ReadableContext | undefined;
    const engine = await createTestEngine(
      {
        '@block/pair': {
          reduce: () =>
            elementResult({
              '@element/pair': {
                children: [{ '@block/fast': {} }, { '@block/slow': {} }] as AbstractBlock[],
              },
            } as AbstractElement),
        },
        '@block/fast': probe('fast', (ctx) => {
          context = ctx;
        }),
        '@block/slow': probe('slow'),
      },
      undefined,
      undefined,
      runtime,
    );

    engine.render({
      '@block/context': {
        extend: {
          x: 1,
          fast: { '@expr/unbound_query': { sql: 'SELECT {x:Int32} AS fast' } },
          slow: { '@expr/unbound_query': { sql: 'SELECT 2 AS slow' } },
        },
        block: { '@block/pair': {} },
      },
    });
    await tick();
    expect(pending('fast')).toBe(1);
    expect(pending('slow')).toBe(1);

    // The fast reader renders while the slow query is still running: the
    // context block does not suspend for its entries.
    release('fast', 1);
    await tick();
    let snapshot = engine.buildSnapshot();
    expect(state(snapshot, '@element/fast')).toEqual({ suspended: false, value: 1 });
    expect(findSnapshotNode(snapshot.root, '@element/slow')).toBeUndefined();
    expect(snapshot.settled).toBe(false);

    release('slow', 2);
    await engine.waitUntilSettled();
    snapshot = engine.buildSnapshot();
    expect(state(snapshot, '@element/slow')).toEqual({ suspended: false, value: 2 });

    // Changing `x` re-executes `fast` only. Its reader suspends over its stale
    // output; the slow reader and the context block render on.
    const owner = context!.resolveOwner('x')!;
    owner.setBindingValue('x', 5);
    await tick();
    expect(pending('fast')).toBe(1);
    expect(pending('slow')).toBe(0);
    snapshot = engine.buildSnapshot();
    expect(state(snapshot, '@element/fast')).toEqual({ suspended: true, value: 1 });
    expect(state(snapshot, '@element/slow')).toEqual({ suspended: false, value: 2 });
    expect(snapshot.root!.suspended).toBeUndefined();
    expect(snapshot.settled).toBe(false);

    release('fast', 5);
    await engine.waitUntilSettled();
    snapshot = engine.buildSnapshot();
    expect(state(snapshot, '@element/fast')).toEqual({ suspended: false, value: 5 });
    expect(state(snapshot, '@element/slow')).toEqual({ suspended: false, value: 2 });
    engine.dispose();
  });

  test('a reader of an entry derived from a query suspends while the query re-executes', async () => {
    const { runtime, release } = heldRuntime();
    let context: ReadableContext | undefined;
    const engine = await createTestEngine(
      {
        '@block/fast': probe('fast', (ctx) => {
          context = ctx;
        }),
      },
      undefined,
      undefined,
      runtime,
    );

    engine.render({
      '@block/context': {
        extend: {
          x: 1,
          rows: { '@expr/unbound_query': { sql: 'SELECT {x:Int32} AS fast' } },
          // Derived from the query result without executing anything itself.
          fast: { '@expr/get_context': 'rows' },
        },
        block: { '@block/fast': {} },
      },
    });
    await tick();
    release('fast', 1);
    await engine.waitUntilSettled();
    expect(state(engine.buildSnapshot(), '@element/fast')).toEqual({
      suspended: false,
      value: 1,
    });

    context!.resolveOwner('x')!.setBindingValue('x', 7);
    await tick();
    expect(state(engine.buildSnapshot(), '@element/fast')).toEqual({
      suspended: true,
      value: 1,
    });

    release('fast', 7);
    await engine.waitUntilSettled();
    expect(state(engine.buildSnapshot(), '@element/fast')).toEqual({
      suspended: false,
      value: 7,
    });
    engine.dispose();
  });

  test('a derived entry declared before the query it reads still suspends its reader', async () => {
    const { runtime, release } = heldRuntime();
    let context: ReadableContext | undefined;
    const engine = await createTestEngine(
      {
        '@block/fast': probe('fast', (ctx) => {
          context = ctx;
        }),
      },
      undefined,
      undefined,
      runtime,
    );

    engine.render({
      '@block/context': {
        extend: {
          x: 1,
          fast: { '@expr/get_context': 'rows' },
          rows: { '@expr/unbound_query': { sql: 'SELECT {x:Int32} AS fast' } },
        },
        block: { '@block/fast': {} },
      },
    });
    await tick();
    release('fast', 1);
    await engine.waitUntilSettled();

    context!.resolveOwner('x')!.setBindingValue('x', 7);
    await tick();
    expect(state(engine.buildSnapshot(), '@element/fast')).toEqual({
      suspended: true,
      value: 1,
    });

    release('fast', 7);
    await engine.waitUntilSettled();
    expect(state(engine.buildSnapshot(), '@element/fast')).toEqual({
      suspended: false,
      value: 7,
    });
    engine.dispose();
  });

  test('a replacement query under the same key revalidates the result its readers hold', async () => {
    const { runtime, release, pending } = heldRuntime();
    const engine = await createTestEngine(
      { '@block/fast': probe('fast') },
      undefined,
      undefined,
      runtime,
    );
    const page = (sql: string): AbstractBlock => ({
      '@block/context': {
        extend: { fast: { '@expr/unbound_query': { sql } } },
        block: { '@block/fast': {} },
      },
    });

    engine.render(page('SELECT 1 AS fast'));
    await tick();
    release('fast', 1);
    await engine.waitUntilSettled();

    // The edited query executes while the reader still shows the old result.
    engine.render(page('SELECT 2 AS fast'));
    await tick();
    expect(pending('fast')).toBe(1);
    expect(state(engine.buildSnapshot(), '@element/fast')).toEqual({
      suspended: true,
      value: 1,
    });

    release('fast', 2);
    await engine.waitUntilSettled();
    expect(state(engine.buildSnapshot(), '@element/fast')).toEqual({
      suspended: false,
      value: 2,
    });
    engine.dispose();
  });

  test('an alias removed and declared again forwards re-executions to its readers', async () => {
    const { runtime, release } = heldRuntime();
    let context: ReadableContext | undefined;
    const engine = await createTestEngine(
      {
        '@block/alias': {
          reduce: () => {
            context = useReadableContext();
            const table = useAsyncValue(useOptionalContext<Table>('alias'));
            const value = table === undefined ? null : table.toRecords()[0]!['fast'];
            return elementResult({ '@element/alias': { value } } as AbstractElement);
          },
        },
      },
      undefined,
      undefined,
      runtime,
    );
    // One input object per entry, as an unchanged page keeps, so only the
    // alias entry compiles again.
    const rows = { '@expr/unbound_query': { sql: 'SELECT {x:Int32} AS fast' } };
    const alias = { '@expr/get_context': 'rows' };
    // `stage` changes the reader's props, so it renders again at each stage
    // and reads the alias key as it is then.
    const page = (stage: number, withAlias: boolean): AbstractBlock => ({
      '@block/context': {
        extend: { x: 1, rows, ...(withAlias && { alias }) },
        block: { '@block/alias': { stage } },
      },
    });

    engine.render(page(1, true));
    await tick();
    release('fast', 1);
    await engine.waitUntilSettled();
    expect(state(engine.buildSnapshot(), '@element/alias')).toEqual({
      suspended: false,
      value: 1,
    });

    engine.render(page(2, false));
    await engine.waitUntilSettled();
    expect(state(engine.buildSnapshot(), '@element/alias')).toEqual({
      suspended: false,
      value: null,
    });

    // The alias was the query's only subscriber, so restoring it subscribes
    // the query again and the query executes again.
    engine.render(page(3, true));
    await tick();
    release('fast', 1);
    await engine.waitUntilSettled();
    expect(state(engine.buildSnapshot(), '@element/alias')).toEqual({
      suspended: false,
      value: 1,
    });

    context!.resolveOwner('x')!.setBindingValue('x', 3);
    await tick();
    expect(state(engine.buildSnapshot(), '@element/alias')).toEqual({
      suspended: true,
      value: 1,
    });

    release('fast', 3);
    await engine.waitUntilSettled();
    expect(state(engine.buildSnapshot(), '@element/alias')).toEqual({
      suspended: false,
      value: 3,
    });
    engine.dispose();
  });
});
