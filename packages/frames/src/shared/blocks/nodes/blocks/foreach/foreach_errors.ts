/** A row of a keyed `@block/foreach` has no value in the key field. */
export class MissingForeachKeyError extends Error {
  readonly key: string;
  readonly index: number;

  constructor(key: string, index: number) {
    super(`@block/foreach: row ${index} has no value for key "${key}"`);
    this.name = 'MissingForeachKeyError';
    this.key = key;
    this.index = index;
  }

  static is(error: unknown): error is MissingForeachKeyError {
    return error instanceof MissingForeachKeyError;
  }
}

/** Two rows of a keyed `@block/foreach` have the same value in the key field. */
export class DuplicateForeachKeyError extends Error {
  readonly key: string;
  readonly value: string;

  constructor(key: string, value: string) {
    super(`@block/foreach: more than one row has the value "${value}" for key "${key}"`);
    this.name = 'DuplicateForeachKeyError';
    this.key = key;
    this.value = value;
  }

  static is(error: unknown): error is DuplicateForeachKeyError {
    return error instanceof DuplicateForeachKeyError;
  }
}
