/** An area identifier is malformed or duplicated within a store. */
export class InvalidFileStoreAreaIDError extends Error {
  constructor(id: string, reason: string) {
    super(`Invalid file-store area ID ${JSON.stringify(id)}: ${reason}`);
    this.name = 'InvalidFileStoreAreaIDError';
  }

  static is(error: unknown): error is InvalidFileStoreAreaIDError {
    return error instanceof InvalidFileStoreAreaIDError;
  }
}
