/**
 * Retried work threw the same `BlockSuspendSignal` it waited for. The caller
 * reports this error instead of repeating the retry without progress.
 */
export class SuspensionStalledError extends Error {
  constructor() {
    super('The source suspended again with the suspension it already waited for');
    this.name = 'SuspensionStalledError';
  }

  static is(value: unknown): value is SuspensionStalledError {
    return value instanceof SuspensionStalledError;
  }
}

/**
 * An expression suspended outside a render cycle with a `BlockSuspendSignal`
 * that has no promise or `retry$` to trigger a retry.
 */
export class SuspensionWithoutRetryError extends Error {
  readonly type: string;

  constructor(type: string) {
    super(`"${type}" suspended after its module loaded, with nothing to wait on before a retry`);
    this.name = 'SuspensionWithoutRetryError';
    this.type = type;
  }

  static is(value: unknown): value is SuspensionWithoutRetryError {
    return value instanceof SuspensionWithoutRetryError;
  }
}
