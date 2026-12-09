import { describe, expect, test, vi } from 'vitest';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { TIMERANGE_CONTEXT_KEY } from '../../../runtime/timerange_context.ts';

/**
 * Poll at macrotask boundaries until `predicate` holds.
 *
 * The abort tests below hold their request in flight forever, so the node
 * consuming it stays suspended and the engine never settles — by design.
 * `waitUntilSettled` is therefore not the barrier those tests want; what their
 * assertions depend on is that the request was issued.
 */
async function waitFor(predicate: () => boolean, times = 50): Promise<void> {
  for (let i = 0; i < times && !predicate(); i++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

describe('@expr/autocomplete', () => {
  test('column autocomplete (no value)', async () => {
    const columnsSpy = vi.fn().mockResolvedValue([
      { name: 'Duration', type: 'UInt64' },
      { name: 'StatusCode', type: 'String' },
    ]);

    const db = createMockFrameRuntime({
      metadata: { columns: columnsSpy },
    });

    const engine = await createTestEngine(undefined, undefined, undefined, db);
    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          results: { '@expr/autocomplete': { field: 'Dur' } },
        },
        block: {
          '@block/context': {
            extend: {
              consumed: { '@expr/get_context': 'results' },
            },
            block: {
              '@block/text': { text: { '@expr/handlebars': '{{consumed}}' } },
            },
          },
        },
      },
    });

    await new Promise<void>((r) => setTimeout(r, 50));
    await engine.waitUntilSettled();

    expect(columnsSpy).toHaveBeenCalledOnce();
    expect(columnsSpy.mock.calls[0][0]).toMatchObject({ field: 'Dur' });

    engine.dispose();
  });

  test('value autocomplete (with value)', async () => {
    const valuesSpy = vi.fn().mockResolvedValue([{ value: 'GET' }, { value: 'POST' }]);

    const db = createMockFrameRuntime({
      metadata: { values: valuesSpy },
    });

    const engine = await createTestEngine(undefined, undefined, undefined, db);
    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          results: {
            '@expr/autocomplete': { field: 'HttpMethod', value: 'G' },
          },
        },
        block: {
          '@block/context': {
            extend: {
              consumed: { '@expr/get_context': 'results' },
            },
            block: {
              '@block/text': { text: { '@expr/handlebars': '{{consumed}}' } },
            },
          },
        },
      },
    });

    await new Promise<void>((r) => setTimeout(r, 50));
    await engine.waitUntilSettled();

    expect(valuesSpy).toHaveBeenCalledOnce();
    expect(valuesSpy.mock.calls[0][0]).toMatchObject({
      field: 'HttpMethod',
      value: 'G',
    });

    engine.dispose();
  });

  test('aborts in-flight request when block is removed', async () => {
    const signals: AbortSignal[] = [];
    const columnsSpy = vi.fn().mockImplementation(({ signal }: { signal: AbortSignal }) => {
      signals.push(signal);
      // Return a promise that never resolves — keeps the request in-flight
      return new Promise(() => {});
    });

    const db = createMockFrameRuntime({
      metadata: { columns: columnsSpy },
    });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    // First render starts an in-flight request
    engine.render({
      '@block/context': {
        extend: {
          results: { '@expr/autocomplete': { field: 'Dur' } },
        },
        block: {
          '@block/context': {
            extend: {
              consumed: { '@expr/get_context': 'results' },
            },
            block: {
              '@block/text': { text: { '@expr/handlebars': '{{consumed}}' } },
            },
          },
        },
      },
    });

    await waitFor(() => columnsSpy.mock.calls.length > 0);

    expect(columnsSpy).toHaveBeenCalledOnce();
    expect(signals[0].aborted).toBe(false);

    // Re-render without autocomplete — the block is removed from the tree
    engine.render({ '@block/text': 'replaced' });

    await engine.waitUntilSettled();

    expect(signals[0].aborted).toBe(true);

    engine.dispose();
  });

  test('aborts in-flight request when expression input changes', async () => {
    const signals: AbortSignal[] = [];
    const columnsSpy = vi.fn().mockImplementation(({ signal }: { signal: AbortSignal }) => {
      signals.push(signal);
      return new Promise(() => {});
    });

    const db = createMockFrameRuntime({
      metadata: { columns: columnsSpy },
    });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    const block = (field: string) => ({
      '@block/context': {
        extend: {
          results: { '@expr/autocomplete': { field } },
        },
        block: {
          '@block/context': {
            extend: {
              consumed: { '@expr/get_context': 'results' },
            },
            block: {
              '@block/text': { text: { '@expr/handlebars': '{{consumed}}' } },
            },
          },
        },
      },
    });

    // First render — in-flight request for 'Dur'
    engine.render(block('Dur'));
    await waitFor(() => columnsSpy.mock.calls.length > 0);

    expect(columnsSpy).toHaveBeenCalledOnce();
    expect(signals[0].aborted).toBe(false);

    // Re-render with different field — old request should be aborted
    engine.render(block('Status'));
    await waitFor(() => signals.length > 1);

    expect(signals[0].aborted).toBe(true);
    expect(signals.length).toBeGreaterThanOrEqual(2);
    expect(signals[signals.length - 1].aborted).toBe(false);

    engine.dispose();
  });

  test('aborts in-flight request on unmount', async () => {
    const signals: AbortSignal[] = [];
    const columnsSpy = vi.fn().mockImplementation(({ signal }: { signal: AbortSignal }) => {
      signals.push(signal);
      return new Promise(() => {});
    });

    const db = createMockFrameRuntime({
      metadata: { columns: columnsSpy },
    });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    engine.render({
      '@block/context': {
        extend: {
          results: { '@expr/autocomplete': { field: 'Dur' } },
        },
        block: {
          '@block/context': {
            extend: {
              consumed: { '@expr/get_context': 'results' },
            },
            block: {
              '@block/text': { text: { '@expr/handlebars': '{{consumed}}' } },
            },
          },
        },
      },
    });

    await waitFor(() => columnsSpy.mock.calls.length > 0);

    expect(columnsSpy).toHaveBeenCalledOnce();
    expect(signals[0].aborted).toBe(false);

    // Dispose the engine — should abort the in-flight request
    engine.dispose();

    expect(signals[0].aborted).toBe(true);
  });

  test('passes timerange from context to values', async () => {
    const valuesSpy = vi.fn().mockResolvedValue([]);

    const db = createMockFrameRuntime({
      metadata: { values: valuesSpy },
    });

    const engine = await createTestEngine(undefined, undefined, undefined, db);
    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          [TIMERANGE_CONTEXT_KEY]: { '@expr/state': { defaults: { start: 1000, end: 2000 } } },
        },
        block: {
          '@block/context': {
            extend: {
              results: {
                '@expr/autocomplete': { field: 'Status', value: 'ok' },
              },
            },
            block: {
              '@block/context': {
                extend: {
                  consumed: { '@expr/get_context': 'results' },
                },
                block: {
                  '@block/text': { text: { '@expr/handlebars': '{{consumed}}' } },
                },
              },
            },
          },
        },
      },
    });

    await new Promise<void>((r) => setTimeout(r, 50));
    await engine.waitUntilSettled();

    expect(valuesSpy).toHaveBeenCalled();
    expect(valuesSpy.mock.calls[0][0]).toMatchObject({
      field: 'Status',
      value: 'ok',
      timerange: { start: 1000, end: 2000 },
    });

    engine.dispose();
  });

  test('resolves a timerange declared beside it in the same extend', async () => {
    const valuesSpy = vi.fn().mockResolvedValue([]);

    const db = createMockFrameRuntime({
      metadata: { values: valuesSpy },
    });

    const engine = await createTestEngine(undefined, undefined, undefined, db);
    // `results` is authored BEFORE the timerange it reads, so the slot is
    // declared but not yet published while the autocomplete compiles. An
    // eager read parks on the empty slot and never recovers.
    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          results: { '@expr/autocomplete': { field: 'Status', value: 'ok' } },
          [TIMERANGE_CONTEXT_KEY]: { '@expr/state': { defaults: { start: 1000, end: 2000 } } },
        },
        block: {
          '@block/context': {
            extend: {
              consumed: { '@expr/get_context': 'results' },
            },
            block: {
              '@block/text': { text: { '@expr/handlebars': '{{consumed}}' } },
            },
          },
        },
      },
    });

    await waitFor(() => valuesSpy.mock.calls.length > 0);

    expect(valuesSpy.mock.calls[0][0]).toMatchObject({
      field: 'Status',
      value: 'ok',
      timerange: { start: 1000, end: 2000 },
    });

    engine.dispose();
  });

  test('does not execute expression until a consumer subscribes', async () => {
    const columnsSpy = vi.fn().mockResolvedValue([]);

    const db = createMockFrameRuntime({
      metadata: { columns: columnsSpy },
    });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    // Declare autocomplete in context but do NOT read it
    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          results: { '@expr/autocomplete': { field: 'Dur' } },
        },
        block: {
          '@block/text': 'no consumer',
        },
      },
    });

    await new Promise<void>((r) => setTimeout(r, 50));

    // Expression was never subscribed to — query should not execute
    expect(columnsSpy).not.toHaveBeenCalled();

    engine.dispose();
  });
});
