import { ensureError } from './error.ts';

export interface ActivityPollOptions {
  /** Runs one poll. The next poll is scheduled after this one finishes, so polls never overlap. */
  poll: (signal: AbortSignal) => Promise<void>;
  /** The interval between polls while there was activity in the last `idleAfterMs`. */
  activeMs: number;
  idleAfterMs: number;
  /**
   * The longest interval. After `idleAfterMs` without activity, the interval
   * doubles after each poll up to `maxMs`.
   */
  maxMs: number;
  /**
   * With `now`, the first poll runs at construction. With `after-interval`, it
   * runs after `activeMs`.
   */
  first: 'now' | 'after-interval';
  /** Receives the error of a failed poll. Polling continues after the error. */
  onError: (error: Error) => void;
  /** Stops the polling when it aborts. */
  signal: AbortSignal;
}

/**
 * Polls every `activeMs` while callers report activity with `active`. After
 * `idleAfterMs` without activity, each interval is twice the previous one, up
 * to `maxMs`. Activity starts a poll at once when the last poll finished more
 * than `activeMs` ago, and otherwise `activeMs` after the last poll. A paused
 * poll waits for `resume`, which counts as activity. Construction also counts
 * as activity.
 */
export class ActivityPoll {
  private readonly options: ActivityPollOptions;
  private lastActivity: number;
  /** The time the last poll finished, or the construction time before the first poll. */
  private lastSettled: number;
  private interval: number;
  private timer: { handle: ReturnType<typeof setTimeout>; due: number } | null = null;
  private polling = false;
  private paused = false;
  /** The running poll, or the last poll when none is running. */
  private current: Promise<void> = Promise.resolve();

  constructor(options: ActivityPollOptions) {
    this.options = options;
    this.lastActivity = Date.now();
    this.lastSettled = this.lastActivity;
    this.interval = options.activeMs;
    options.signal.addEventListener('abort', () => this.cancel(), { once: true });
    this.schedule(options.first === 'now' ? 0 : options.activeMs);
  }

  active(): void {
    if (this.options.signal.aborted) {
      return;
    }
    this.lastActivity = Date.now();
    this.interval = this.options.activeMs;
    if (this.paused || this.polling) {
      return;
    }
    const delay = Math.max(0, this.lastSettled + this.options.activeMs - Date.now());
    if (this.timer === null || Date.now() + delay < this.timer.due) {
      this.schedule(delay);
    }
  }

  /** Stops polling until {@link resume}. A poll that is already running still finishes. */
  pause(): void {
    this.paused = true;
    this.cancel();
  }

  resume(): void {
    if (!this.paused) {
      return;
    }
    this.paused = false;
    this.active();
  }

  /**
   * Resolves when the running poll, if any, finishes. It never rejects. No
   * poll starts after `signal` aborts.
   */
  settled(): Promise<void> {
    // `current` rejects only when `onError` throws, which Node reports as an unhandled rejection.
    return this.current.then(
      () => {},
      () => {},
    );
  }

  private schedule(delay: number): void {
    this.cancel();
    if (this.options.signal.aborted) {
      return;
    }
    this.timer = {
      handle: setTimeout(() => {
        this.current = this.run();
      }, delay),
      due: Date.now() + delay,
    };
  }

  private cancel(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer.handle);
      this.timer = null;
    }
  }

  private async run(): Promise<void> {
    this.timer = null;
    const { signal, activeMs, idleAfterMs, maxMs } = this.options;
    if (signal.aborted || this.paused) {
      return;
    }
    this.polling = true;
    try {
      await this.options.poll(signal);
    } catch (error) {
      if (!signal.aborted) {
        this.options.onError(ensureError(error));
      }
    } finally {
      this.polling = false;
    }
    this.lastSettled = Date.now();
    if (signal.aborted || this.paused) {
      return;
    }
    this.interval =
      this.lastSettled - this.lastActivity < idleAfterMs
        ? activeMs
        : Math.min(this.interval * 2, maxMs);
    this.schedule(this.interval);
  }
}
