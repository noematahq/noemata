/** A preview was refused because the draft has paths that changed in both the draft and the deployment. */
export class DraftConflictsError extends Error {
  readonly paths: readonly string[];

  constructor(paths: readonly string[]) {
    super(
      `The draft conflicts with the deployment at ${paths.length === 1 ? 'path' : 'paths'} ${paths.join(', ')}. Resolve the conflicts before previewing the publication.`,
    );
    this.name = 'DraftConflictsError';
    this.paths = paths;
  }

  static is(error: unknown): error is DraftConflictsError {
    return error instanceof DraftConflictsError;
  }
}
