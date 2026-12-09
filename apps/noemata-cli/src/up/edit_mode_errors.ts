/** Thrown when `noemata compose up --edit` runs for a project whose deployment is not in the file store. */
export class EditModeRequiresRemoteError extends Error {
  constructor() {
    super(
      '`--edit` makes the project directory the draft of an fs.remote deployment, and this project is not fs.remote. ' +
        'Its draft is already on disk.',
    );
    this.name = 'EditModeRequiresRemoteError';
  }

  static is(error: unknown): error is EditModeRequiresRemoteError {
    return error instanceof EditModeRequiresRemoteError;
  }
}
