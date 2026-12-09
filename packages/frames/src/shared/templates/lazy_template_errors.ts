/** No template file exists at the path a `@block/use_lazy` or `@expr/use_lazy` ref names. */
export class TemplateFileNotFoundError extends Error {
  readonly fileId: string;

  constructor(fileId: string) {
    super(`No template file at "${fileId}".`);
    this.name = 'TemplateFileNotFoundError';
    this.fileId = fileId;
  }

  static is(error: unknown): error is TemplateFileNotFoundError {
    return error instanceof TemplateFileNotFoundError;
  }
}

/** A `@block/use_lazy` or `@expr/use_lazy` rendered inside a workflow run. */
export class LazyTemplateInWorkflowRunError extends Error {
  readonly ref: string;

  constructor(ref: string) {
    super(
      `Template "${ref}" uses a lazy template, which a workflow run cannot load. Use @block/use or @expr/use.`,
    );
    this.name = 'LazyTemplateInWorkflowRunError';
    this.ref = ref;
  }

  static is(error: unknown): error is LazyTemplateInWorkflowRunError {
    return error instanceof LazyTemplateInWorkflowRunError;
  }
}

/**
 * A template ref names a file whose templates are not in the registry. For
 * `@block/use` and `@expr/use`, the file is outside the template closure of the
 * rendered document. For the lazy variants, the host cannot load template files.
 */
export class TemplateNotLoadedError extends Error {
  readonly ref: string;

  constructor(ref: string, lazy: boolean) {
    super(
      lazy
        ? `Template "${ref}" is not loaded, and this host cannot load template files.`
        : `Template "${ref}" is not loaded on this page. Use @block/use_lazy or @expr/use_lazy to load a template that the page does not reference, such as one in a workflow guide.`,
    );
    this.name = 'TemplateNotLoadedError';
    this.ref = ref;
  }

  static is(error: unknown): error is TemplateNotLoadedError {
    return error instanceof TemplateNotLoadedError;
  }
}
