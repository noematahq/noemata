/** An entry that failed to resolve or validate during catalog listing. */
export class CatalogEntryError extends Error {
  /** The entry's catalog ref, such as `<path>#<name>`. */
  readonly ref: string;
  /** The entry's key in its file. */
  readonly entry: string;

  constructor(ref: string, entry: string, cause: Error) {
    super(cause.message, { cause });
    this.name = 'CatalogEntryError';
    this.ref = ref;
    this.entry = entry;
  }

  static is(error: unknown): error is CatalogEntryError {
    return error instanceof this;
  }
}
