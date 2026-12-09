/** A secret reference does not identify a supported workspace file. */
export class SecretPathError extends Error {
  constructor(path: string, options?: ErrorOptions) {
    super(`Invalid secret path "${path}": expected a .secret.json file inside @frames.`, options);
    this.name = 'SecretPathError';
  }

  static is(error: unknown): error is SecretPathError {
    return error instanceof SecretPathError;
  }
}
