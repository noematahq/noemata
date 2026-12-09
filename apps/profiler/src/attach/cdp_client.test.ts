import { describe, expect, it, vi } from 'vitest';
import { readTargetPid, type TargetPidReader } from './cdp_client.ts';

/**
 * A reader whose `Runtime.evaluate` returns each queued value in turn,
 * standing in for a target that has not started running yet.
 */
function readerReturning(...values: unknown[]) {
  const evaluate = vi.fn(async () => ({ result: { value: values.shift() } }));
  return { reader: { Runtime: { evaluate } } satisfies TargetPidReader, evaluate };
}

describe('readTargetPid', () => {
  it('returns the pid the target reports', async () => {
    const { reader, evaluate } = readerReturning(4321);

    expect(await readTargetPid(reader, AbortSignal.timeout(1_000))).toBe(4321);
    expect(evaluate).toHaveBeenCalledTimes(1);
  });

  it('retries past the undefined a not-yet-running target answers with', async () => {
    const { reader, evaluate } = readerReturning(undefined, 4321);

    expect(await readTargetPid(reader, AbortSignal.timeout(1_000))).toBe(4321);
    expect(evaluate).toHaveBeenCalledTimes(2);
  });

  it('gives up on a target that never reports a pid', async () => {
    const { reader, evaluate } = readerReturning();

    expect(await readTargetPid(reader, AbortSignal.timeout(1_000))).toBeUndefined();
    expect(evaluate.mock.calls.length).toBeGreaterThan(1);
  });

  it('stops at a dead client rather than retrying it', async () => {
    const evaluate = vi.fn((): Promise<{ result: { value?: unknown } }> => {
      throw new Error('WebSocket is not open');
    });
    const reader = { Runtime: { evaluate } } satisfies TargetPidReader;

    expect(await readTargetPid(reader, AbortSignal.timeout(1_000))).toBeUndefined();
    expect(evaluate).toHaveBeenCalledTimes(1);
  });

  it('reads nothing once the caller has aborted', async () => {
    const { reader, evaluate } = readerReturning(4321);
    const controller = new AbortController();
    controller.abort();

    expect(await readTargetPid(reader, controller.signal)).toBeUndefined();
    expect(evaluate).not.toHaveBeenCalled();
  });
});
