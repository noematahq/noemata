import { BehaviorSubject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import type { AbstractElement } from '@noemata/frames/shared/blocks/runtime/node.ts';
import { createTestEngine, renderAndSettle } from '../testing/create_test_engine.ts';
import type { Reducer } from '../../runtime/reducer.ts';
import { elementResult } from '../../runtime/reducer.ts';
import { useObservable } from '../../runtime/hooks/use_observable.ts';
import { useTimerange$ } from './use_timerange.ts';

function timerangeProbeReducer(): Reducer {
  return {
    reduce(): ReturnType<Reducer['reduce']> {
      // Subscribed, not unwrapped: `useTimerange$` is a stream, and an absent
      // binding emits `undefined` rather than never emitting.
      const timerange = useObservable(useTimerange$());
      return elementResult({
        '@element/test': { timerange: timerange.state === 'resolved' ? timerange.value : null },
      } as unknown as AbstractElement);
    },
  };
}

describe('useTimerange$', () => {
  test('emits undefined when no timerange binding is in scope', async () => {
    const engine = await createTestEngine({ '@block/test': timerangeProbeReducer() });
    const snapshot = await renderAndSettle(engine, { '@block/test': {} });

    expect(snapshot.root!.props!.timerange).toBeUndefined();
    engine.dispose();
  });

  test('reads the current value and updates when the binding changes', async () => {
    const engine = await createTestEngine({ '@block/test': timerangeProbeReducer() });
    const timerange$ = new BehaviorSubject<Timerange>({ start: 0, end: 1000 });
    engine.getRootContext().set('_timerange', timerange$);

    let snapshot = await renderAndSettle(engine, { '@block/test': {} });
    expect(snapshot.root!.props!.timerange).toEqual({ start: 0, end: 1000 });

    timerange$.next({ start: 100, end: 200 });
    await engine.waitUntilSettled();
    snapshot = engine.buildSnapshot();
    expect(snapshot.root!.props!.timerange).toEqual({ start: 100, end: 200 });
    engine.dispose();
  });
});
