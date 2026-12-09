/** Invalid use of a shared arena: bad sizes, a double free, or a released lease. */
export class SharedArenaError extends Error {
  override readonly name = 'SharedArenaError';

  static is(error: unknown): error is SharedArenaError {
    return error instanceof SharedArenaError;
  }
}

/** A read through an arena reference whose block was freed before or during the read. */
export class ArenaStaleReadError extends Error {
  override readonly name = 'ArenaStaleReadError';

  static is(error: unknown): error is ArenaStaleReadError {
    return error instanceof ArenaStaleReadError;
  }
}
