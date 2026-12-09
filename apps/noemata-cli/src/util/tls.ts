import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import path from 'node:path';
import { TLSToolingNotFoundError } from './tls_errors.ts';

/** Which tool generates a certificate (and the trust it carries). */
export type GeneratedCertificateBackend = 'mkcert' | 'self-signed';

/**
 * Token written to the cache's `backend` file, identifying the backend *and*
 * the cert format it produced. A cache hit requires an exact match, so bumping
 * a backend's suffix invalidates every cert an older generator produced and
 * forces a one-time regeneration. `self-signed@2` retires the pre-v2
 * self-signed certs that Chrome/Safari on macOS reject outright (no
 * `serverAuth` EKU, 825-day validity, `CA:TRUE`).
 */
const CACHE_TAG: Record<GeneratedCertificateBackend, string> = {
  mkcert: 'mkcert',
  'self-signed': 'self-signed@2',
};

export interface EnsureGeneratedCertificateOptions {
  /**
   * Directory under which the generated cert/key pair is cached. Must be
   * gitignored — callers pass a path under the project's local-state dir.
   */
  cacheDir: string;
  backend: GeneratedCertificateBackend;
  /** Hostnames / IPs to cover beyond the localhost loopback set. */
  hosts?: string[];
}

/**
 * Generate (when missing) and cache a TLS certificate covering the loopback
 * set plus any extra {@link EnsureGeneratedCertificateOptions.hosts}, returning
 * its paths. `mkcert` produces a locally-trusted cert (run `mkcert -install`
 * once so browsers and `--use-system-ca` Node processes accept it);
 * `self-signed` uses openssl and is untrusted. Only invokes tooling when the
 * cache is empty or was produced by a different backend.
 *
 * The cached pair is tagged with the {@link CACHE_TAG} of the backend that
 * produced it (a sibling `backend` file). A cache hit requires both the cert/key
 * to exist *and* the tag to match — so switching `app.local.tls` (e.g. upgrading
 * `self-signed` → `mkcert`) or bumping a backend's cert format regenerates
 * rather than silently serving the stale cert, and reports `generated: true` so
 * callers re-run CA trust.
 *
 * @throws {TLSToolingNotFoundError} when the chosen backend's tool is absent.
 */
export function ensureGeneratedCertificate({
  cacheDir,
  backend,
  hosts = [],
}: EnsureGeneratedCertificateOptions): { cert_path: string; key_path: string; generated: boolean } {
  const cert_path = path.join(cacheDir, 'cert.pem');
  const key_path = path.join(cacheDir, 'key.pem');

  if (isCertificateCacheValid(cacheDir, backend)) {
    return { cert_path, key_path, generated: false };
  }

  mkdirSync(cacheDir, { recursive: true });
  const names = [...new Set(['localhost', '127.0.0.1', '::1', ...hosts])];
  if (backend === 'mkcert') {
    if (!isToolAvailable('mkcert', ['-CAROOT'])) {
      throw new TLSToolingNotFoundError({ tool: 'mkcert' });
    }
    execFileSync('mkcert', ['-cert-file', cert_path, '-key-file', key_path, ...names], {
      stdio: 'ignore',
    });
  } else {
    if (!isToolAvailable('openssl', ['version'])) {
      throw new TLSToolingNotFoundError({ tool: 'openssl' });
    }
    generateSelfSigned({ cert_path, key_path, names });
  }

  writeFileSync(path.join(cacheDir, 'backend'), CACHE_TAG[backend]);

  return { cert_path, key_path, generated: true };
}

/**
 * Whether {@link cacheDir} already holds a usable cert/key pair for
 * {@link backend}. Requires both files *and* a `backend` tag equal to the
 * current {@link CACHE_TAG} — an untagged cache (pre-dating the tag), one from a
 * different backend (the self-signed → mkcert switch), or one from a superseded
 * cert format is treated as invalid, forcing regeneration.
 */
export function isCertificateCacheValid(
  cacheDir: string,
  backend: GeneratedCertificateBackend,
): boolean {
  const cert_path = path.join(cacheDir, 'cert.pem');
  const key_path = path.join(cacheDir, 'key.pem');
  return (
    existsSync(cert_path) && existsSync(key_path) && readCacheTag(cacheDir) === CACHE_TAG[backend]
  );
}

/** The raw cache tag a cached cert was written with, or `undefined` if untagged. */
function readCacheTag(cacheDir: string): string | undefined {
  const backendPath = path.join(cacheDir, 'backend');
  if (!existsSync(backendPath)) {
    return undefined;
  }
  return readFileSync(backendPath, 'utf-8').trim();
}

/** Whether `command` runs successfully with `probeArgs` (i.e. is on the PATH). */
export function isToolAvailable(command: string, probeArgs: string[]): boolean {
  try {
    execFileSync(command, probeArgs, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Ensure mkcert's local root CA is installed in the OS (and NSS) trust store by
 * running `mkcert -install`. It's idempotent: it creates the CA if needed and
 * installs it only when not already trusted, printing either "The local CA is
 * now installed…" or "…is already installed… 👍". mkcert exposes no read-only
 * check, so running `-install` is the canonical way to both ensure and report
 * trust. Needs admin/keychain auth, so it inherits stdio (the auth prompt and
 * mkcert's status reach the user). Returns `false` if it fails (e.g. auth
 * declined) — callers treat that as non-fatal (the cert is still usable, just
 * not browser-trusted).
 */
export function ensureMkcertTrusted(): boolean {
  try {
    execFileSync('mkcert', ['-install'], { stdio: 'inherit' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Days the self-signed cert is valid. Apple platforms (and Chrome on macOS,
 * which defers to the system verifier) reject TLS server certs valid for more
 * than 398 days — and that rejection is *non-overridable*, so the browser
 * offers no "proceed anyway". Stay just under the limit.
 */
const SELF_SIGNED_VALIDITY_DAYS = 397;

function generateSelfSigned({
  cert_path,
  key_path,
  names,
}: {
  cert_path: string;
  key_path: string;
  names: string[];
}): void {
  const san = names.map((name) => `${isIP(name) ? 'IP' : 'DNS'}:${name}`).join(',');
  // The `basicConstraints`/`keyUsage`/`extendedKeyUsage` extensions are what let
  // Chrome/Safari on macOS present the normal, *overridable* "Proceed to
  // localhost (unsafe)" interstitial instead of a hard `ERR_CERT_INVALID`.
  // Apple's TLS policy requires a leaf server cert to carry `serverAuth` EKU and
  // not claim to be a CA; without them the system verifier rejects it outright
  // (with no bypass). SAN is required too — CN alone is ignored.
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key_path,
      '-out',
      cert_path,
      '-days',
      String(SELF_SIGNED_VALIDITY_DAYS),
      '-subj',
      '/CN=localhost',
      '-addext',
      `subjectAltName=${san}`,
      '-addext',
      'basicConstraints=critical,CA:FALSE',
      '-addext',
      'keyUsage=critical,digitalSignature,keyEncipherment',
      '-addext',
      'extendedKeyUsage=serverAuth',
    ],
    { stdio: 'ignore' },
  );
}
