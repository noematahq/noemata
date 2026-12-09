import fsp from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { X509Certificate } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureGeneratedCertificate, isCertificateCacheValid, isToolAvailable } from './tls.ts';

/** OID for `id-kp-serverAuth` — required by Apple's TLS policy on a leaf cert. */
const SERVER_AUTH_EKU = '1.3.6.1.5.5.7.3.1';
/** Apple/Chrome reject TLS server certs valid for more than this many days. */
const MAX_VALIDITY_DAYS = 398;

describe('isCertificateCacheValid', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'tls-cache-'));
  });

  afterEach(async () => {
    await fsp.rm(dir, { recursive: true, force: true });
  });

  async function writeCache(opts: { cert?: boolean; key?: boolean; backend?: string }) {
    if (opts.cert ?? true) {
      await fsp.writeFile(path.join(dir, 'cert.pem'), 'cert');
    }
    if (opts.key ?? true) {
      await fsp.writeFile(path.join(dir, 'key.pem'), 'key');
    }
    if (opts.backend !== undefined) {
      await fsp.writeFile(path.join(dir, 'backend'), opts.backend);
    }
  }

  it('is valid when cert, key, and a matching cache tag are present', async () => {
    await writeCache({ backend: 'self-signed@2' });
    expect(isCertificateCacheValid(dir, 'self-signed')).toBe(true);
  });

  it('is invalid when the backend tag differs (the self-signed → mkcert switch)', async () => {
    await writeCache({ backend: 'self-signed@2' });
    expect(isCertificateCacheValid(dir, 'mkcert')).toBe(false);
  });

  it('is invalid for a superseded self-signed cert format (pre-v2 tag forces regen)', async () => {
    // A cache from the old, macOS-rejected generator is tagged the bare
    // `self-signed`; it must be treated as stale so the compliant cert regens.
    await writeCache({ backend: 'self-signed' });
    expect(isCertificateCacheValid(dir, 'self-signed')).toBe(false);
  });

  it('is invalid for an untagged legacy cache (pre-dating the backend tag)', async () => {
    await writeCache({});
    expect(isCertificateCacheValid(dir, 'self-signed')).toBe(false);
  });

  it('is invalid when the key is missing', async () => {
    await writeCache({ key: false, backend: 'self-signed@2' });
    expect(isCertificateCacheValid(dir, 'self-signed')).toBe(false);
  });

  it('is invalid on an empty cache dir', () => {
    expect(isCertificateCacheValid(dir, 'self-signed')).toBe(false);
  });
});

describe('self-signed certificate', () => {
  const hasOpenssl = isToolAvailable('openssl', ['version']);
  let dir: string;

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'tls-selfsigned-'));
  });

  afterEach(async () => {
    await fsp.rm(dir, { recursive: true, force: true });
  });

  // The extensions/validity asserted here are exactly what make macOS
  // Chrome/Safari offer the overridable "Proceed to localhost" bypass instead
  // of a hard `ERR_CERT_INVALID`. Skipped where openssl isn't installed.
  it.skipIf(!hasOpenssl)('meets the macOS TLS server-cert requirements', () => {
    const { cert_path } = ensureGeneratedCertificate({ cacheDir: dir, backend: 'self-signed' });
    const cert = new X509Certificate(readFileSync(cert_path));

    expect(cert.ca).toBe(false);
    expect(cert.keyUsage).toContain(SERVER_AUTH_EKU);
    expect(cert.subjectAltName).toContain('DNS:localhost');

    const from = cert.validFromDate ?? new Date(cert.validFrom);
    const to = cert.validToDate ?? new Date(cert.validTo);
    const days = (to.getTime() - from.getTime()) / 86_400_000;
    expect(days).toBeLessThanOrEqual(MAX_VALIDITY_DAYS);
  });
});
