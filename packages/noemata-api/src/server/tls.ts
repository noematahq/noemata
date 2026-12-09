import { readFileSync } from 'node:fs';
import type { ServerTLSConfig } from '@noemata/app-config/config/api/server_config.ts';

export interface TLSCertificate {
  key: Buffer;
  cert: Buffer;
}

/**
 * Map a {@link ServerTLSConfig} to the certificate the server should terminate
 * TLS with, or `undefined` when the process serves plain HTTP — either TLS is
 * off (`none`) or terminated by an upstream proxy (`external`). The cert for
 * `file` is generated and configured by `noemata config` (the CLI owns
 * generation); the server only reads it.
 */
export function resolveServerCertificate(tls: ServerTLSConfig): TLSCertificate | undefined {
  if (tls === 'external' || tls === 'none') {
    return undefined;
  }
  return readCertificate(tls.file);
}

/** Read a cert/key pair from disk, with an actionable error if it's missing. */
function readCertificate(file: { cert_path: string; key_path: string }): TLSCertificate {
  try {
    return { key: readFileSync(file.key_path), cert: readFileSync(file.cert_path) };
  } catch (cause) {
    throw new Error(
      `Could not read the TLS certificate configured at api.server.tls.file ` +
        `(cert: ${file.cert_path}, key: ${file.key_path}). Run \`noemata compose up\` to ` +
        `regenerate it, or point tls.file at an existing cert/key pair.`,
      { cause },
    );
  }
}
