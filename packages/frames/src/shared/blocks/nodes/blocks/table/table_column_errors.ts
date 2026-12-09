/**
 * Two authored columns compute different SQL under the same output alias, so
 * the table cannot project both. Set a distinct `id` on one of them.
 */
export class TableColumnAliasConflictError extends Error {
  constructor(alias: string, first: string, second: string) {
    super(
      `Table column alias "${alias}" is computed twice, as \`${first}\` and \`${second}\`; set a distinct \`id\` on one of the columns.`,
    );
    this.name = 'TableColumnAliasConflictError';
  }

  static is(error: unknown): error is TableColumnAliasConflictError {
    return error instanceof TableColumnAliasConflictError;
  }
}
