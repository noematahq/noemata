/** No Chrome to drive, and none was installed (declined, or non-interactive). */
export class ChromeNotFoundError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ChromeNotFoundError';
  }

  static is(error: unknown): error is ChromeNotFoundError {
    return error instanceof ChromeNotFoundError;
  }
}

/** A CDP command came back with an error, or the connection dropped mid-command. */
export class CDPError extends Error {
  /** The CDP method that failed, for a message that names what we asked for. */
  readonly method: string;

  constructor(method: string, message: string, options?: { cause?: unknown }) {
    super(`${method} failed: ${message}`, options);
    this.name = 'CDPError';
    this.method = method;
  }

  static is(error: unknown): error is CDPError {
    return error instanceof CDPError;
  }
}

/** The render surface never reported a final DOM inside the caller's budget. */
export class RenderTimeoutError extends Error {
  /** The last state the page published, which says how far it got. */
  readonly lastState: string | null;

  constructor(timeoutMs: number, lastState: string | null) {
    super(
      `The frame did not finish rendering within ${timeoutMs}ms (last reported state: ${lastState ?? 'none'}).`,
    );
    this.name = 'RenderTimeoutError';
    this.lastState = lastState;
  }

  static is(error: unknown): error is RenderTimeoutError {
    return error instanceof RenderTimeoutError;
  }
}

/** The render surface reported that the route does not render. */
export class RenderFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RenderFailedError';
  }

  static is(error: unknown): error is RenderFailedError {
    return error instanceof RenderFailedError;
  }
}

/** The server this command started did not come up. */
export class ServerStartFailedError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ServerStartFailedError';
  }

  static is(error: unknown): error is ServerStartFailedError {
    return error instanceof ServerStartFailedError;
  }
}
