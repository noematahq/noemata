import * as clack from '@clack/prompts';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import { ensureGeneratedCertificate, ensureMkcertTrusted } from '../../util/tls.ts';
import type { ProjectPaths } from '../../project/project_paths.ts';

/** Whether the local app serves TLS via an mkcert-generated certificate. */
function isMkcertApp(config: ProjectConfig): boolean {
  return config.app != null && 'local' in config.app && config.app.local.tls === 'mkcert';
}

/**
 * Generate the local server's TLS certificate (when missing) per the project's
 * `app.local.tls` choice, so `server.yml`'s `api.server.tls.file` points at a
 * cert that exists. A no-op for `none`/unset or non-local apps. Returns whether
 * a certificate was freshly generated (vs. reused from cache).
 *
 * @throws {TLSToolingNotFoundError} when the chosen backend's tool is absent.
 */
function ensureServerCertificate(paths: ProjectPaths, config: ProjectConfig): boolean {
  if (!config.app || !('local' in config.app)) {
    return false;
  }
  const backend = config.app.local.tls;
  if (backend !== 'mkcert' && backend !== 'self-signed') {
    return false;
  }
  return ensureGeneratedCertificate({ cacheDir: paths.tls.dir, backend }).generated;
}

/**
 * Materialize the server's certificate and report what the user still has to do
 * about it — the whole TLS step for a command that is about to start the server.
 *
 * `interactive` decides how a freshly-generated mkcert certificate is handled:
 * trusting its CA needs admin/keychain auth, so with a terminal we run the
 * idempotent `mkcert -install`, and without one we only warn. Unattended callers
 * (`noemata server`) pass `false` unconditionally rather than probing the TTY —
 * they are not a place to start prompting for a password.
 *
 * Cached certificates and the `none`/`self-signed`/non-local cases report
 * nothing: there is no outstanding action.
 *
 * @throws {TLSToolingNotFoundError} when the chosen backend's tool is absent.
 */
export function ensureServerCertificateReported(
  paths: ProjectPaths,
  config: ProjectConfig,
  { interactive }: { interactive: boolean },
): void {
  if (!ensureServerCertificate(paths, config) || !isMkcertApp(config)) {
    return;
  }
  if (interactive) {
    ensureMkcertCATrusted();
    return;
  }
  clack.log.warn(
    "Generated an mkcert certificate, but trusting its CA needs a terminal. Run `mkcert -install` to make it browser-trusted; until then the cert works but isn't trusted.",
  );
}

/**
 * Run `mkcert -install` so the generated cert is browser-trusted (and trusted
 * by `--use-system-ca` Node processes). It's idempotent and prints whether the
 * CA was already installed, so it doubles as the "did you run mkcert -install?"
 * check. Non-fatal on failure — the cert still works, just with a warning.
 * Interactive: inherits stdio so the admin/keychain prompt reaches the user.
 */
export function ensureMkcertCATrusted(): void {
  clack.log.info("Ensuring mkcert's local CA is trusted (may prompt for your password)…");
  if (!ensureMkcertTrusted()) {
    clack.log.warn(
      "`mkcert -install` did not complete — certificates won't be browser-trusted until you run it.",
    );
  }
}
