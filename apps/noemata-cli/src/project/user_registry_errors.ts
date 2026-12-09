/** The per-user project registry exists but is not valid JSON of the expected shape. */
export class InvalidUserRegistryError extends Error {
  constructor(file: string, detail: string, options?: ErrorOptions) {
    super(`Invalid project registry at ${file}: ${detail}`, options);
    this.name = 'InvalidUserRegistryError';
  }

  static is(error: unknown): error is InvalidUserRegistryError {
    return error instanceof InvalidUserRegistryError;
  }
}
