/**
 * The key and value arrays of a `map_from_arrays` instruction differ in
 * length. ClickHouse raises `SIZES_OF_ARRAYS_DONT_MATCH` for the same row, so
 * the statement fails on both paths.
 */
export class InMemoryMapSizeError extends Error {
  constructor(keys: number, values: number) {
    super(
      `Two arguments of function mapFromArrays must have equal sizes: ${keys} keys and ${values} values`,
    );
    this.name = 'InMemoryMapSizeError';
  }

  static is(error: unknown): error is InMemoryMapSizeError {
    return error instanceof InMemoryMapSizeError;
  }
}
