/** A published pack manifest that does not parse as a `PackManifest`. */
export class PackManifestInvalidError extends Error {
  readonly path: string;

  constructor(path: string, reason: string, options?: ErrorOptions) {
    super(`Pack manifest "${path}" is invalid: ${reason}`, options);
    this.name = 'PackManifestInvalidError';
    this.path = path;
  }

  static is(value: unknown): value is PackManifestInvalidError {
    return value instanceof PackManifestInvalidError;
  }
}
