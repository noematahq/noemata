import fsp from 'node:fs/promises';
import { fileExists } from '../binary_install.ts';

/** The CA bundle files of the common Linux distributions. */
const CERTIFICATE_FILES = [
  '/etc/ssl/certs/ca-certificates.crt',
  '/etc/pki/tls/certs/ca-bundle.crt',
  '/etc/ssl/ca-bundle.pem',
  '/etc/pki/tls/cacert.pem',
  '/etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem',
  '/etc/ssl/cert.pem',
];
const CERTIFICATE_DIRECTORY = '/etc/ssl/certs';

/**
 * Whether this is a Linux host without system CA certificates. clickhousectl
 * verifies its HTTPS downloads against the system store, so they fail on a
 * minimal image that lacks the `ca-certificates` package. `SSL_CERT_FILE` and
 * `SSL_CERT_DIR` name a store outside the default locations.
 */
export async function lacksSystemCertificates(): Promise<boolean> {
  if (process.platform !== 'linux' || process.env.SSL_CERT_FILE || process.env.SSL_CERT_DIR) {
    return false;
  }
  const [files, directory] = await Promise.all([
    Promise.all(CERTIFICATE_FILES.map(fileExists)),
    fsp.readdir(CERTIFICATE_DIRECTORY).catch(() => []),
  ]);
  return !files.some(Boolean) && directory.length === 0;
}
