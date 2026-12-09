/**
 * Thrown when a dialect reads the authored lowerings that a node keeps for
 * another dialect. A node keeps them for one dialect.
 */
export class KeptByOtherDialectError extends Error {
  constructor(kept: string, dialect: string) {
    super(`The ${dialect} dialect cannot read what a node keeps for the ${kept} dialect.`);
    this.name = 'KeptByOtherDialectError';
  }

  static is(error: unknown): error is KeptByOtherDialectError {
    return error instanceof KeptByOtherDialectError;
  }
}
