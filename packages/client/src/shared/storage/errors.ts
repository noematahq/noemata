export type DBTableErrorCode = 'document_not_found' | 'not_initialized' | 'unknown';

export interface DBTableErrorOptions {
  code: DBTableErrorCode;
  table: string;
  /** Optional database-specific identifier for debugging. */
  id?: string;
  /**
   * Optional key values used to locate the document.
   */
  keys?: Record<string, unknown>;
}

export class DBStorageTableError extends Error {
  readonly code: DBTableErrorCode;
  readonly table: string;
  readonly id?: string;
  readonly keys?: Record<string, unknown>;

  constructor(options: DBTableErrorOptions, errOptions?: ErrorOptions) {
    super(DBStorageTableError.buildMessage(options), errOptions);
    this.name = 'DBTableError';
    this.code = options.code;
    this.table = options.table;
    this.id = options.id;
    this.keys = options.keys;
  }

  private static buildMessage(options: DBTableErrorOptions): string {
    switch (options.code) {
      case 'document_not_found':
        return `Document not found in ${options.table}.`;
      case 'not_initialized':
        return `The table ${options.table} does not exist; run \`noemata config\` to create it.`;
      case 'unknown':
        return `Table operation failed for ${options.table}.`;
    }
  }
}
