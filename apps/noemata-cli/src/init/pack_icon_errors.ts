/** An integration's `icon` names a file that its frame pack does not ship. */
export class PackIconFileMissingError extends Error {
  readonly integrationId: string;
  /** The icon file's path relative to the pack directory. */
  readonly file: string;

  constructor(integrationId: string, file: string) {
    super(
      `Integration "${integrationId}" declares the icon file "${file}", which its frame pack does not contain.`,
    );
    this.name = 'PackIconFileMissingError';
    this.integrationId = integrationId;
    this.file = file;
  }

  static is(error: unknown): error is PackIconFileMissingError {
    return error instanceof PackIconFileMissingError;
  }
}
