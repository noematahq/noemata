import { describe, expect, test } from 'vitest';
import type { Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type {
  Filter,
  FilterAPI,
  FilterEntry,
  FilterHandle,
} from '../../../runtime/filter_context.ts';
import { createFilterAPI, useFilterContext } from '../../../runtime/filter_context.ts';
import { ownFilters } from '../../../runtime/filter_test_helpers.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useEffect } from '../../../runtime/hooks/use_effect.ts';
import { elementResult } from '../../../runtime/reducer.ts';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';
import {
  buildUnwrappedSnapshot,
  createTestEngine,
  renderUnwrappedAndSettle,
} from '../../testing/create_test_engine.ts';

/** Depth-first search for the first snapshot node of `type`. */
function findByType(node: unknown, type: string): SnapshotNode | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findByType(child, type);
      if (found) {
        return found;
      }
    }
    return undefined;
  }
  if (node && typeof node === 'object') {
    const candidate = node as SnapshotNode;
    if (candidate.type === type) {
      return candidate;
    }
    for (const value of Object.values(node)) {
      const found = findByType(value, type);
      if (found) {
        return found;
      }
    }
  }
  return undefined;
}

/**
 * Capture-block helper: snapshots the active FilterAPI into the test
 * scope so we can assert on what `@block/filter_bar` writes when
 * wrapped in `@block/filter_context`.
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

describe('@block/filter_bar', () => {
  test('renders the element with an empty filter snapshot and the callback set', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, { '@block/filter_bar': {} });

    expect(snapshot.root!.type).toBe('@element/filter_bar');
    expect(snapshot.root!.props!.entries).toEqual([]);
    expect(typeof snapshot.root!.props!.onFilterAdd).toBe('function');
    expect(typeof snapshot.root!.props!.onFilterUpdate).toBe('function');
    expect(typeof snapshot.root!.props!.onFilterRemove).toBe('function');
    expect(typeof snapshot.root!.props!.getSuggestions).toBe('function');
    expect(typeof snapshot.root!.props!.validate).toBe('function');
    engine.dispose();
  });

  test('forwards placeholder', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/filter_bar': { placeholder: 'Add filter…' },
    });

    expect(snapshot.root!.props).toMatchObject({ placeholder: 'Add filter…' });
    engine.dispose();
  });

  test('forwards size verbatim (the component narrows to its tiers)', async () => {
    const engine = await createTestEngine();
    const render = (size?: Size) =>
      renderUnwrappedAndSettle(engine, { '@block/filter_bar': size ? { size } : {} });

    expect((await render('xs')).root!.props).toMatchObject({ size: 'xs' });
    expect((await render('2xl')).root!.props).toMatchObject({ size: '2xl' });
    // Omitted → the element applies its own default; the prop stays unset.
    expect((await render()).root!.props).not.toHaveProperty('size');
    engine.dispose();
  });

  test('without a surrounding FilterContext, every edit silently no-ops', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, { '@block/filter_bar': {} });

    const props = snapshot.root!.props!;
    const onFilterAdd = props.onFilterAdd as (filter: Filter) => void;
    const onFilterUpdate = props.onFilterUpdate as (handle: FilterHandle, filter: Filter) => void;
    const onFilterRemove = props.onFilterRemove as (handle: FilterHandle) => void;

    const filter: Filter = { expression: { sql: 'status = 200', parameters: {} } };
    // No context means no entries to address, so mint a well-formed handle
    // from a throwaway API — the callbacks dead-end regardless of whether it
    // names a live row.
    const handle = createFilterAPI({}).add(filter);
    expect(() => onFilterAdd(filter)).not.toThrow();
    expect(() => onFilterUpdate(handle, filter)).not.toThrow();
    expect(() => onFilterRemove(handle)).not.toThrow();
    engine.dispose();
  });

  test('seeds predefined filters into the surrounding context and displays them', async () => {
    const captured: { api?: FilterAPI } = {};
    const engine = await createTestEngine({ '@block/capture': makeCaptureBlock(captured) });

    // Bar + capture mounted side by side in ONE scope, so the capture sees
    // the same FilterAPI the bar seeds and the bar node stays in the tree
    // for post-settle snapshot assertions.
    await renderUnwrappedAndSettle(engine, {
      '@block/filter_context': {
        '@block/row': [
          {
            '@block/filter_bar': {
              filters: [
                { expression: "ServiceName = 'web'", label: 'web only' },
                { expression: 'StatusCode = 500', disabled: true },
              ],
            },
          },
          { '@block/capture': {} },
        ],
      },
    });
    await engine.waitUntilSettled();

    const bar = findByType(buildUnwrappedSnapshot(engine).root, '@element/filter_bar');
    const entries = bar!.props!.entries as FilterEntry[];
    expect(entries.map((entry) => entry.filter)).toEqual([
      {
        expression: { sql: "ServiceName = 'web'", parameters: {} },
        label: 'web only',
      },
      {
        expression: { sql: 'StatusCode = 500', parameters: {} },
        label: 'StatusCode = 500',
        disabled: true,
      },
    ]);

    expect(captured.api).toBeDefined();
    const owned = await ownFilters(captured.api!);
    expect(owned).toMatchObject([
      { expression: { sql: "ServiceName = 'web'" }, label: 'web only' },
      { expression: { sql: 'StatusCode = 500' }, disabled: true },
    ]);
    engine.dispose();
  });

  test('onFilterAdd writes through the surrounding API and the snapshot follows', async () => {
    const captured: { api?: FilterAPI } = {};
    const engine = await createTestEngine({ '@block/capture': makeCaptureBlock(captured) });

    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/filter_context': {
        '@block/row': [{ '@block/filter_bar': {} }, { '@block/capture': {} }],
      },
    });

    const bar = findByType(snapshot.root, '@element/filter_bar');
    const onFilterAdd = bar!.props!.onFilterAdd as (filter: Filter) => void;
    onFilterAdd({ expression: { sql: 'status = 500', parameters: {} }, label: 'status = 500' });
    await engine.waitUntilSettled();

    const rerendered = findByType(buildUnwrappedSnapshot(engine).root, '@element/filter_bar');
    const rerenderedEntries = rerendered!.props!.entries as FilterEntry[];
    expect(rerenderedEntries.map((entry) => entry.filter)).toMatchObject([
      { expression: { sql: 'status = 500' }, label: 'status = 500' },
    ]);

    expect(await ownFilters(captured.api!)).toMatchObject([
      { expression: { sql: 'status = 500' } },
    ]);
    engine.dispose();
  });

  test('onFilterUpdate rewrites one row in place, keeping the rest', async () => {
    const engine = await createTestEngine({});

    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/filter_context': {
        '@block/filter_bar': {
          filters: [{ expression: 'a = 1' }, { expression: 'b = 2' }],
        },
      },
    });

    const entries = snapshot.root!.props!.entries as FilterEntry[];
    const onFilterUpdate = snapshot.root!.props!.onFilterUpdate as (
      handle: FilterHandle,
      filter: Filter,
    ) => void;
    onFilterUpdate(entries[0].handle, {
      expression: { sql: 'a = 9', parameters: {} },
      label: 'a = 9',
    });
    await engine.waitUntilSettled();

    const updated = buildUnwrappedSnapshot(engine).root!.props!.entries as FilterEntry[];
    expect(updated.map((entry) => entry.filter)).toMatchObject([
      { expression: { sql: 'a = 9' }, label: 'a = 9' },
      { expression: { sql: 'b = 2' } },
    ]);
    engine.dispose();
  });

  test('onFilterRemove drops one row, keeping the rest', async () => {
    const engine = await createTestEngine({});

    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/filter_context': {
        '@block/filter_bar': {
          filters: [{ expression: 'a = 1' }, { expression: 'b = 2' }],
        },
      },
    });

    const entries = snapshot.root!.props!.entries as FilterEntry[];
    const onFilterRemove = snapshot.root!.props!.onFilterRemove as (handle: FilterHandle) => void;
    onFilterRemove(entries[0].handle);
    await engine.waitUntilSettled();

    const remaining = buildUnwrappedSnapshot(engine).root!.props!.entries as FilterEntry[];
    expect(remaining.map((entry) => entry.filter)).toMatchObject([
      { expression: { sql: 'b = 2' } },
    ]);
    engine.dispose();
  });

  /**
   * The bar is the reader's direct-manipulation surface over the whole
   * context, so it edits filters other blocks registered too. Doing so must
   * not re-mint the entry underneath its contributor: the handle
   * `@block/field_filter` holds has to survive a pill toggle, or its teardown
   * silently no-ops and its next registration accumulates a duplicate.
   */
  test('a bar edit leaves the registering block’s handle able to retire its filter', async () => {
    const captured: { api?: FilterAPI } = {};
    const engine = await createTestEngine({ '@block/capture': makeCaptureBlock(captured) });

    await renderUnwrappedAndSettle(engine, {
      '@block/filter_context': {
        table: 'spans',
        '@block/row': [{ '@block/filter_bar': {} }, { '@block/capture': {} }],
      },
    });

    const handle = captured.api!.add({
      expression: { sql: 'registered = 1', parameters: {} },
      label: 'registered',
    });
    await engine.waitUntilSettled();

    // Read the bar from a fresh snapshot: the registered filter landed after
    // the initial render, so its entry only shows up post-settle.
    const bar = findByType(buildUnwrappedSnapshot(engine).root, '@element/filter_bar');
    const entries = bar!.props!.entries as FilterEntry[];
    const registered = entries.find((entry) => entry.filter.label === 'registered');
    expect(registered).toBeDefined();
    const onFilterUpdate = bar!.props!.onFilterUpdate as (
      handle: FilterHandle,
      filter: Filter,
    ) => void;
    // The bar edits by the handle it is displaying; that handle must be the
    // one the registering block still holds, so its later removal lands.
    onFilterUpdate(registered!.handle, {
      expression: { sql: 'registered = 1', parameters: {} },
      label: 'registered',
      disabled: true,
    });
    await engine.waitUntilSettled();

    expect(await ownFilters(captured.api!)).toMatchObject([{ disabled: true }]);

    captured.api!.remove(handle);

    expect(await ownFilters(captured.api!)).toEqual([]);
    engine.dispose();
  });

  test('does not re-seed over an already-populated context on remount', async () => {
    const captured: { api?: FilterAPI } = {};
    const engine = await createTestEngine({ '@block/capture': makeCaptureBlock(captured) });

    await renderUnwrappedAndSettle(engine, {
      '@block/filter_context': { '@block/capture': {} },
    });
    expect(captured.api).toBeDefined();
    captured.api!.add({ expression: { sql: 'kept = 1', parameters: {} }, label: 'kept' });

    // A bar mounting against a context that already carries filters must
    // keep them — the reader's edits win over the authored seed list.
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/filter_context': {
        '@block/filter_bar': { filters: [{ expression: 'seeded = 1' }] },
      },
    });

    const entries = snapshot.root!.props!.entries as FilterEntry[];
    expect(entries.map((entry) => entry.filter)).toMatchObject([
      { expression: { sql: 'kept = 1' }, label: 'kept' },
    ]);
    engine.dispose();
  });

  test('scopes seeded and committed filters to the authored `table`', async () => {
    const captured: { api?: FilterAPI } = {};
    const engine = await createTestEngine({ '@block/capture': makeCaptureBlock(captured) });

    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/filter_context': {
        '@block/row': [
          {
            '@block/filter_bar': {
              table: 'otel_logs',
              filters: [{ expression: "ServiceName = 'web'", label: 'web only' }],
            },
          },
          { '@block/capture': {} },
        ],
      },
    });
    await engine.waitUntilSettled();

    const bar = findByType(snapshot.root, '@element/filter_bar');
    const onFilterAdd = bar!.props!.onFilterAdd as (filter: Filter) => void;
    onFilterAdd({ expression: { sql: 'SeverityRank > 3', parameters: {} }, label: 'warn+' });

    // The seeded predefined filter and the committed one both carry the bar's
    // authored table scope.
    const owned = await ownFilters(captured.api!);
    expect(owned).toMatchObject([
      { expression: { sql: "ServiceName = 'web'" }, tables: ['otel_logs'] },
      { expression: { sql: 'SeverityRank > 3' }, tables: ['otel_logs'] },
    ]);
    engine.dispose();
  });
});
