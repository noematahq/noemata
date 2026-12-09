/**
 * Raised when a Lighthouse audit completes but reports a `runtimeError` — the
 * page failed to load or never painted, so every metric is `null`. Without
 * this the run would be summarized as a successful load with no numbers.
 */
export class LighthouseRunError extends Error {
  readonly code: string;
  readonly url: string;

  constructor(options: { code: string; detail: string; url: string }) {
    super(`Lighthouse could not measure ${options.url}: ${options.detail} (${options.code})`);
    this.name = 'LighthouseRunError';
    this.code = options.code;
    this.url = options.url;
  }

  static is(err: unknown): err is LighthouseRunError {
    return err instanceof LighthouseRunError;
  }
}
