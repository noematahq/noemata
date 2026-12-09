import { abortError } from '@noemata/std/abort.ts';
import { WorkerPoolError } from './worker_pool_error.ts';

/** Limit encoded submissions while allowing callers to wait with their original input. */
export class WorkerAdmission {
  readonly #limit: number;
  readonly #waiting = new Set<() => void>();
  #active = 0;

  constructor(limit: number) {
    this.#limit = limit;
  }

  get full(): boolean {
    return this.#active >= this.#limit;
  }

  acquire(signal: AbortSignal, wait: boolean): (() => void) | Promise<() => void> {
    signal.throwIfAborted();
    if (!this.full) {
      this.#active++;
      return this.#release();
    }
    if (!wait) {
      throw new WorkerPoolError('Worker kind has reached its task limit');
    }
    return new Promise((resolve, reject) => {
      const admit = () => {
        signal.removeEventListener('abort', cancel);
        resolve(this.#release());
      };
      const cancel = () => {
        this.#waiting.delete(admit);
        reject(abortError());
      };
      this.#waiting.add(admit);
      signal.addEventListener('abort', cancel, { once: true });
    });
  }

  #release(): () => void {
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      const next = this.#waiting.values().next().value;
      if (next === undefined) {
        this.#active--;
      } else {
        this.#waiting.delete(next);
        next();
      }
    };
  }
}
