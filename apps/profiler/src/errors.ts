export class InspectorAttachError extends Error {
  readonly port: number;

  constructor(port: number, options?: { cause?: unknown }) {
    super(`Failed to attach to inspector on 127.0.0.1:${port}`, options);
    this.name = 'InspectorAttachError';
    this.port = port;
  }

  static is(value: unknown): value is InspectorAttachError {
    return value instanceof InspectorAttachError;
  }
}

export class InspectorBusyError extends Error {
  readonly port: number;

  constructor(port: number, options?: { cause?: unknown }) {
    super(
      `Inspector port ${port} is already in use. Close the conflicting inspector or pass --inspector-port=<n>.`,
      options,
    );
    this.name = 'InspectorBusyError';
    this.port = port;
  }

  static is(value: unknown): value is InspectorBusyError {
    return value instanceof InspectorBusyError;
  }
}

export class ProcessNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProcessNotFoundError';
  }

  static is(value: unknown): value is ProcessNotFoundError {
    return value instanceof ProcessNotFoundError;
  }
}

export class SpawnFailedError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'SpawnFailedError';
  }

  static is(value: unknown): value is SpawnFailedError {
    return value instanceof SpawnFailedError;
  }
}

export class UnsupportedPlatformError extends Error {
  readonly platform: string;

  constructor(platform: string, feature: string) {
    super(`${feature} is not supported on ${platform}`);
    this.name = 'UnsupportedPlatformError';
    this.platform = platform;
  }

  static is(value: unknown): value is UnsupportedPlatformError {
    return value instanceof UnsupportedPlatformError;
  }
}

/**
 * The inspector we connected to belongs to a different PID than the
 * caller asked for. Almost always a leftover socket from a previous
 * attach session (Node keeps the inspector listening across CDP
 * disconnects). The CLI catches this and offers to close it.
 */
export class InspectorConflictError extends Error {
  readonly port: number;
  readonly expectedPid: number;
  readonly actualPid: number;

  constructor(port: number, expectedPid: number, actualPid: number) {
    super(
      `Inspector on port ${port} belongs to pid ${actualPid}, not the requested pid ${expectedPid}.`,
    );
    this.name = 'InspectorConflictError';
    this.port = port;
    this.expectedPid = expectedPid;
    this.actualPid = actualPid;
  }

  static is(value: unknown): value is InspectorConflictError {
    return value instanceof InspectorConflictError;
  }
}

/**
 * Signals that the user cancelled an interactive prompt. Caught at the
 * CLI's top level so the host process can shut down cleanly via the
 * normal `finally` cleanup path rather than `process.exit` from the
 * picker callback.
 */
export class CancelledError extends Error {
  constructor(message: string = 'Cancelled.') {
    super(message);
    this.name = 'CancelledError';
  }

  static is(value: unknown): value is CancelledError {
    return value instanceof CancelledError;
  }
}

/**
 * Signals that the requested input combination was invalid before any
 * setup ran. Used so the orchestrator can validate cheaply before
 * registering timers, listeners, or spawning processes.
 */
export class InvalidProfileOptionsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidProfileOptionsError';
  }

  static is(value: unknown): value is InvalidProfileOptionsError {
    return value instanceof InvalidProfileOptionsError;
  }
}
