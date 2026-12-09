/** A lease was requested on a cache entry that its node host had retired. */
export class NodeHostEntryRetiredError extends Error {
  constructor() {
    super('A retired cache entry of a node host grants no lease.');
    this.name = 'NodeHostEntryRetiredError';
  }

  static is(error: unknown): error is NodeHostEntryRetiredError {
    return error instanceof NodeHostEntryRetiredError;
  }
}
