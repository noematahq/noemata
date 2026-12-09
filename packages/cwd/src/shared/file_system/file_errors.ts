export class FileNotFoundError extends Error {
  constructor(message: string = 'File not found') {
    super(message);
    this.name = 'FileNotFoundError';
  }

  static is(value: unknown): value is FileNotFoundError {
    return value instanceof FileNotFoundError;
  }
}

/**
 * A layer holds a tombstone at the path: the file was deleted there, so the
 * layers below do not decide the path. A `FileNotFoundError` to every reader
 * but the one that merges layers.
 */
export class FileDeletedError extends FileNotFoundError {
  constructor(path: string) {
    super(`${path} (deleted)`);
    this.name = 'FileDeletedError';
  }

  static is(value: unknown): value is FileDeletedError {
    return value instanceof FileDeletedError;
  }
}

export class StaleContentError extends Error {
  readonly path: string;
  readonly expectedHash: string | null;
  readonly actualHash: string | null;

  constructor(path: string, expectedHash: string | null, actualHash: string | null) {
    const expected = expectedHash ?? '(not exists)';
    const actual = actualHash ?? '(not exists)';
    super(`Stale content for "${path}": expected hash ${expected}, actual ${actual}`);
    this.name = 'StaleContentError';
    this.path = path;
    this.expectedHash = expectedHash;
    this.actualHash = actualHash;
  }

  static is(value: unknown): value is StaleContentError {
    return value instanceof StaleContentError;
  }
}

/**
 * The path holds machine-local state (`.data`, env files) or is a dot path
 * (`isUnservedDotPath`), which a working directory served to requests refuses
 * to read, list, or write.
 */
export class UnservedPathError extends Error {
  readonly path: string;

  constructor(path: string) {
    super(`Path "${path}" holds machine-local state or tool config and is not served`);
    this.name = 'UnservedPathError';
    this.path = path;
  }

  static is(error: unknown): error is UnservedPathError {
    return error instanceof UnservedPathError;
  }
}

/** A path that passes through a symbolic link and cannot be served. */
export class SymbolicLinkPathError extends Error {
  readonly path: string;

  constructor(path: string) {
    super(`Path "${path}" passes through a symbolic link and is not served`);
    this.name = 'SymbolicLinkPathError';
    this.path = path;
  }

  static is(error: unknown): error is SymbolicLinkPathError {
    return error instanceof SymbolicLinkPathError;
  }
}

export class PathOutsideWorkingDirectoryError extends Error {
  readonly path: string;

  constructor(path: string) {
    super(`Path "${path}" escapes the working directory`);
    this.name = 'PathOutsideWorkingDirectoryError';
    this.path = path;
  }

  static is(value: unknown): value is PathOutsideWorkingDirectoryError {
    return value instanceof PathOutsideWorkingDirectoryError;
  }
}

/**
 * Text was required but the contents are binary. Readers hit this only when
 * their path set strays into `BINARY_FILE_EXTENSIONS` — text consumers scope
 * their globs to text file types by construction.
 */
export class BinaryContentsError extends Error {
  constructor() {
    super('Expected text contents, got binary');
    this.name = 'BinaryContentsError';
  }

  static is(value: unknown): value is BinaryContentsError {
    return value instanceof BinaryContentsError;
  }
}

/**
 * The contents variant does not match the path's kind — text written to a
 * binary extension or bytes to a text one. The variant is a pure function of
 * the path ({@link import('./file_contents.ts').contentKindForPath}); a
 * mismatch stored as-is would decode into garbage on read.
 */
export class FileContentsKindError extends Error {
  readonly path: string;

  constructor(path: string, expected: 'text' | 'binary') {
    super(
      `"${path}" takes ${expected} contents (${expected === 'text' ? '{ string }' : '{ binary }'}); the path's extension decides`,
    );
    this.name = 'FileContentsKindError';
    this.path = path;
  }

  static is(value: unknown): value is FileContentsKindError {
    return value instanceof FileContentsKindError;
  }
}
