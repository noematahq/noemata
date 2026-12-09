/**
 * The file store's database or tables do not exist. `noemata init` applies
 * the schema; the server and the file store client never create tables.
 */
export class FileStoreNotInitializedError extends Error {
  readonly database: string;

  constructor(database: string, options?: { cause?: unknown }) {
    super(
      `The file store in database "${database}" has no tables; run \`noemata init\` to initialize the deployment.`,
      options,
    );
    this.name = 'FileStoreNotInitializedError';
    this.database = database;
  }

  static is(error: unknown): error is FileStoreNotInitializedError {
    return error instanceof FileStoreNotInitializedError;
  }
}
