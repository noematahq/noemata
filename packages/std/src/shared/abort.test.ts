import { describe, expect, it, vi } from 'vitest';
import {
  abortError,
  hasAbortCause,
  isAbortError,
  onAbort,
  SETTLED_ABORT_REASON,
  sleep,
  withDeadline,
  withScopedSignal,
} from './abort.ts';

describe('isAbortError', () => {
  it('matches abortError() and DOMException-style aborts', () => {
    expect(isAbortError(abortError())).toBe(true);
    const named = new Error('The operation was aborted');
    named.name = 'AbortError';
    expect(isAbortError(named)).toBe(true);
  });

  it('matches a DOMException-shaped abort that is not an Error instance', () => {
    // A browser fetch/XHR abort rejects with a DOMException, which is not
    // `instanceof Error` — the exact case an instanceof gate would miss.
    expect(isAbortError({ name: 'AbortError', message: 'aborted' })).toBe(true);
    if (typeof DOMException !== 'undefined') {
      expect(isAbortError(new DOMException('aborted', 'AbortError'))).toBe(true);
    }
  });

  it('rejects other errors and non-errors', () => {
    expect(isAbortError(new Error('boom'))).toBe(false);
    expect(isAbortError('AbortError')).toBe(false);
    expect(isAbortError(undefined)).toBe(false);
  });
});

describe('hasAbortCause', () => {
  it('matches a bare abort and one wrapped in a cause chain', () => {
    expect(hasAbortCause(abortError())).toBe(true);
    const wrapped = new Error('query failed', {
      cause: new Error('stream error', { cause: abortError() }),
    });
    expect(hasAbortCause(wrapped)).toBe(true);
  });

  it('rejects chains without an abort', () => {
    expect(hasAbortCause(new Error('a', { cause: new Error('b') }))).toBe(false);
    expect(hasAbortCause(null)).toBe(false);
  });

  it('returns on a cyclic cause graph instead of looping forever', () => {
    const a = new Error('a');
    const b = new Error('b', { cause: a });
    (a as { cause?: unknown }).cause = b; // a → b → a
    expect(hasAbortCause(a)).toBe(false);

    const selfAbort = new Error('self');
    (selfAbort as { cause?: unknown }).cause = selfAbort;
    expect(hasAbortCause(selfAbort)).toBe(false);

    // A cycle that does contain an abort still resolves true.
    const wrap = new Error('wrap', { cause: abortError() });
    (wrap.cause as { cause?: unknown }).cause = wrap;
    expect(hasAbortCause(wrap)).toBe(true);
  });

  it('treats an AggregateError as abort only when every member is one', () => {
    // The shape batched async values reject with (`useAsyncValue`).
    expect(hasAbortCause(new AggregateError([abortError(), abortError()], 'batch'))).toBe(true);
    expect(
      hasAbortCause(new Error('wrapped', { cause: new AggregateError([abortError()], 'batch') })),
    ).toBe(true);
    expect(hasAbortCause(new AggregateError([abortError(), new Error('real')], 'batch'))).toBe(
      false,
    );
    expect(hasAbortCause(new AggregateError([], 'empty'))).toBe(false);
  });
});

describe('withScopedSignal', () => {
  it('aborts the scoped signal when work settles and removes the parent listener', async () => {
    const parent = new AbortController();
    const remove = vi.spyOn(parent.signal, 'removeEventListener');
    let scoped: AbortSignal | null = null;
    const result = await withScopedSignal(parent.signal, async (signal) => {
      scoped = signal;
      expect(signal.aborted).toBe(false);
      return 'done';
    });
    expect({
      result,
      scoped: scoped!.aborted,
      settledReason: scoped!.reason === SETTLED_ABORT_REASON,
      parent: parent.signal.aborted,
    }).toEqual({ result: 'done', scoped: true, settledReason: true, parent: false });
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));

    await expect(
      withScopedSignal(parent.signal, async (signal) => {
        scoped = signal;
        throw new Error('failed');
      }),
    ).rejects.toThrow('failed');
    expect(scoped!.aborted).toBe(true);
  });

  it('aborts the scoped signal with the parent', async () => {
    const parent = new AbortController();
    const pending = withScopedSignal(parent.signal, (signal) => sleep(60_000, signal));
    parent.abort();
    await expect(pending).rejects.toSatisfy(isAbortError);

    let aborted = false;
    await withScopedSignal(parent.signal, async (signal) => {
      aborted = signal.aborted;
    });
    expect(aborted).toBe(true);
  });
});

describe('withDeadline', () => {
  it('aborts the signal with a TimeoutError once the deadline passes', async () => {
    vi.useFakeTimers();
    try {
      const pending = withDeadline(new AbortController().signal, 1000, async (signal) => {
        await sleep(60_000, signal).catch(() => undefined);
        return (signal.reason as DOMException).name;
      });
      vi.advanceTimersByTime(1000);
      expect({ reason: await pending, timers: vi.getTimerCount() }).toEqual({
        reason: 'TimeoutError',
        timers: 0,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts the signal when work settles, and removes its timer and its parent listener', async () => {
    vi.useFakeTimers();
    try {
      const parent = new AbortController();
      const remove = vi.spyOn(parent.signal, 'removeEventListener');
      let scoped: AbortSignal | null = null;
      const result = await withDeadline(parent.signal, 1000, async (signal) => {
        scoped = signal;
        return signal.aborted;
      });
      expect({
        abortedDuringWork: result,
        abortedAfterWork: scoped!.aborted,
        settledReason: scoped!.reason === SETTLED_ABORT_REASON,
        parent: parent.signal.aborted,
        timers: vi.getTimerCount(),
      }).toEqual({
        abortedDuringWork: false,
        abortedAfterWork: true,
        settledReason: true,
        parent: false,
        timers: 0,
      });
      expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts the signal with the parent, and runs without a parent', async () => {
    const parent = new AbortController();
    const pending = withDeadline(parent.signal, 60_000, (signal) => sleep(60_000, signal));
    parent.abort();
    await expect(pending).rejects.toSatisfy(isAbortError);

    await expect(withDeadline(null, 60_000, async (signal) => signal.aborted)).resolves.toBe(false);
  });
});

describe('onAbort', () => {
  it('calls the listener once when the signal aborts, and not after it is removed', () => {
    const calls: string[] = [];
    const first = new AbortController();
    onAbort(first.signal, () => calls.push('first'));
    const second = new AbortController();
    const stop = onAbort(second.signal, () => calls.push('second'));

    stop();
    first.abort();
    second.abort();
    first.abort();

    expect(calls).toEqual(['first']);
  });

  it('calls the listener at once for a signal that has already aborted', () => {
    const calls: string[] = [];
    const controller = new AbortController();
    controller.abort();

    onAbort(controller.signal, () => calls.push('aborted'));

    expect(calls).toEqual(['aborted']);
  });
});

describe('sleep', () => {
  it('resolves after the delay and rejects with an AbortError when the signal fires first', async () => {
    await expect(sleep(1, new AbortController().signal)).resolves.toBeUndefined();

    const controller = new AbortController();
    const pending = sleep(60_000, controller.signal);
    controller.abort();
    await expect(pending).rejects.toSatisfy(isAbortError);

    // An already-aborted signal never starts the timer.
    await expect(sleep(60_000, controller.signal)).rejects.toSatisfy(isAbortError);
    // No lifetime at all is an explicit choice, never an accident.
    await expect(sleep(1, null)).resolves.toBeUndefined();
  });
});
