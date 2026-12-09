/** A problem that stops an integration package from loading, with the line the user reads. */
export class PackageLoadError extends Error {
  static is(error: unknown): error is PackageLoadError {
    return error instanceof PackageLoadError;
  }
}
