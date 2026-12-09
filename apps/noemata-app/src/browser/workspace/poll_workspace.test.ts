import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pollWorkspace, type PolledPage } from './poll_workspace.ts';

const SECOND = 1_000;

class FakeDocument extends EventTarget {
  visibilityState: DocumentVisibilityState = 'visible';

  show(state: DocumentVisibilityState): void {
    this.visibilityState = state;
    this.dispatchEvent(new Event('visibilitychange'));
  }
}

describe('pollWorkspace', () => {
  let lifetime: AbortController;
  let page: PolledPage & { window: EventTarget; document: FakeDocument };
  let polls: number[];

  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
    lifetime = new AbortController();
    page = { window: new EventTarget(), document: new FakeDocument() };
    polls = [];
  });
  afterEach(() => {
    lifetime.abort();
    vi.useRealTimers();
  });

  function start(): void {
    pollWorkspace({
      poll: async () => {
        polls.push(Date.now() / SECOND);
      },
      page,
      onError: () => {},
      signal: lifetime.signal,
    });
  }

  it('polls every 10 seconds while in use and every 5 minutes at most while idle', async () => {
    start();
    await vi.advanceTimersByTimeAsync(30 * SECOND);
    expect(polls).toEqual([10, 20, 30]);
    await vi.advanceTimersByTimeAsync(1_000 * SECOND);
    expect(polls.slice(-3)).toEqual([420, 720, 1020]);
  });

  it('polls at once on input after the interval grew', async () => {
    start();
    await vi.advanceTimersByTimeAsync(200 * SECOND);
    expect(polls.at(-1)).toBe(180);
    page.window.dispatchEvent(new Event('keydown'));
    await vi.advanceTimersByTimeAsync(0);
    expect(polls.at(-1)).toBe(200);
  });

  it('does not poll while hidden, and polls at once when shown again', async () => {
    page.document.visibilityState = 'hidden';
    start();
    await vi.advanceTimersByTimeAsync(600 * SECOND);
    expect(polls).toEqual([]);
    page.document.show('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(polls).toEqual([600]);
    page.document.show('hidden');
    await vi.advanceTimersByTimeAsync(600 * SECOND);
    expect(polls).toEqual([600]);
  });

  it('stops listening to the page when the signal aborts', async () => {
    start();
    lifetime.abort();
    page.window.dispatchEvent(new Event('pointerdown'));
    page.document.show('visible');
    await vi.advanceTimersByTimeAsync(600 * SECOND);
    expect(polls).toEqual([]);
  });
});
