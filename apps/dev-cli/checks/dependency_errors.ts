/** Invalid dependency ownership or task-input metadata. */
export class DependencyOwnershipError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DependencyOwnershipError';
  }

  static is(error: unknown): error is DependencyOwnershipError {
    return error instanceof DependencyOwnershipError;
  }
}
