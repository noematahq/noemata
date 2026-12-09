import fsp from 'node:fs/promises';
import { isJSONObject, type Logger, safeJSONParse } from '@noemata/integration-sdk';

const AUTH_CLAIMS_KEY = 'https://api.openai.com/auth';
const PROFILE_CLAIMS_KEY = 'https://api.openai.com/profile';
const UNREADABLE_MESSAGE =
  'Could not read Codex identity; transcripts will carry no user attributes';

// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

interface CodexAuthFile {
  tokens?: {
    account_id?: unknown;
    id_token?: unknown;
    access_token?: unknown;
  };
}

interface OrganizationClaim {
  id?: unknown;
  is_default?: unknown;
}

export type CodexIdentity = ReadonlyArray<[key: string, value: string]>;

/**
 * Reads non-secret account identity from Codex's `auth.json` without retaining
 * tokens. OAuth installs may provide user and organization claims; API-key or
 * logged-out installs may provide no identity.
 */
export async function readCodexIdentity(authPath: string, logger: Logger): Promise<CodexIdentity> {
  const contents = await fsp.readFile(authPath, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      logger.warn({ authPath, reason: error.message }, UNREADABLE_MESSAGE);
    }
    return null;
  });
  if (contents === null) {
    return [];
  }

  const parsed = safeJSONParse(contents);
  if (!isJSONObject(parsed)) {
    logger.warn({ authPath }, UNREADABLE_MESSAGE);
    return [];
  }

  const auth = parsed as CodexAuthFile;
  const idClaims = decodeJwtClaims(auth.tokens?.id_token);
  const accessClaims = decodeJwtClaims(auth.tokens?.access_token);
  const idAuthClaims = objectClaim(idClaims, AUTH_CLAIMS_KEY);
  const accessAuthClaims = objectClaim(accessClaims, AUTH_CLAIMS_KEY);
  const accessProfileClaims = objectClaim(accessClaims, PROFILE_CLAIMS_KEY);
  const organizations = arrayClaim(idAuthClaims, 'organizations');

  const sources: ReadonlyArray<[key: string, value: string | undefined]> = [
    ['user.id', stringClaim(idAuthClaims, 'user_id') ?? stringClaim(accessAuthClaims, 'user_id')],
    ['user.account_id', asString(auth.tokens?.account_id)],
    ['user.email', stringClaim(idClaims, 'email') ?? stringClaim(accessProfileClaims, 'email')],
    ['organization.id', defaultOrganizationId(organizations)],
  ];
  return sources.flatMap<[string, string]>(([key, value]) => {
    if (value === undefined || CONTROL_CHARACTERS.test(value)) {
      if (value !== undefined) {
        logger.warn({ authPath, key }, 'Ignoring a Codex identity value with control characters');
      }
      return [];
    }
    return [[key, value]];
  });
}

export function codexIdentityStatements(identity: CodexIdentity): string[] {
  return identity.map(([key, value]) => `set(log.attributes["${key}"], "${escapeOTTL(value)}")`);
}

function decodeJwtClaims(token: unknown): Record<string, unknown> | undefined {
  if (typeof token !== 'string') {
    return undefined;
  }
  const payload = token.split('.')[1];
  if (!payload) {
    return undefined;
  }
  try {
    const parsed = safeJSONParse(Buffer.from(payload, 'base64url').toString('utf8'));
    return isJSONObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function objectClaim(
  claims: Record<string, unknown> | undefined,
  key: string,
): Record<string, unknown> | undefined {
  const value = claims?.[key];
  return isJSONObject(value) ? value : undefined;
}

function arrayClaim(
  claims: Record<string, unknown> | undefined,
  key: string,
): unknown[] | undefined {
  const value = claims?.[key];
  return Array.isArray(value) ? value : undefined;
}

function stringClaim(claims: Record<string, unknown> | undefined, key: string): string | undefined {
  return asString(claims?.[key]);
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function defaultOrganizationId(organizations: unknown[] | undefined): string | undefined {
  if (!organizations) {
    return undefined;
  }
  const organizationObjects = organizations.filter(isJSONObject) as OrganizationClaim[];
  const preferred =
    organizationObjects.find((organization) => organization.is_default === true) ??
    (organizationObjects.length === 1 ? organizationObjects[0] : undefined);
  return asString(preferred?.id);
}

function escapeOTTL(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}
