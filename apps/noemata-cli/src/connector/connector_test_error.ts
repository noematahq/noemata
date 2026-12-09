/** Diagnostic safe to print without request, response, or credential values. */
export class ConnectorTestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConnectorTestError';
  }

  static is(error: unknown): error is ConnectorTestError {
    return error instanceof ConnectorTestError;
  }
}
