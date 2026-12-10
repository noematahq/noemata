/** The ClickHouse install failed on a Linux host that has no system CA certificates. */
export class MissingSystemCertificatesError extends Error {
  constructor(options: { cause: unknown }) {
    super(
      'clickhousectl could not download ClickHouse, and this host has no system CA certificates, which clickhousectl needs to verify HTTPS downloads. Install the `ca-certificates` package and run the command again.',
      options,
    );
    this.name = 'MissingSystemCertificatesError';
  }

  static is(error: unknown): error is MissingSystemCertificatesError {
    return error instanceof MissingSystemCertificatesError;
  }
}
