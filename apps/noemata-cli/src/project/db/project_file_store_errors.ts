/**
 * Thrown when the project's `fs` mode has no file store in the database. A
 * `local` project has its deployment on disk and never writes to ClickHouse,
 * and a project without `fs` has no file store.
 */
export class NoFileStoreError extends Error {
  readonly mode: 'local' | 'unset';

  constructor(mode: 'local' | 'unset') {
    super(NoFileStoreError.describe(mode));
    this.name = 'NoFileStoreError';
    this.mode = mode;
  }

  private static describe(mode: 'local' | 'unset'): string {
    switch (mode) {
      case 'local':
        return (
          'This project uses `fs: local` and stores its deployment on disk. It has no file store to fetch from. ' +
          'Use `fs: remote` to publish from and fetch to disk.'
        );
      case 'unset':
        return 'This project has no `fs` setting and has no file store.';
    }
  }

  static is(error: unknown): error is NoFileStoreError {
    return error instanceof NoFileStoreError;
  }
}

/** Whether ClickHouse rejected the credentials or the statement's grants. */
type FileStoreAuthReason = 'invalid_credentials' | 'insufficient_grants';

/** The environment variables of the current user, whose account runs every CLI statement. */
const ACCOUNT_VARIABLES = '`NOEMATA_USERNAME` and `NOEMATA_PASSWORD`';

/** Thrown when ClickHouse rejects credentials or denies a file-store statement. */
export class FileStoreAuthError extends Error {
  readonly reason: FileStoreAuthReason;

  constructor(reason: FileStoreAuthReason, username: string, options?: ErrorOptions) {
    super(FileStoreAuthError.describe(reason, username), options);
    this.name = 'FileStoreAuthError';
    this.reason = reason;
  }

  private static describe(reason: FileStoreAuthReason, username: string): string {
    switch (reason) {
      case 'invalid_credentials':
        return (
          `ClickHouse rejected the credentials for "${username}". ` +
          `Check ${ACCOUNT_VARIABLES} in the project \`.env\`.`
        );
      case 'insufficient_grants':
        return (
          `ClickHouse accepted "${username}" but denied the statement. The account lacks a required ` +
          `grant: SELECT on the file-store tables for reads, and INSERT for publishing. With ` +
          `ClickHouse Keeper coordination, publishing also needs SELECT, INSERT and ALTER UPDATE ` +
          `on the coordination table. Add the grant, or set another account in ` +
          `${ACCOUNT_VARIABLES} in the project \`.env\`.`
        );
    }
  }

  static is(error: unknown): error is FileStoreAuthError {
    return error instanceof FileStoreAuthError;
  }
}
