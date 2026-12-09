// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { trace } from '@opentelemetry/api';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import { useEngineSnapshot } from '@noemata/frames/browser/renderer/use_engine_snapshot.ts';
import { createTestEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_test_engine.ts';
import { RuntimeError } from '@noemata/frames/shared/blocks/runtime/engine_errors.ts';

let exporter: InMemorySpanExporter;
let provider: BasicTracerProvider;
beforeEach(() => {
  exporter = new InMemorySpanExporter();
  provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  trace.setGlobalTracerProvider(provider);
});
afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await provider.shutdown();
  trace.disable();
});

it.for(['services/frontend', null])(
  'attributes completed and interrupted renders to %s',
  async (frameId) => {
    const engine = await createTestEngine();
    const session = vi
      .spyOn(engine, 'getRenderSession')
      .mockReturnValue({ sessionId: 'session', index: 0 });
    const snapshot = vi
      .spyOn(engine, 'buildSnapshot')
      .mockReturnValue({ root: null, settled: false, loading: true, errorCount: 0 });
    try {
      const { unmount } = renderHook(() => useEngineSnapshot(engine, frameId));
      snapshot.mockReturnValue({
        root: { id: '$', type: '@element/text', props: {} },
        settled: true,
        loading: false,
        errorCount: 0,
      });
      act(() => engine.renderComplete$.next());
      session.mockReturnValue({ sessionId: 'session', index: 1 });
      snapshot.mockReturnValue({ root: null, settled: false, loading: true, errorCount: 0 });
      act(() => engine.renderComplete$.next());
      unmount();
      expect(
        exporter
          .getFinishedSpans()
          .filter((span) => span.name === 'frame.render')
          .map((span) => ({ attributes: span.attributes, status: span.status.code })),
      ).toEqual(
        [0, 1].map((index) => ({
          attributes: {
            ...(frameId === null ? {} : { 'noemata.frame_id': frameId }),
            'noemata.render.session_id': 'session',
            'noemata.render.index': index,
          },
          status: index === 0 ? 1 : 0,
        })),
      );
    } finally {
      engine.dispose();
    }
  },
);

it('records the first error as an exception and ends a failed render ERROR', async () => {
  const engine = await createTestEngine();
  vi.spyOn(engine, 'getRenderSession').mockReturnValue({ sessionId: 'session', index: 0 });
  const snapshot = vi
    .spyOn(engine, 'buildSnapshot')
    .mockReturnValue({ root: null, settled: false, loading: true, errorCount: 0 });
  const error = new RuntimeError({
    pointer: null,
    readablePath: 'token_cost/body/0',
    node: null,
    cause: new TypeError('Cannot read properties of undefined'),
  });
  vi.spyOn(engine, 'firstError').mockReturnValue(error);
  try {
    const { unmount } = renderHook(() =>
      useEngineSnapshot(
        engine,
        'services/frontend',
        '@frames/services/{ServiceName}/index.page.json',
        {
          route: {
            routeId: 'services/{ServiceName}',
            frameId: 'services/frontend',
            hostRouteId: 'services/{ServiceName}',
            hostFrameId: 'services/frontend',
            viewSourceId: 'services/{ServiceName}',
          },
          pageId: 'services/{ServiceName}',
          local: false,
        },
      ),
    );
    snapshot.mockReturnValue({
      root: { id: '$', type: '@element/text', props: {} },
      settled: true,
      loading: false,
      errorCount: 1,
    });
    act(() => engine.renderComplete$.next());
    unmount();

    const [span] = exporter.getFinishedSpans().filter((s) => s.name === 'frame.render');
    expect({
      route: span.attributes['noemata.route'],
      page: span.attributes['noemata.page_id'],
      failed: span.attributes['noemata.render.error'],
      status: span.status,
      events: span.events.map((event) => ({ name: event.name, attributes: event.attributes })),
    }).toEqual({
      route: 'services/{ServiceName}',
      page: 'services/{ServiceName}',
      failed: true,
      status: { code: 2, message: 'Cannot read properties of undefined' },
      events: [
        {
          name: 'exception',
          attributes: {
            'exception.type': 'TypeError',
            'exception.message': 'Cannot read properties of undefined',
          },
        },
      ],
    });
  } finally {
    engine.dispose();
  }
});

it('returns the snapshot of a render that completed before the hook subscribed', async () => {
  const engine = await createTestEngine();
  try {
    engine.render({ '@block/text': 'rendered before subscribing' } as AbstractBlock);
    await engine.waitUntilSettled();
    const { result, unmount } = renderHook(() => useEngineSnapshot(engine, null));
    expect(result.current.snapshot?.root?.type).toBe('@element/text');
    unmount();
  } finally {
    engine.dispose();
  }
});

it('reports stable only after every render hold is released and a quiet period passes', async () => {
  const engine = await createTestEngine();
  vi.spyOn(engine, 'getRenderSession').mockReturnValue({ sessionId: 'session', index: 0 });
  vi.spyOn(engine, 'buildSnapshot').mockReturnValue({
    root: { id: '$', type: '@element/text', props: {} },
    settled: true,
    loading: false,
    errorCount: 0,
  });
  vi.useFakeTimers();
  try {
    const { result } = renderHook(() => useEngineSnapshot(engine, null));
    const states: string[] = [];
    const record = (step: string) => states.push(`${step}: ${result.current.stable}`);

    let release = () => {};
    act(() => {
      release = result.current.holdStable();
    });
    act(() => engine.renderComplete$.next());
    act(() => vi.advanceTimersByTime(1_000));
    record('held');

    act(() => {
      release();
      release();
    });
    record('released');
    act(() => vi.advanceTimersByTime(100));
    record('quiet');

    act(() => {
      release = result.current.holdStable();
    });
    // Fails if the double release above dropped the count below zero.
    act(() => vi.advanceTimersByTime(1_000));
    record('held again');
    act(() => release());
    act(() => vi.advanceTimersByTime(100));
    record('quiet again');

    expect(states).toEqual([
      'held: false',
      'released: false',
      'quiet: true',
      'held again: false',
      'quiet again: true',
    ]);
  } finally {
    vi.useRealTimers();
    engine.dispose();
  }
});

it('holds stability for a render that settled before the hook subscribed', async () => {
  const engine = await createTestEngine();
  engine.render({ '@block/text': 'rendered before subscribing' } as AbstractBlock);
  await engine.waitUntilSettled();
  vi.useFakeTimers();
  try {
    const { result } = renderHook(() => useEngineSnapshot(engine, null));
    let release = () => {};
    act(() => {
      release = result.current.holdStable();
    });
    act(() => vi.advanceTimersByTime(1_000));
    const held = result.current.stable;
    act(() => release());
    act(() => vi.advanceTimersByTime(100));

    expect({ held, released: result.current.stable }).toEqual({ held: false, released: true });
  } finally {
    vi.useRealTimers();
    engine.dispose();
  }
});
