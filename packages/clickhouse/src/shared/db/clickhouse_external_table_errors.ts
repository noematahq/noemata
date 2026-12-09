/**
 * An Arrow type in a table bound for ClickHouse has no ClickHouse
 * equivalent. Carries the dotted field path so a leaf buried inside a
 * nested column can be located — the type id alone is unactionable once
 * the mapping recurses.
 */
export class UnsupportedArrowTypeError extends Error {
  readonly path: string;
  readonly typeId: number;

  constructor(path: string, typeId: number, detail?: string) {
    super(
      `Unsupported Arrow type for ClickHouse external table at "${path}": typeId=${typeId}` +
        (detail ? `. ${detail}` : ''),
    );
    this.name = 'UnsupportedArrowTypeError';
    this.path = path;
    this.typeId = typeId;
  }

  static is(error: unknown): error is UnsupportedArrowTypeError {
    return error instanceof this;
  }
}

/**
 * An Arrow schema that maps to a ClickHouse type on paper but that
 * ClickHouse will refuse at read time — a duplicate or reserved tuple
 * element name, a nullable map key, an unnameable field.
 *
 * These are caught here rather than left to the server because the
 * server-side failures are opaque (a character offset into a generated
 * structure string) or, worse, silent: ClickHouse matches tuple elements
 * to Arrow struct children by name and fills a non-matching element with
 * nulls instead of reporting it.
 */
export class InvalidExternalTableFieldError extends Error {
  readonly path: string;

  constructor(path: string, reason: string) {
    super(`Cannot send field "${path}" to ClickHouse as an external table: ${reason}`);
    this.name = 'InvalidExternalTableFieldError';
    this.path = path;
  }

  static is(error: unknown): error is InvalidExternalTableFieldError {
    return error instanceof this;
  }
}
