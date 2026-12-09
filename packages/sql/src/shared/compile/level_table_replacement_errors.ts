/**
 * Thrown when `CompileOptions.levelTable` replaces a level's table without a
 * name for an aggregate call that the level writes itself.
 */
export class UnmappedInlineAggregateError extends Error {
  /** The alias of the level's sole table. */
  readonly alias: string;
  /** The structural key of the aggregate call without a name. */
  readonly key: string;

  constructor(alias: string, key: string) {
    super(
      `The replacement of the table "${alias}" names no aggregate scalar for the aggregate ` +
        `call with the structural key ${key}, which the level writes itself.`,
    );
    this.name = 'UnmappedInlineAggregateError';
    this.alias = alias;
    this.key = key;
  }

  static is(value: unknown): value is UnmappedInlineAggregateError {
    return value instanceof UnmappedInlineAggregateError;
  }
}
