/**
 * Thrown when a rollup read that the match accepted refuses the target
 * columns of the names it reads, which a match never lets through.
 */
export class RollupColumnsRefusedError extends Error {
  constructor(reason: string) {
    super(`A matched rollup read refuses its columns: ${reason}`);
    this.name = 'RollupColumnsRefusedError';
  }

  static is(error: unknown): error is RollupColumnsRefusedError {
    return error instanceof RollupColumnsRefusedError;
  }
}
