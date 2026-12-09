/**
 * Thrown when a `@block/stat` names a column its table doesn't carry — the
 * block's `value`, or its `series.value`/`series.x`. User-actionable: either
 * the name is a typo or `from` points at the wrong table.
 *
 * A named column that is missing always throws; an *inferred* one (no `value`
 * to go on, so the sole non-system column is used) is allowed to be absent and
 * simply yields no sparkline, because inference has no name to be wrong about.
 */
export class StatColumnMissingError extends Error {
  readonly column: string;
  readonly available: readonly string[];

  constructor(slot: string, column: string, available: readonly string[]) {
    super(
      `@block/stat: \`${slot}\` names the column "${column}", which its table does not carry ` +
        `(available: ${available.length > 0 ? available.join(', ') : 'none'})`,
    );
    this.name = 'StatColumnMissingError';
    this.column = column;
    this.available = available;
  }

  static is(value: unknown): value is StatColumnMissingError {
    return value instanceof StatColumnMissingError;
  }
}
