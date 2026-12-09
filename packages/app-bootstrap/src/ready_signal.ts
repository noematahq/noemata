/** Stdout line emitted when a Noemata service is ready to accept callers. */
export const READY_SENTINEL = '[noemata:ready]';

/** Write the readiness sentinel after the service can accept callers. */
export function signalReady(): void {
  process.stdout.write(`${READY_SENTINEL}\n`);
}
