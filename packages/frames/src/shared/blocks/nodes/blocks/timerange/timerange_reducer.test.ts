import { BehaviorSubject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import {
  buildUnwrappedSnapshot,
  createTestEngine,
  renderUnwrappedAndSettle,
} from '../../testing/create_test_engine.ts';
import type { ElementTimerangeComparison } from './timerange_element.ts';

const RANGE: Timerange = { start: 1000, end: 2000, label: 'initial' };
const OTHER: Timerange = { start: 3000, end: 4000, label: 'other' };

describe('@block/timerange', () => {
  test('defaults to the shared _timerange binding and writes back', async () => {
    const timerange$ = new BehaviorSubject<Timerange>(RANGE);
    const engine = await createTestEngine();
    engine.getRootContext().set('_timerange', timerange$);

    const snapshot = await renderUnwrappedAndSettle(engine, { '@block/timerange': {} });

    expect(snapshot.root!.type).toBe('@element/timerange');
    expect(snapshot.root!.props!.timerange).toEqual(RANGE);
    expect(typeof snapshot.root!.props!.setTimerange).toBe('function');

    (snapshot.root!.props!.setTimerange as (t: Timerange) => void)(OTHER);
    expect(timerange$.getValue()).toEqual(OTHER);

    engine.dispose();
  });

  test('binds to an explicit context_state slot and reacts to updates', async () => {
    const timerange$ = new BehaviorSubject<Timerange>(RANGE);
    const engine = await createTestEngine();
    engine.getRootContext().set('custom', timerange$);

    let snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/timerange': { timerange: { '@expr/context_state': 'custom' } },
    });
    expect(snapshot.root!.props!.timerange).toEqual(RANGE);

    timerange$.next(OTHER);
    await engine.waitUntilSettled();
    snapshot = buildUnwrappedSnapshot(engine);
    expect(snapshot.root!.props!.timerange).toEqual(OTHER);

    engine.dispose();
  });

  test('a literal timerange is read-only (no setter)', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/timerange': { timerange: RANGE },
    });

    expect(snapshot.root!.props!.timerange).toEqual(RANGE);
    expect(snapshot.root!.props!.setTimerange).toBeUndefined();

    engine.dispose();
  });

  test('forwards box-style props (width/height/padding) to the element', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/timerange': { timerange: RANGE, width: 'fill', height: '24r', padding: 'sm' },
    });

    expect(snapshot.root!.props).toMatchObject({ width: 'fill', height: '24r', padding: 'sm' });

    engine.dispose();
  });

  test('a new window keeps the comparison when it is still available', async () => {
    const week = { value: -1, unit: 'weeks' } as const;
    const timerange$ = new BehaviorSubject<Timerange>({ ...RANGE, comparison: week });
    const engine = await createTestEngine();
    engine.getRootContext().set('_timerange', timerange$);

    const snapshot = await renderUnwrappedAndSettle(engine, { '@block/timerange': {} });
    (snapshot.root!.props!.setTimerange as (t: Timerange) => void)(OTHER);
    expect(timerange$.getValue()).toEqual({ ...OTHER, comparison: week });

    engine.dispose();
  });

  test('with `comparison`, offers the available offsets and sets the selected one', async () => {
    const timerange$ = new BehaviorSubject<Timerange>({ start: 0, end: 4 * 3_600_000 });
    const engine = await createTestEngine();
    engine.getRootContext().set('_timerange', timerange$);

    let snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/timerange': { comparison: true },
    });
    const comparison = snapshot.root!.props!.comparison as ElementTimerangeComparison;
    expect(comparison.options).toEqual([
      { value: -1, unit: 'days' },
      { value: -1, unit: 'weeks' },
      { value: -1, unit: 'months' },
    ]);

    comparison.setComparison({ value: -1, unit: 'days' });
    expect(timerange$.getValue()).toEqual({
      start: 0,
      end: 4 * 3_600_000,
      comparison: { value: -1, unit: 'days' },
    });

    comparison.setComparison(undefined);
    await engine.waitUntilSettled();
    snapshot = buildUnwrappedSnapshot(engine);
    expect(snapshot.root!.props!.timerange).toEqual({ start: 0, end: 4 * 3_600_000 });

    engine.dispose();
  });

  test('without `comparison`, the element has no comparison dropdown', async () => {
    const timerange$ = new BehaviorSubject<Timerange>(RANGE);
    const engine = await createTestEngine();
    engine.getRootContext().set('_timerange', timerange$);

    const snapshot = await renderUnwrappedAndSettle(engine, { '@block/timerange': {} });
    expect(snapshot.root!.props!.comparison).toBeUndefined();

    engine.dispose();
  });
});
