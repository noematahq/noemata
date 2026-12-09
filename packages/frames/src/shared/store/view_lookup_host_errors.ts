/**
 * A lookup resolved a view whose view node a store update had retired, and
 * its resolver returned the same view node again. A lookup that keeps its
 * resolutions for a whole command cannot read the files of the update.
 */
export class LookupViewRetiredError extends Error {
  constructor(frame: string) {
    super(`The view of the frame "${frame}" changed during the lookup.`);
    this.name = 'LookupViewRetiredError';
  }

  static is(error: unknown): error is LookupViewRetiredError {
    return error instanceof LookupViewRetiredError;
  }
}
