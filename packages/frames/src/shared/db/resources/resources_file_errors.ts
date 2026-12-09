/** A resources file found in a local directory. */
export class LocalResourcesFileError extends Error {
  readonly path: string;

  constructor(path: string) {
    super(`Resources file "${path}" is in a local directory and cannot declare database objects.`);
    this.name = 'LocalResourcesFileError';
    this.path = path;
  }

  static is(error: unknown): error is LocalResourcesFileError {
    return error instanceof LocalResourcesFileError;
  }
}

/** A resources file with no frame view or with an unbound host route parameter. */
export class ResourcesFileHostError extends Error {
  readonly path: string;

  constructor(path: string, reason: string) {
    super(`Resources file "${path}" cannot resolve its table aliases: ${reason}`);
    this.name = 'ResourcesFileHostError';
    this.path = path;
  }

  static is(error: unknown): error is ResourcesFileHostError {
    return error instanceof ResourcesFileHostError;
  }
}
