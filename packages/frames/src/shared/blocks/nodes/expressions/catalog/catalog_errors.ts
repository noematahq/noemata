/** A catalog expression ran on a host that supplies no workspace catalogs. */
export class CatalogUnavailableError extends Error {
  constructor(expression: string) {
    super(`${expression} requires a workspace catalog`);
    this.name = 'CatalogUnavailableError';
  }

  static is(error: unknown): error is CatalogUnavailableError {
    return error instanceof this;
  }
}
