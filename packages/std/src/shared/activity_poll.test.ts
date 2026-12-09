import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActivityPoll, type ActivityPollOptions } from './activity_poll.ts';

const SECOND = 1_000;

describe('ActivityPoll', () => {
  let lifetime: AbortController;
  let polls: number[];

  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
    lifetime = new AbortController();
    polls = [];
  });
  afterEach(() => {
    lifetime.abort();
    vi.useRealTimers();
  });

  function start(options: Partial<ActivityPollOptions> = {}): ActivityPoll {
    return new ActivityPoll({
      poll: async () => {
        polls.push(Date.now() / SECOND);
      },
      activeMs: 10 * SECOND,
      idleAfterMs: 120 * SECOND,
      maxMs: 300 * SECOND,
      first: 'after-interval',
      onError: () => {},
      signal: lifetime.signal,
      ...options,
    });
  }

  it('polls every active interval, then doubles the interval up to the limit without activity', async () => {
    start();
    await vi.advanceTimersByTimeAsync(700 * SECOND);
    // After 120 s without activity, the gaps between polls are 20, 40, 80, and 160 s,
    // and then 300 s.
    expect(polls).toEqual([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 140, 180, 260, 420]);
  });

  it('polls immediately on activity after backoff, then at the active interval', async () => {
    const poll = start();
    await vi.advanceTimersByTimeAsync(185 * SECOND);
    expect(polls.at(-1)).toBe(180);
    // The next poll is due at 260. Activity at 195 comes more than one active interval
    // after the poll at 180.
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    poll.active();
    await vi.advanceTimersByTimeAsync(0);
    expect(polls.at(-1)).toBe(195);
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    expect(polls.slice(-3)).toEqual([195, 205, 215]);
  });

  it('keeps the active interval when activity follows a poll closely', async () => {
    const poll = start();
    await vi.advanceTimersByTimeAsync(12 * SECOND);
    poll.active();
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(polls).toEqual([10, 20]);
  });

  it('stops while paused and polls at once on resume after the active interval', async () => {
    const poll = start();
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    poll.pause();
    await vi.advanceTimersByTimeAsync(600 * SECOND);
    expect(polls).toEqual([10]);
    poll.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(polls).toEqual([10, 610]);
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(polls).toEqual([10, 610, 620]);
  });

  it('polls at construction with first: now', async () => {
    start({ first: 'now' });
    await vi.advanceTimersByTimeAsync(0);
    expect(polls).toEqual([0]);
  });

  it('reports a failed poll and keeps the schedule', async () => {
    const onError = vi.fn();
    let calls = 0;
    start({
      onError,
      poll: async () => {
        calls += 1;
        if (calls === 1) {
          throw new Error('unreachable');
        }
      },
    });
    await vi.advanceTimersByTimeAsync(20 * SECOND);
    expect(onError).toHaveBeenCalledOnce();
    expect(calls).toBe(2);
  });

  it('never overlaps polls and waits one interval after a slow poll finishes', async () => {
    let inFlight = 0;
    let most = 0;
    start({
      poll: async () => {
        inFlight += 1;
        most = Math.max(most, inFlight);
        polls.push(Date.now() / SECOND);
        await new Promise((resolve) => setTimeout(resolve, 25 * SECOND));
        inFlight -= 1;
      },
    });
    await vi.advanceTimersByTimeAsync(80 * SECOND);
    expect(most).toBe(1);
    expect(polls).toEqual([10, 45, 80]);
  });

  it('stops when the signal aborts', async () => {
    start();
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    lifetime.abort();
    await vi.advanceTimersByTimeAsync(100 * SECOND);
    expect(polls).toEqual([10]);
  });

  it('settles when the poll that was running at the abort finishes', async () => {
    const running = Promise.withResolvers<void>();
    const poll = start({
      first: 'now',
      poll: async () => {
        polls.push(Date.now() / SECOND);
        await running.promise;
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    lifetime.abort();
    let settled = false;
    void poll.settled().then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(100 * SECOND);
    expect({ polls, settled }).toEqual({ polls: [0], settled: false });

    running.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect({ polls, settled }).toEqual({ polls: [0], settled: true });
  });

  it('settles without rejecting when onError throws', async () => {
    const failing = Promise.withResolvers<void>();
    const poll = start({
      first: 'now',
      poll: () => failing.promise,
      onError: (error) => {
        throw error;
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    const whileRunning = poll.settled();
    failing.reject(new Error('The poll failed'));
    await vi.advanceTimersByTimeAsync(0);
    lifetime.abort();

    await expect(Promise.all([whileRunning, poll.settled()])).resolves.toEqual([
      undefined,
      undefined,
    ]);
  });
});
