import { asyncExitHook } from 'exit-hook';

/**
 * Register an async function to run during graceful process shutdown.
 * Uses `exit-hook` under the hood to handle SIGTERM/SIGINT.
 */
export function onShutdown(fn: () => Promise<void>, options?: { wait?: number }): void {
  asyncExitHook(fn, { wait: options?.wait ?? 10_000 });
}
