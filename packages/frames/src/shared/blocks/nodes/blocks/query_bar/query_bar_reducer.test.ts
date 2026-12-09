import { BehaviorSubject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import type { FilterEntry } from '../../../runtime/filter_context.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

interface SnapshotNode {
  type: string;
  props?: Record<string, unknown>;
}

/** The first descendant of `type`, searched depth-first through `props.children`. */
function findElement(node: unknown, type: string): SnapshotNode | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, type);
      if (found) {
        return found;
      }
    }
    return undefined;
  }
  if (!node || typeof node !== 'object') {
    return undefined;
  }
  const candidate = node as SnapshotNode;
  if (candidate.type === type) {
    return candidate;
  }
  return findElement(candidate.props?.children, type);
}

describe('@block/query_bar', () => {
  test('renders row with filter bar and timerange children', async () => {
    const now = Date.now();
    const timerange: Timerange = { start: now - 900_000, end: now, label: 'Last 15 minutes' };
    const engine = await createTestEngine();
    engine.getRootContext().set('_timerange', new BehaviorSubject(timerange));
    const snapshot = await renderAndSettle(engine, {
      '@block/query_bar': { timerange: { '@expr/context_state': '_timerange' } },
    });

    expect(snapshot.root!.type).toBe('@element/stack');
    const children = snapshot.root!.props!.children as unknown[];
    expect(children).toHaveLength(2);
    engine.dispose();
  });

  test('fills its host row so the timerange lands on the trailing edge', async () => {
    const now = Date.now();
    const timerange: Timerange = { start: now - 900_000, end: now, label: 'Last 15 minutes' };
    const engine = await createTestEngine();
    engine.getRootContext().set('_timerange', new BehaviorSubject(timerange));
    const snapshot = await renderAndSettle(engine, {
      '@block/query_bar': { timerange: { '@expr/context_state': '_timerange' } },
    });

    // The bar claims the row's full width, and the filter side absorbs the
    // slack — otherwise both children hug the leading edge.
    expect(snapshot.root!.props).toMatchObject({ width: 'fill' });
    const children = snapshot.root!.props!.children as SnapshotNode[];
    expect(children[0]).toMatchObject({ type: '@element/box', props: { width: 'fill' } });
    expect(findElement(children[0], '@element/filter_bar')).toBeDefined();
    expect(children[1]!.type).toBe('@element/inspectable');
    expect(findElement(children[1], '@element/timerange')).toBeDefined();
    engine.dispose();
  });

  test('passes binding keys to children', async () => {
    const now = Date.now();
    const timerange: Timerange = { start: now - 900_000, end: now, label: 'Last 15 minutes' };
    const engine = await createTestEngine();
    engine.getRootContext().set('tr', new BehaviorSubject(timerange));
    const snapshot = await renderAndSettle(engine, {
      '@block/query_bar': { timerange: { '@expr/context_state': 'tr' } },
    });

    expect(snapshot.root!.type).toBe('@element/stack');

    expect(findElement(snapshot.root, '@element/filter_bar')).toBeDefined();
    expect(findElement(snapshot.root, '@element/timerange')).toBeDefined();
    engine.dispose();
  });

  test('forwards placeholder and predefined filters to the filter bar', async () => {
    const now = Date.now();
    const timerange: Timerange = { start: now - 900_000, end: now, label: 'Last 15 minutes' };
    const engine = await createTestEngine();
    engine.getRootContext().set('_timerange', new BehaviorSubject(timerange));
    const snapshot = await renderAndSettle(engine, {
      '@block/filter_context': {
        '@block/query_bar': {
          timerange: { '@expr/context_state': '_timerange' },
          placeholder: 'Filter spans…',
          filters: [{ expression: "ServiceName = 'web'", label: 'web' }],
        },
      },
    });

    const filterBarElement = findElement(snapshot.root, '@element/filter_bar');
    expect(filterBarElement!.props).toMatchObject({ placeholder: 'Filter spans…' });
    const entries = filterBarElement!.props!.entries as FilterEntry[];
    expect(entries.map((entry) => entry.filter)).toMatchObject([
      { expression: { sql: "ServiceName = 'web'", parameters: {} }, label: 'web' },
    ]);
    engine.dispose();
  });
});
