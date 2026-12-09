import { firstValueFrom, NEVER, of, Subject, throwError } from 'rxjs';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { BlockSuspendSignal } from '../blocks/runtime/engine_errors.ts';
import { evaluateBothWays } from '../blocks/nodes/testing/evaluate_both_ways.ts';
import { standaloneStages } from '../blocks/nodes/testing/standalone_stages.ts';
import { PreviewStop } from './preview_stop.ts';
import { runEffect } from './run_effect.ts';

function options() {
  const lifetime = new AbortController();
  onTestFinished(() => lifetime.abort());
  return { label: 'test effect', signal: lifetime.signal, lifetime };
}

describe('runEffect', () => {
  test('waits for a result and discards the effect output', async () => {
    const source = new Subject<string>();
    const values: unknown[] = [];
    const subscription = runEffect(standaloneStages(), () => source, {
      ...options(),
      failure: { propagate: true },
    }).subscribe((value) => values.push(value));
    onTestFinished(() => subscription.unsubscribe());
    expect(values).toEqual([]);
    source.next('response');
    source.complete();
    expect(values).toEqual([undefined]);
  });

  test.each(['compile', 'execute'])(
    'reports a %s failure and allows continuation',
    async (phase) => {
      const error = new Error('private response');
      const report = vi.fn();
      const result = await firstValueFrom(
        runEffect(
          standaloneStages(),
          () => {
            if (phase === 'compile') {
              throw error;
            }
            return throwError(() => error);
          },
          { ...options(), failure: { report } },
        ),
      );
      expect({ result, calls: report.mock.calls }).toEqual({ result: undefined, calls: [[error]] });
    },
  );

  test('propagates errors when the caller requires success', async () => {
    const error = new Error('failed');
    await expect(
      firstValueFrom(
        runEffect(standaloneStages(), () => throwError(() => error), {
          ...options(),
          failure: { propagate: true },
        }),
      ),
    ).rejects.toBe(error);
  });

  test('cancels pending work without reporting an effect failure', async () => {
    const scope = options();
    const report = vi.fn();
    const work = firstValueFrom(
      runEffect(standaloneStages(), () => NEVER, { ...scope, failure: { report } }),
    );
    scope.lifetime.abort();
    await expect(work).rejects.toMatchObject({ name: 'AbortError' });
    expect(report).not.toHaveBeenCalled();
  });

  test('does not start after cancellation', async () => {
    const scope = options();
    scope.lifetime.abort();
    const execute = vi.fn(() => of(null));
    await expect(
      firstValueFrom(
        runEffect(standaloneStages(), execute, {
          ...scope,
          failure: { report: vi.fn() },
        }),
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(execute).not.toHaveBeenCalled();
  });

  test.each([new BlockSuspendSignal(), new PreviewStop()])(
    'preserves runtime control flow',
    async (signal) => {
      const report = vi.fn();
      await expect(
        firstValueFrom(
          runEffect(standaloneStages(), () => throwError(() => signal), {
            ...options(),
            failure: { report },
          }),
        ),
      ).rejects.toBe(signal);
      expect(report).not.toHaveBeenCalled();
    },
  );
});

describe('runEffect evaluation', () => {
  /**
   * Runs an effect both ways under `failure`, counting the executions and
   * reports of each read: the stream's first, then `evaluate()`'s.
   */
  async function bothWays(
    execute: () => ReturnType<Parameters<typeof runEffect>[1]>,
    failure: 'report' | 'propagate',
  ) {
    const reads: { executed: number; reported: unknown[] }[] = [];
    const outcome = await evaluateBothWays(() => {
      const read = { executed: 0, reported: [] as unknown[] };
      reads.push(read);
      const stages = standaloneStages();
      const lifetime = new AbortController();
      return {
        source: runEffect(
          stages,
          () => {
            read.executed++;
            return execute();
          },
          {
            label: 'test effect',
            signal: lifetime.signal,
            failure:
              failure === 'propagate'
                ? { propagate: true }
                : { report: (error) => read.reported.push(error) },
          },
        ),
        dispose: () => {
          stages.dispose();
          lifetime.abort();
        },
      };
    });
    return { outcome, reads };
  }

  const error = new Error('effect failed');

  test.each(['report', 'propagate'] as const)(
    'a result gives the same outcome and one execution per read (%s)',
    async (failure) => {
      expect(await bothWays(() => of('response'), failure)).toEqual({
        outcome: { value: undefined },
        reads: [
          { executed: 1, reported: [] },
          { executed: 1, reported: [] },
        ],
      });
    },
  );

  test('a failure under report continues and is reported once per read', async () => {
    expect(await bothWays(() => throwError(() => error), 'report')).toEqual({
      outcome: { value: undefined },
      reads: [
        { executed: 1, reported: [error] },
        { executed: 1, reported: [error] },
      ],
    });
  });

  test('a failure under propagate fails both reads without a report', async () => {
    expect(await bothWays(() => throwError(() => error), 'propagate')).toEqual({
      outcome: { error },
      reads: [
        { executed: 1, reported: [] },
        { executed: 1, reported: [] },
      ],
    });
  });
});
