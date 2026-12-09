/** A downloaded archive whose SHA-256 digest differs from the published one. */
export class ChecksumMismatchError extends Error {
  readonly url: string;
  readonly expected: string;
  readonly actual: string;

  constructor(url: string, expected: string, actual: string) {
    super(
      `The download from ${url} has SHA-256 ${actual}, but the published checksum is ${expected}. ` +
        'Nothing was installed. Retry the command; if the mismatch persists, report it to the upstream project.',
    );
    this.name = 'ChecksumMismatchError';
    this.url = url;
    this.expected = expected;
    this.actual = actual;
  }

  static is(error: unknown): error is ChecksumMismatchError {
    return error instanceof ChecksumMismatchError;
  }
}

/** A release that publishes no checksum for the archive to download. */
export class MissingChecksumError extends Error {
  readonly fileName: string;

  constructor(fileName: string, checked: readonly string[]) {
    super(
      `The release publishes no SHA-256 checksum for ${fileName} (checked ${checked.join(', ')}), ` +
        'so it was not installed. Pin a version whose release publishes checksums.',
    );
    this.name = 'MissingChecksumError';
    this.fileName = fileName;
  }

  static is(error: unknown): error is MissingChecksumError {
    return error instanceof MissingChecksumError;
  }
}
