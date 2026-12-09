import { describe, expect, test } from 'vitest';
import { initBrowserTelemetry } from '@noemata/telemetry/browser';
import { createPreloadedEngine } from '../nodes/testing/create_preloaded_engine.ts';
import { createTestEngine, renderAndSettle } from '../nodes/testing/create_test_engine.ts';
import { useState } from './hooks/use_state.ts';

describe('Engine snapshot', () => {
  test('snapshot has debug metadata', async () => {
    const engine = await createPreloadedEngine({
      '@block/text': () => ({ '@element/text': { content: 'Hello' } }),
    });
    const snapshot = await renderAndSettle(engine, { '@block/text': {} });

    expect(snapshot.root!.debug).toBeDefined();
    expect(snapshot.root!.debug!.nodeId).toBe('$/0');
    expect(snapshot.root!.debug!.renderCount).toBe(1);

    engine.dispose();
  });

  test('renderComplete$ emits after each render', async () => {
    const engine = await createPreloadedEngine({
      '@block/text': () => ({ '@element/text': { ok: true } }),
    });
    let emitCount = 0;
    const sub = engine.renderComplete$.subscribe(() => {
      emitCount++;
    });

    engine.render({ '@block/text': {} });
    await new Promise<void>((r) => queueMicrotask(r));

    expect(emitCount).toBeGreaterThanOrEqual(1);

    sub.unsubscribe();
    engine.dispose();
  });

  test('buildSnapshot returns cached root when clean', async () => {
    const engine = await createPreloadedEngine({
      '@block/text': () => ({ '@element/text': { ok: true } }),
    });
    await renderAndSettle(engine, { '@block/text': {} });

    const s1 = engine.buildSnapshot();
    const s2 = engine.buildSnapshot();
    expect(s1.root).toBe(s2.root);

    engine.dispose();
  });

  test('function props survive the snapshot pipeline', async () => {
    const engine = await createPreloadedEngine({
      '@block/with-fn': () => {
        const [, setter] = useState(0);
        return { '@element/with-fn': { onClick: setter } };
      },
    });
    const snapshot = await renderAndSettle(engine, { '@block/with-fn': {} });

    expect(typeof snapshot.root!.props!.onClick).toBe('function');

    engine.dispose();
  });
});

describe('zone.js compatibility', () => {
  // zone.js wraps Promises, breaking instanceof checks
  test('@block/text does not trigger infinite render loop when zone.js is imported', async () => {
    initBrowserTelemetry({ enabled: true }, { runId: null, untracedURLs: [] });

    const engine = await createTestEngine();

    let renderCount = 0;
    const unsub = engine.renderComplete$.subscribe(() => {
      renderCount++;
    });

    engine.render({ '@block/text': 'New frame: foo' });
    await new Promise((r) => setTimeout(r, 100));

    unsub.unsubscribe();
    engine.dispose();

    expect(renderCount).toBeLessThanOrEqual(2);
  });
});
