/**
 * The storage of a coordinator does not exist: the KeeperMap coordination
 * table or its database. `noemata compose up --yes` creates it; the server and the
 * coordinator never do.
 */
export class CoordinationNotInitializedError extends Error {
  /** The qualified name of the missing table. */
  readonly table: string;

  constructor(table: string, options?: { cause?: unknown }) {
    super(
      `The coordination table "${table}" does not exist; run \`noemata compose up --yes\` to prepare deployment storage.`,
      options,
    );
    this.name = 'CoordinationNotInitializedError';
    this.table = table;
  }

  static is(error: unknown): error is CoordinationNotInitializedError {
    return error instanceof CoordinationNotInitializedError;
  }
}

/**
 * A value write failed after the backend confirmed writes for some keys.
 * Backends that write a call in several statements use this error when a
 * later statement fails and they can report the confirmed keys.
 */
export class CoordinatorPartialWriteError extends Error {
  /** The keys whose write is confirmed. */
  readonly landed: ReadonlySet<string>;

  constructor(landed: ReadonlySet<string>, options: { cause: unknown }) {
    super(`A coordinator write failed after ${landed.size} of its keys were written.`, options);
    this.name = 'CoordinatorPartialWriteError';
    this.landed = landed;
  }

  static is(error: unknown): error is CoordinatorPartialWriteError {
    return error instanceof CoordinatorPartialWriteError;
  }
}
