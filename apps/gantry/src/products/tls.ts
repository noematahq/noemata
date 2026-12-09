import { execFileSync } from 'node:child_process';
import { ToolingError } from './product_errors.ts';

/**
 * Ensure the mkcert root CA is in the OS trust store.
 *
 * gantry does not issue certificates — each product terminates h2 with its own
 * (Noemata's CLI generates one under the project's `.data/tls/` for
 * `app.local.tls: 'mkcert'`). What the bench needs is the *CA* trusted, because
 * Lighthouse runs without `--ignore-certificate-errors`: an untrusted cert
 * fails the navigation, which is what makes a successful h2 load a genuine
 * trust proof rather than a bypass.
 *
 * `mkcert -install` is idempotent — it installs the CA only when it isn't
 * already trusted.
 *
 * @throws {ToolingError} when mkcert is absent or the install fails.
 */
export function ensureMkcertCATrusted(): void {
  try {
    execFileSync('mkcert', ['-install'], { stdio: 'ignore' });
  } catch (cause) {
    throw new ToolingError({
      tool: 'mkcert',
      hint: 'Install mkcert (macOS: `brew install mkcert nss`), then run `mkcert -install`.',
      cause,
    });
  }
}
