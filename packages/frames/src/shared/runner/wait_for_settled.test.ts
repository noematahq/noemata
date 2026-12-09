import { ReplaySubject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { useAsyncValue } from '../blocks/runtime/hooks/use_async_value.ts';
import { useContext } from '../blocks/runtime/hooks/use_context.ts';
import { createPreloadedEngine } from '../blocks/nodes/testing/create_preloaded_engine.ts';
import { waitForSettled } from './wait_for_settled.ts';

/** Creates an engine whose block stays suspended until `value$` emits. */
async function createWaitingEngine() {
  const value$ = new ReplaySubject<string>(1);
  const engine = await createPreloadedEngine({
    '@block/reader': () => {
      const value = useAsyncValue(useContext<string>('value'));
      return { '@element/reader': { value } };
    },
  });
  engine.getRootContext().set('value', value$);
  engine.render({ '@block/reader': {} });
  return { engine, value$ };
}

describe('waitForSettled', () => {
  test('resolves true once a render leaves the engine settled', async () => {
    const { engine, value$ } = await createWaitingEngine();
    const settled = waitForSettled(engine, 5_000);
    setTimeout(() => value$.next('ready'), 10);

    expect(await settled).toBe(true);
    expect(engine.buildSnapshot().root!.props).toEqual({ value: 'ready' });
    engine.dispose();
  });

  test('resolves true when the engine is already settled', async () => {
    const { engine, value$ } = await createWaitingEngine();
    value$.next('ready');
    await engine.waitUntilSettled();

    expect(await waitForSettled(engine, 0)).toBe(true);
    engine.dispose();
  });

  test('resolves false when the timeout elapses first', async () => {
    const { engine } = await createWaitingEngine();

    expect(await waitForSettled(engine, 20)).toBe(false);
    engine.dispose();
  });

  test('resolves false when the engine is disposed first', async () => {
    const { engine } = await createWaitingEngine();
    const settled = waitForSettled(engine, 5_000);
    engine.dispose();

    expect(await settled).toBe(false);
  });
});
