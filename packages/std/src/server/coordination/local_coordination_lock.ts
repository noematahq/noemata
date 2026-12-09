import { abortError } from '../../shared/abort.ts';
import { throwIfAborted } from '../../shared/coordination/coordinator.ts';

const queues = new Map<string, Set<() => void>>();

/** Reserves one connection per directory in this process; cancelled waiters are removed. */
export async function acquireLocalCoordinationLock(
  directory: string,
  signal: AbortSignal | null,
): Promise<() => void> {
  throwIfAborted(signal);
  const existing = queues.get(directory);
  if (existing) {
    return new Promise((resolve, reject) => {
      const grant = () => {
        signal?.removeEventListener('abort', abort);
        resolve(() => release(directory, existing));
      };
      const abort = () => {
        existing.delete(grant);
        reject(abortError());
      };
      existing.add(grant);
      signal?.addEventListener('abort', abort, { once: true });
    });
  }
  const queue = new Set<() => void>();
  queues.set(directory, queue);
  return () => release(directory, queue);
}

function release(directory: string, queue: Set<() => void>): void {
  const next = queue.values().next().value;
  if (next) {
    queue.delete(next);
    next();
  } else {
    queues.delete(directory);
  }
}
