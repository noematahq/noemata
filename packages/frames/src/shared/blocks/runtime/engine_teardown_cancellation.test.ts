import { describe, expect, test } from 'vitest';
import { BehaviorSubject, config as rxjsConfig } from 'rxjs';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import { waitFor } from '@noemata/std/wait_for.ts';
import type { Table } from '@noemata/table/table.ts';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import type { QueryOptions } from '../../db/query_options.ts';
import { createMockFrameRuntime } from '../nodes/testing/create_mock_db_runtime.ts';
import { createTestEngine } from '../nodes/testing/create_test_engine.ts';
import type { RuntimeError } from './engine_errors.ts';

/**
 * A query that only settles when its caller gives up on it, rejecting the way
 * the ClickHouse driver does: a plain `Error`, no `AbortError` name, no cause.
 */
function cancelOnly(inFlight: { count: number }) {
  return (_query: QueryFragment, options?: QueryOptions): Promise<Table> => {
    inFlight.count++;
    return new Promise<Table>((_resolve, reject) => {
      options!.signal.addEventListener(
        'abort',
        () => reject(new Error('The user aborted a request.')),
        { once: true },
      );
    });
  };
}

function nextTick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('engine teardown', () => {
  test('cancelling an in-flight query reports nothing', async () => {
    // Disposing the engine while panels are still querying is what a frame
    // navigation does. The cancellation it causes is not a failure, so neither
    // the engine's error channel nor rxjs's unhandled-error reporter may see
    // it — a reported cancellation buries the query errors that are real.
    const inFlight = { count: 0 };
    const errors: RuntimeError[] = [];
    const engine = await createTestEngine(
      undefined,
      undefined,
      (error: RuntimeError) => errors.push(error),
      createMockFrameRuntime({ engine: { query: cancelOnly(inFlight) } }),
    );

    const unhandled: unknown[] = [];
    const previousOnUnhandledError = rxjsConfig.onUnhandledError;
    rxjsConfig.onUnhandledError = (error: unknown) => unhandled.push(error);
    const onUnhandledRejection = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandledRejection);

    try {
      engine.render({
        '@block/table': {
          columns: [{ title: 'N', value: 'n' }],
          from: { '@expr/query': 'SELECT 1 AS n' },
        },
      } as AbstractBlock);

      // The block has to load, compile and dispatch its query before disposal
      // has anything to cancel.
      await waitFor(() => inFlight.count > 0);
      expect(inFlight.count).toBeGreaterThan(0);

      engine.dispose();
      await nextTick();
      await nextTick();
    } finally {
      rxjsConfig.onUnhandledError = previousOnUnhandledError;
      process.off('unhandledRejection', onUnhandledRejection);
    }

    expect({ errors, unhandled }).toEqual({ errors: [], unhandled: [] });
  });

  test('dispose completes the bindings set on the root context', async () => {
    const engine = await createTestEngine();
    const binding = new BehaviorSubject(1);
    const events: string[] = [];
    binding.subscribe({ complete: () => events.push('complete') });
    engine.getRootContext().set('binding', binding);

    engine.dispose();

    expect(events).toEqual(['complete']);
  });
});
