import { ActivityPoll } from '@noemata/std/activity_poll.ts';

/** The interval between polls while the tab is visible and in use. */
const ACTIVE_MS = 10_000;
/** The time after the last input at which the tab counts as idle. */
const IDLE_AFTER_MS = 2 * 60_000;
/** The longest interval between polls while the tab is idle. */
const IDLE_MAX_MS = 5 * 60_000;

/** The input events that mark the tab as in use. */
const INPUT_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'focus'] as const;

/** The parts of the page's `window` and `document` that the poll listens to. */
export interface PolledPage {
  window: EventTarget;
  document: EventTarget & { readonly visibilityState: DocumentVisibilityState };
}

/**
 * Polls for the changes that the server's change stream does not report. It
 * polls every 10 seconds while the tab is visible and had input in the last 2
 * minutes. After that, the interval doubles after each poll, up to 5 minutes.
 * A hidden tab does not poll. When the tab becomes visible or gets input, the
 * next poll runs at most 10 seconds after the previous one, or at once when
 * that time has passed.
 */
export function pollWorkspace(options: {
  poll: (signal: AbortSignal) => Promise<void>;
  page: PolledPage;
  onError: (error: Error) => void;
  signal: AbortSignal;
}): void {
  const { page, signal } = options;
  const poll = new ActivityPoll({
    poll: options.poll,
    activeMs: ACTIVE_MS,
    idleAfterMs: IDLE_AFTER_MS,
    maxMs: IDLE_MAX_MS,
    first: 'after-interval',
    onError: options.onError,
    signal,
  });
  const listening = { capture: true, passive: true, signal };
  for (const type of INPUT_EVENTS) {
    page.window.addEventListener(type, () => poll.active(), listening);
  }
  const followVisibility = () => {
    if (page.document.visibilityState === 'hidden') {
      poll.pause();
    } else {
      poll.resume();
    }
  };
  page.document.addEventListener('visibilitychange', followVisibility, { signal });
  followVisibility();
}
