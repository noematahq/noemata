/** Common install commands for a TLS tool, one per platform. */
export function toolInstallHint(tool: 'mkcert' | 'openssl'): string {
  if (tool === 'mkcert') {
    return [
      'Install mkcert (and NSS, for Firefox/Chromium trust):',
      '  macOS:  brew install mkcert nss',
      '  Debian/Ubuntu:  apt install libnss3-tools, then the mkcert binary from',
      '                  https://github.com/FiloSottile/mkcert#installation',
      '  Arch:   pacman -S mkcert nss',
    ].join('\n');
  }
  return [
    'Install openssl:',
    '  macOS:  brew install openssl',
    '  Debian/Ubuntu:  apt install openssl',
    '  Fedora/RHEL:    dnf install openssl',
    '  Arch:           pacman -S openssl',
  ].join('\n');
}

function hint(tool: 'mkcert' | 'openssl'): string {
  return [
    `${tool} is required to generate the selected TLS certificate but was not`,
    'found on the PATH.',
    toolInstallHint(tool),
    'Run `noemata config` to pick the other certificate backend or plain HTTP instead.',
  ].join('\n');
}

/**
 * Raised when an auto-generated certificate is requested but the chosen
 * backend's tool (`mkcert` or `openssl`) is not on the `PATH`. The message
 * doubles as guidance.
 */
export class TLSToolingNotFoundError extends Error {
  readonly code = 'tls_tooling_not_found';

  constructor(options: { tool: 'mkcert' | 'openssl'; cause?: unknown }) {
    super(hint(options.tool), { cause: options.cause });
    this.name = 'TLSToolingNotFoundError';
  }

  static is(err: unknown): err is TLSToolingNotFoundError {
    return err instanceof TLSToolingNotFoundError;
  }
}
