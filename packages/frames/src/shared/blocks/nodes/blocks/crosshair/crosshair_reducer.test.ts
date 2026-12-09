import { describe, expect, test } from 'vitest';
import { BehaviorSubject } from 'rxjs';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';
import type { ValueRange } from '../../../runtime/range_filter.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

describe('@block/crosshair', () => {
  test('applies default settings and renders its child', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/crosshair': { '@block/text': 'inner' },
    });

    expect(snapshot.root!.type).toBe('@element/crosshair');
    expect(snapshot.root!.props).toMatchObject({
      settings: { enabled: true, topN: 8, brush: true },
    });

    const child = snapshot.root!.props!.children as SnapshotNode;
    expect(child.type).toBe('@element/text');
    expect(child.props).toMatchObject({ text: 'inner' });

    // No timerange binding in scope → no commitBrush, so brushing is disabled.
    expect(snapshot.root!.props!.commitBrush).toBeUndefined();
    engine.dispose();
  });

  test('honours explicit settings', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/crosshair': { enabled: false, top_n: 3, brush: false, '@block/text': 'x' },
    });

    expect(snapshot.root!.props).toMatchObject({
      settings: { enabled: false, topN: 3, brush: false },
    });
    engine.dispose();
  });

  test('exposes commitBrush when a writable timerange binding is in scope, dispatching timerange', async () => {
    const engine = await createTestEngine();
    const timerange$ = new BehaviorSubject<{ start: number; end: number }>({ start: 0, end: 1000 });
    engine.getRootContext().set('_timerange', timerange$);

    const snapshot = await renderAndSettle(engine, {
      '@block/crosshair': { '@block/text': 'x' },
    });

    const commitBrush = snapshot.root!.props!.commitBrush as
      ((options: { timerange: object }, range: ValueRange) => void) | undefined;
    expect(typeof commitBrush).toBe('function');

    // A `timerange` brush writes the binding.
    commitBrush!({ timerange: {} }, { start: 100, end: 200, endInclusive: true });
    expect(timerange$.value).toEqual({ start: 100, end: 200 });

    // A band axis can hand over a range no window can express — an open top, or
    // a single value. Neither overwrites the window.
    commitBrush!({ timerange: {} }, { start: 300, end: null, endInclusive: false });
    commitBrush!({ timerange: {} }, { start: 400, end: 400, endInclusive: true });
    expect(timerange$.value).toEqual({ start: 100, end: 200 });
    engine.dispose();
  });

  test('a brushed window keeps the comparison, matched to its width', async () => {
    const HOUR = 3_600_000;
    const engine = await createTestEngine();
    const timerange$ = new BehaviorSubject<Timerange>({
      start: 0,
      end: HOUR,
      comparison: { value: -1, unit: 'hours' },
    });
    engine.getRootContext().set('_timerange', timerange$);

    const snapshot = await renderAndSettle(engine, {
      '@block/crosshair': { '@block/text': 'x' },
    });
    const commitBrush = snapshot.root!.props!.commitBrush as (
      options: { timerange: object },
      range: ValueRange,
    ) => void;

    commitBrush({ timerange: {} }, { start: 0, end: HOUR / 2, endInclusive: true });
    expect(timerange$.value).toEqual({
      start: 0,
      end: HOUR / 2,
      comparison: { value: -1, unit: 'hours' },
    });

    // A window longer than an hour moves the comparison to the shortest offset
    // that doesn't overlap it.
    commitBrush({ timerange: {} }, { start: 0, end: 2 * HOUR, endInclusive: true });
    expect(timerange$.value).toEqual({
      start: 0,
      end: 2 * HOUR,
      comparison: { value: -1, unit: 'days' },
    });
    engine.dispose();
  });
});
