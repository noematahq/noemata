import { SchedulerUnavailableError } from './process_component_errors.ts';

export interface ProcessComponent {
  /** Waits for in-flight work until `deadline` aborts, then releases component resources. */
  dispose(deadline: AbortSignal): Promise<void>;
}

/** The largest delay accepted by a Node timer. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Starts enabled components. Disposal stops them together under one deadline,
 * including components started before a startup failure.
 * A referenced timer keeps the process alive while any component runs.
 * Rejects with {@link SchedulerUnavailableError} if `startScheduler` returns null while the API is disabled.
 */
export async function startProcessComponents(options: {
  signal: AbortSignal;
  apiEnabled: boolean;
  schedulerEnabled: boolean;
  startAPI(): Promise<ProcessComponent>;
  startScheduler(): Promise<ProcessComponent | null>;
}): Promise<ProcessComponent> {
  const components: ProcessComponent[] = [];
  let keepAlive: NodeJS.Timeout | null = null;
  let disposing: Promise<void> | null = null;
  const dispose = (deadline: AbortSignal): Promise<void> => {
    disposing ??= (async () => {
      clearInterval(keepAlive ?? undefined);
      const results = await Promise.allSettled(
        components.toReversed().map((component) => component.dispose(deadline)),
      );
      const errors: unknown[] = results.flatMap((result) =>
        result.status === 'rejected' ? [result.reason] : [],
      );
      if (errors.length > 0) {
        throw new AggregateError(errors, 'Could not stop process components');
      }
    })();
    return disposing;
  };
  try {
    options.signal.throwIfAborted();
    if (options.apiEnabled) {
      components.push(await options.startAPI());
      options.signal.throwIfAborted();
    }
    if (options.schedulerEnabled) {
      const scheduler = await options.startScheduler();
      if (scheduler !== null) {
        components.push(scheduler);
      } else if (components.length === 0) {
        throw new SchedulerUnavailableError();
      }
      options.signal.throwIfAborted();
    }
  } catch (error) {
    try {
      // Startup failed, so cleanup should not wait for component work.
      await dispose(AbortSignal.abort());
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Component startup and cleanup failed', {
        // The startup error is the cause; the cleanup error is in `errors`.
        // eslint-disable-next-line preserve-caught-error
        cause: error,
      });
    }
    throw error;
  }
  if (components.length > 0) {
    keepAlive = setInterval(() => {}, MAX_TIMER_MS);
  }
  return { dispose };
}
