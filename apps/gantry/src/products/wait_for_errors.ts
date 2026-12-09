/** Raised when a URL does not return an accepted status within its timeout. */
export class WaitForTimeoutError extends Error {
  readonly code = 'wait_for_timeout';
  readonly url: string;

  constructor(options: { url: string; timeoutMs: number; lastStatus: number | null }) {
    super(
      `Timed out after ${options.timeoutMs}ms waiting for ${options.url} ` +
        `(last status: ${options.lastStatus ?? 'no response'}).`,
    );
    this.name = 'WaitForTimeoutError';
    this.url = options.url;
  }

  static is(err: unknown): err is WaitForTimeoutError {
    return err instanceof WaitForTimeoutError;
  }
}
