import type { ExecutionTracker } from './execution_tracker.ts';

/**
 * Counts the executions in flight in one expression evaluation, so the host
 * can wait until its expressions have finished the work they started.
 */
export class CountedExecutions implements ExecutionTracker {
  private active = 0;
  private waiting: (() => void) | null = null;
  private scheduled = false;

  begin(): () => void {
    this.active++;
    let ended = false;
    return () => {
      if (ended) {
        return;
      }
      ended = true;
      this.active--;
      this.check();
    };
  }

  /**
   * Resolves when no execution is in flight. It checks the count again in a
   * microtask because `trackExecution` ends an execution before delivering a
   * value that can synchronously start a dependent execution.
   */
  idle(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.waiting = resolve;
      this.check();
    });
  }

  private check(): void {
    if (this.active > 0 || this.waiting === null || this.scheduled) {
      return;
    }
    this.scheduled = true;
    queueMicrotask(this.recheck);
  }

  private readonly recheck = (): void => {
    this.scheduled = false;
    const resolve = this.waiting;
    if (this.active === 0 && resolve !== null) {
      this.waiting = null;
      resolve();
    }
  };
}
