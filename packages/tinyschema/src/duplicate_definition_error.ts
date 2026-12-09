/** Different definitions claim the same exported name in one document. */
export class DuplicateDefinitionError extends Error {
  constructor(name: string, documentId: string) {
    super(
      `Duplicate owned definition "${name}" in ${documentId}. Use ts.def for helpers local to a generic application.`,
    );
    this.name = 'DuplicateDefinitionError';
  }

  static is(error: unknown): error is DuplicateDefinitionError {
    return error instanceof DuplicateDefinitionError;
  }
}
