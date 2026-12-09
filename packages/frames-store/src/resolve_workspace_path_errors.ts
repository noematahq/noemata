/**
 * An authored workspace path that cannot be resolved: it starts with `/` or
 * leaves the workspace. Extends `TypeError`, which callers caught before this
 * class existed.
 */
export class WorkspacePathError extends TypeError {
  readonly path: string;

  constructor(path: string, reason: string) {
    super(`Workspace path "${path}" ${reason}.`);
    this.name = 'WorkspacePathError';
    this.path = path;
  }

  static is(value: unknown): value is WorkspacePathError {
    return value instanceof WorkspacePathError;
  }
}
