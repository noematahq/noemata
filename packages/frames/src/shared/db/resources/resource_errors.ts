/** A declared resource the database's driver cannot install, with the driver's reason. */
export class UnsupportedResourceError extends Error {
  readonly resource: string;

  constructor(resource: string, reason: string) {
    super(`Resource "${resource}" cannot be installed: ${reason}`);
    this.name = 'UnsupportedResourceError';
    this.resource = resource;
  }

  static is(error: unknown): error is UnsupportedResourceError {
    return error instanceof UnsupportedResourceError;
  }
}
