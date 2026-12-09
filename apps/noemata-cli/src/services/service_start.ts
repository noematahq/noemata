import type { ReadinessCheck } from './process/readiness.ts';

export interface ServiceStart {
  command: string[];
  cwd: string;
  env?: Record<string, string>;
  /**
   * Restart policy override. `-1` (default) means unlimited restarts
   * with backoff — appropriate for crash-recovery of long-running
   * servers. `0` means no restarts: the supervisor reports a crash
   * after the first exit and stays halted, letting the user resolve
   * the underlying issue before re-running `noemata compose up`.
   */
  maxRestarts?: number;
  /**
   * How `noemata compose up` knows the service has finished its bootstrap. When
   * present, the parent blocks reporting the service as started until
   * the check passes (or times out).
   *
   * - `{ sentinel: {} }` — the child writes the {@link READY_SENTINEL}
   *   line to stdout. Used for Noemata-authored processes.
   * - `{ probe: fn }` — the parent calls `fn()` on an interval until it
   *   resolves to `true`. Used for foreign binaries (ClickHouse,
   *   the UI dev server).
   */
  readiness?: ReadinessCheck;
}

/**
 * Service can't be supervised on this machine — wrong platform/arch,
 * docker mode requested, external-mode service that we don't manage,
 * etc. Callers skip the service with a warning.
 */
export class ServiceUnsupportedError extends Error {
  readonly isServiceUnsupportedError = true;
  constructor(message: string) {
    super(message);
    this.name = 'ServiceUnsupportedError';
  }
}

export function isServiceUnsupportedError(err: unknown): err is ServiceUnsupportedError {
  return err instanceof ServiceUnsupportedError;
}

/**
 * The project config requires an environment variable (typically a
 * secret in `.env`) but it isn't set in the current environment.
 * Callers print the message and abort instead of letting the service
 * boot in a broken state.
 */
export class MissingEnvError extends Error {
  readonly isMissingEnvError = true;
  readonly variables: string[];
  constructor(variables: string[], hint: string) {
    super(`Missing required environment variable(s): ${variables.join(', ')}. ${hint}`);
    this.name = 'MissingEnvError';
    this.variables = variables;
  }
}

export function isMissingEnvError(err: unknown): err is MissingEnvError {
  return err instanceof MissingEnvError;
}
