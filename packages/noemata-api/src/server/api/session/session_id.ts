import { randomBytes } from 'node:crypto';
import { FRAGMENT_SEPARATOR } from './session_crypto.ts';

function encodeTenantId(tenantId: string): string {
  return Buffer.from(tenantId, 'utf8').toString('base64url');
}

function decodeTenantId(encoded: string): string {
  return Buffer.from(encoded, 'base64url').toString('utf8');
}

export function parseClientSessionId(clientSessionId: string): {
  tenantId: string;
  serverSessionId: string;
} {
  const fragments = clientSessionId.split(FRAGMENT_SEPARATOR);
  if (fragments.length === 1) {
    throw new Error(`Invalid session ID: could not extract tenant`);
  }
  return {
    tenantId: decodeTenantId(fragments[0]),
    serverSessionId: fragments.slice(1).join(FRAGMENT_SEPARATOR),
  };
}

export function formatClientSessionId({
  tenantId,
  serverSessionId,
}: {
  tenantId: string;
  serverSessionId: string;
}): string {
  return [encodeTenantId(tenantId), serverSessionId].join(FRAGMENT_SEPARATOR);
}

export function generateServerSideSessionId(): string {
  return randomBytes(16).toString('base64url');
}
