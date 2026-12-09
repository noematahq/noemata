import { describe, expect, test } from 'vitest';
import { BehaviorSubject, Observable, Subject, defer, of, throwError } from 'rxjs';
import type { AbstractElement } from '@noemata/frames/shared/blocks/runtime/node.ts';
import { BlockSuspendSignal } from '../engine_errors.ts';
import { elementResult } from '../reducer.ts';
import { createTestEngine, renderAndSettle } from '../../nodes/testing/create_test_engine.ts';
import { useObservable } from './use_observable.ts';

describe('useObservable', () => {
  test('synchronous emission is available on first render', async () => {
    const source$ = new BehaviorSubject('hello');

    const engine = await createTestEngine({
      '@block/obs': {
        reduce: () => {
          const value = useObservable(source$);
          return elementResult({ '@element/obs': { value } });
        },
      },
    });

    const snapshot = await renderAndSettle(engine, { '@block/obs': {} });

    expect(snapshot.root!.props).toEqual({ value: { state: 'resolved', value: 'hello' } });
    engine.dispose();
  });

  test('async emission triggers re-render and engine settles', async () => {
    const source$ = new BehaviorSubject('initial');

    const engine = await createTestEngine({
      '@block/obs': {
        reduce: () => {
          const value = useObservable(source$);
          return elementResult({ '@element/obs': { value } } as AbstractElement);
        },
      },
    });

    const snapshot1 = await renderAndSettle(engine, { '@block/obs': {} });
    expect(snapshot1.root!.props).toEqual({ value: { state: 'resolved', value: 'initial' } });

    source$.next('updated');
    await engine.waitUntilSettled();
    const snapshot2 = engine.buildSnapshot();

    expect(snapshot2.root!.props).toEqual({ value: { state: 'resolved', value: 'updated' } });
    engine.dispose();
  });

  test('returns pending until observable emits', async () => {
    const source$ = new Subject<string>();

    const engine = await createTestEngine({
      '@block/obs': {
        reduce: () => {
          const value = useObservable(source$);
          return elementResult({ '@element/obs': { value } });
        },
      },
    });

    const snapshot1 = await renderAndSettle(engine, { '@block/obs': {} });
    expect(snapshot1.root!.props).toEqual({ value: { state: 'pending' } });

    source$.next('arrived');
    await engine.waitUntilSettled();
    const snapshot2 = engine.buildSnapshot();

    expect(snapshot2.root!.props).toEqual({ value: { state: 'resolved', value: 'arrived' } });
    engine.dispose();
  });

  test('drops to pending when source$ identity changes to an async source', async () => {
    const sources: Record<string, BehaviorSubject<string> | Subject<string>> = {
      a: new BehaviorSubject('first'),
      b: new Subject<string>(),
    };

    const engine = await createTestEngine({
      '@block/obs': {
        reduce: (props: { which: 'a' | 'b' }) => {
          const value = useObservable(sources[props.which]);
          return elementResult({ '@element/obs': { value } } as AbstractElement);
        },
      },
    });

    const snapshot1 = await renderAndSettle(engine, { '@block/obs': { which: 'a' } });
    expect(snapshot1.root!.props).toEqual({ value: { state: 'resolved', value: 'first' } });

    // Swap to an unresolved Subject. The prior source's resolved
    // value must NOT leak through — the block should report pending
    // until the new source emits.
    engine.render({ '@block/obs': { which: 'b' } });
    await engine.waitUntilSettled();
    const snapshot2 = engine.buildSnapshot();
    expect(snapshot2.root!.props).toEqual({ value: { state: 'pending' } });

    (sources.b as Subject<string>).next('second');
    await engine.waitUntilSettled();
    const snapshot3 = engine.buildSnapshot();
    expect(snapshot3.root!.props).toEqual({ value: { state: 'resolved', value: 'second' } });

    engine.dispose();
  });

  test('returns rejected on observable error', async () => {
    const source$ = new Subject<string>();

    const engine = await createTestEngine({
      '@block/obs': {
        reduce: () => {
          const value = useObservable(source$);
          return elementResult({ '@element/obs': { value } });
        },
      },
    });

    await renderAndSettle(engine, { '@block/obs': {} });

    source$.error(new Error('source error'));
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();

    const root = snapshot.root!;
    expect(root.props!.value).toMatchObject({ state: 'rejected' });
    expect((root.props!.value as any).error.message).toBe('source error');
    engine.dispose();
  });

  test('unsubscribes the previous source on a source change and the last source on disposal', async () => {
    const events: string[] = [];
    const tracked = (name: string) =>
      new Observable<string>((subscriber) => {
        events.push(`subscribe ${name}`);
        subscriber.next(name);
        return () => events.push(`unsubscribe ${name}`);
      });
    const sources = { a: tracked('a'), b: tracked('b') };

    const engine = await createTestEngine({
      '@block/obs': {
        reduce: (props: { which: 'a' | 'b' }) => {
          const value = useObservable(sources[props.which]);
          return elementResult({ '@element/obs': { value } } as AbstractElement);
        },
      },
    });

    await renderAndSettle(engine, { '@block/obs': { which: 'a' } });
    await renderAndSettle(engine, { '@block/obs': { which: 'a' } });
    const snapshot = await renderAndSettle(engine, { '@block/obs': { which: 'b' } });
    expect(snapshot.root!.props).toEqual({ value: { state: 'resolved', value: 'b' } });
    engine.dispose();

    expect(events).toEqual(['subscribe a', 'unsubscribe a', 'subscribe b', 'unsubscribe b']);
  });

  test('resubscribes after a suspend signal settles', async () => {
    let attempts = 0;
    let release!: () => void;
    const ready = new Promise<void>((resolve) => {
      release = resolve;
    });
    const source$ = defer(() =>
      ++attempts === 1 ? throwError(() => new BlockSuspendSignal(ready)) : of('loaded'),
    );

    const engine = await createTestEngine({
      '@block/obs': {
        reduce: () => {
          const value = useObservable(source$);
          return elementResult({ '@element/obs': { value } });
        },
      },
    });

    engine.render({ '@block/obs': {} });
    release();
    await engine.waitUntilSettled();

    expect(engine.buildSnapshot().root!.props).toEqual({
      value: { state: 'resolved', value: 'loaded' },
    });
    expect(attempts).toBe(2);
    engine.dispose();
  });

  test('drops a suspend retry after the source changes, even when it changes back', async () => {
    let attempts = 0;
    let live = 0;
    let release!: () => void;
    const ready = new Promise<void>((resolve) => {
      release = resolve;
    });
    const a = new Observable<string>((subscriber) => {
      if (++attempts === 1) {
        subscriber.error(new BlockSuspendSignal(ready));
        return;
      }
      live++;
      subscriber.next('a');
      return () => live--;
    });
    const sources = { a, b: of('b') };

    const engine = await createTestEngine({
      '@block/obs': {
        reduce: (props: { which: 'a' | 'b' }) => {
          const value = useObservable(sources[props.which]);
          return elementResult({ '@element/obs': { value } } as AbstractElement);
        },
      },
    });

    await renderAndSettle(engine, { '@block/obs': { which: 'a' } });
    await renderAndSettle(engine, { '@block/obs': { which: 'b' } });
    await renderAndSettle(engine, { '@block/obs': { which: 'a' } });
    release();
    await ready;
    await engine.waitUntilSettled();
    const settled = { attempts, live };
    engine.dispose();

    expect({ settled, disposed: live }).toEqual({ settled: { attempts: 2, live: 1 }, disposed: 0 });
  });
  test('rejects a source that replays the suspension it already waited for', async () => {
    let attempts = 0;
    const settled = new BlockSuspendSignal(Promise.resolve());
    const source$ = defer(() => {
      attempts++;
      return throwError(() => settled);
    });

    const engine = await createTestEngine({
      '@block/obs': {
        reduce: () => {
          const value = useObservable(source$);
          return elementResult({
            '@element/obs': {
              state: value.state,
              error: value.state === 'rejected' ? (value.error as Error).name : null,
            },
          });
        },
      },
    });

    await renderAndSettle(engine, { '@block/obs': {} });

    expect({ props: engine.buildSnapshot().root!.props, attempts }).toEqual({
      props: { state: 'rejected', error: 'SuspensionStalledError' },
      attempts: 2,
    });
    engine.dispose();
  });
  test('keeps the subscription of a retry whose retry$ already holds a value', async () => {
    let attempts = 0;
    let live = 0;
    const values$ = new Subject<string>();
    const a = new Observable<string>((subscriber) => {
      if (++attempts === 1) {
        subscriber.error(new BlockSuspendSignal(null, new BehaviorSubject(1)));
        return;
      }
      live++;
      const subscription = values$.subscribe(subscriber);
      return () => {
        live--;
        subscription.unsubscribe();
      };
    });
    const sources = { a, b: of('b') };

    const engine = await createTestEngine({
      '@block/obs': {
        reduce: (props: { which: 'a' | 'b' }) => {
          const value = useObservable(sources[props.which]);
          return elementResult({ '@element/obs': { value } } as AbstractElement);
        },
      },
    });

    await renderAndSettle(engine, { '@block/obs': { which: 'a' } });
    values$.next('a1');
    await engine.waitUntilSettled();
    const retried = engine.buildSnapshot().root!.props;
    await renderAndSettle(engine, { '@block/obs': { which: 'b' } });
    values$.next('a2');
    await engine.waitUntilSettled();
    const replaced = { props: engine.buildSnapshot().root!.props, live };
    engine.dispose();

    expect({ retried, replaced, attempts }).toEqual({
      retried: { value: { state: 'resolved', value: 'a1' } },
      replaced: { props: { value: { state: 'resolved', value: 'b' } }, live: 0 },
      attempts: 2,
    });
  });
});
