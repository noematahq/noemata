import { describe, expect, test } from 'vitest';
import { elementResult } from '../../../runtime/reducer.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';

describe('@block/row', () => {
  test('delegates to @block/stack with direction: row', async () => {
    const engine = await createTestEngine({
      '@block/leaf': {
        reduce: () => elementResult({ '@element/leaf': {} }),
      },
    });

    const snapshot = await renderAndSettle(engine, {
      '@block/row': { items: [{ '@block/leaf': {} }] },
    });

    expect(snapshot.root!.type).toBe('@element/stack');
    expect(snapshot.root!.props!['direction']).toBe('row');
    const children = snapshot.root!.props!['children'] as SnapshotNode[];
    expect(children[0].type).toBe('@element/leaf');
    engine.dispose();
  });

  test('forwards gap property to @block/stack', async () => {
    const engine = await createTestEngine({
      '@block/leaf': {
        reduce: () => elementResult({ '@element/leaf': {} }),
      },
    });

    const snapshot = await renderAndSettle(engine, {
      '@block/row': { gap: 'lg', items: [{ '@block/leaf': {} }] },
    });

    expect(snapshot.root!.type).toBe('@element/stack');
    expect(snapshot.root!.props!['gap']).toBe('lg');
    const children = snapshot.root!.props!['children'] as SnapshotNode[];
    expect(children[0].type).toBe('@element/leaf');
    engine.dispose();
  });

  test('forwards color and background_color to @block/stack', async () => {
    const engine = await createTestEngine({
      '@block/leaf': {
        reduce: () => elementResult({ '@element/leaf': {} }),
      },
    });

    const snapshot = await renderAndSettle(engine, {
      '@block/row': { color: 'muted', background_color: 'warning', items: [{ '@block/leaf': {} }] },
    });

    expect(snapshot.root!.props).toMatchObject({ color: 'muted', backgroundColor: 'warning' });
    engine.dispose();
  });

  test('forwards justify_content to @block/stack', async () => {
    const engine = await createTestEngine({
      '@block/leaf': {
        reduce: () => elementResult({ '@element/leaf': {} }),
      },
    });

    const snapshot = await renderAndSettle(engine, {
      '@block/row': { justify_content: 'end', items: [{ '@block/leaf': {} }] },
    });

    expect(snapshot.root!.props!['justifyContent']).toBe('end');
    engine.dispose();
  });
});
