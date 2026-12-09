/**
 * A release or a count read a mark of another table, or a mark that is not
 * the latest mark of the process. A later mark stamps the nodes it visits
 * again, so the earlier mark no longer tells which nodes it visited.
 */
export class StaleInternedMarkError extends Error {
  override readonly name = 'StaleInternedMarkError';

  constructor() {
    super('An interning table releases with a mark of this table that is the latest mark.');
  }

  static is(error: unknown): error is StaleInternedMarkError {
    return error instanceof StaleInternedMarkError;
  }
}
