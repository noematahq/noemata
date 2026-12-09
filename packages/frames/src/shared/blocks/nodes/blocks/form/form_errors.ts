/**
 * A field key used more than once, or the key `params` used alongside
 * `params.*` fields, whose values the form publishes under `params`.
 */
export class FormKeyConflictError extends Error {
  readonly key: string;

  constructor(key: string) {
    super(
      key === 'params'
        ? 'A form field uses the key "params", which holds the values of the params.* fields. Rename the field.'
        : `Two form fields use the key "${key}". Rename one of them.`,
    );
    this.name = 'FormKeyConflictError';
    this.key = key;
  }

  static is(error: unknown): error is FormKeyConflictError {
    return error instanceof FormKeyConflictError;
  }
}
