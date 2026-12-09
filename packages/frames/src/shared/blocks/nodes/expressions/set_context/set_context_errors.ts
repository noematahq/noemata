/**
 * `@expr/set_context` was used in a position no fold rewrites — a generic
 * operator slot with no downstream pipeline to scope. It is only meaningful
 * as a step of `@expr/pipeline` or of a workflow's `steps`.
 */
export class SetContextOutsideFoldError extends Error {
  constructor() {
    super(
      '@expr/set_context is only meaningful in pipeline or workflow step position — there is no rest-of-pipeline to scope here',
    );
    this.name = 'SetContextOutsideFoldError';
  }

  static is(error: unknown): error is SetContextOutsideFoldError {
    return error instanceof SetContextOutsideFoldError;
  }
}
