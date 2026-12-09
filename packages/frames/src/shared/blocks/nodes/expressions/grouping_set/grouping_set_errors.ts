/**
 * Thrown when the source table of `@expr/grouping_set` has no column with the
 * name the reader's `grouping` option gives. Either the grouping-sets query
 * does not project `{ "grouping": {} }`, or it projects the label under
 * another name.
 */
export class GroupingLabelMissingError extends Error {
  readonly column: string;
  readonly columns: readonly string[];

  constructor(column: string, columns: readonly string[]) {
    super(
      `\`@expr/grouping_set\` reads the grouping label from the column \`${column}\`, and the source table has no such column. ` +
        `Project \`{ "grouping": {} }\` as \`${column}\` in the grouping-sets query, or set the reader's \`grouping\` option to the column that holds the label. ` +
        `The table has ${columns.length === 0 ? 'no columns' : `the columns ${columns.join(', ')}`}.`,
    );
    this.name = 'GroupingLabelMissingError';
    this.column = column;
    this.columns = columns;
  }

  static is(value: unknown): value is GroupingLabelMissingError {
    return value instanceof GroupingLabelMissingError;
  }
}
