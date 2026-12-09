/** A shared definition cannot depend on machine-local configuration. */
export class LocalDependencyError extends Error {
  constructor(target: string, source?: string) {
    super(LocalDependencyError.describe(target, source));
    this.name = 'LocalDependencyError';
  }

  static describe(target: string, source?: string): string {
    return `Shared definition${source ? ` "${source}"` : ''} references machine-local dependency "${target}"`;
  }

  static is(error: unknown): error is LocalDependencyError {
    return error instanceof LocalDependencyError;
  }
}
