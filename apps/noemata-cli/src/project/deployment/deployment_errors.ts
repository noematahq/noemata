/** The store's schema was applied by a newer noemata than this one, which must not run against it. */
export class SchemaNewerThanBinaryError extends Error {
  readonly applied: number;
  constructor(applied: number) {
    super(
      `The file store schema is at version ${applied}, newer than this version of noemata writes; upgrade noemata before initializing the deployment.`,
    );
    this.name = 'SchemaNewerThanBinaryError';
    this.applied = applied;
  }
  static is(error: unknown): error is SchemaNewerThanBinaryError {
    return error instanceof SchemaNewerThanBinaryError;
  }
}
