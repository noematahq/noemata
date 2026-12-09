import fsp from 'node:fs/promises';
import path from 'node:path';
import { isJSONObject, type Logger, safeJSONParse } from '@noemata/integration-sdk';
import { type ClaudeManagedSources, forcesClaudeGateway } from './claude_managed_settings.ts';

/** Claude Code's account state, a sibling of the `~/.claude/` directory. */
const IDENTITY_FILE = '.claude.json';

const UNREADABLE_MESSAGE =
  'Could not read Claude Code identity; transcripts will carry no user attributes';

// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

interface ClaudeIdentityFile {
  userID?: unknown;
  oauthAccount?: {
    accountUuid?: unknown;
    emailAddress?: unknown;
    organizationUuid?: unknown;
  };
}

/** Identity key and accessor for its source field. */
type IdentitySource = [key: string, read: (file: ClaudeIdentityFile) => unknown];

/** Identity keys and their corresponding fields in `~/.claude.json`. */
const IDENTITY_SOURCES: readonly IdentitySource[] = [
  ['user.id', (file) => file.userID],
  ['user.account_uuid', (file) => file.oauthAccount?.accountUuid],
  ['user.email', (file) => file.oauthAccount?.emailAddress],
  ['organization.id', (file) => file.oauthAccount?.organizationUuid],
];

/** An identity attribute resolved to a concrete value. */
export type ClaudeIdentity = ReadonlyArray<[key: string, value: string]>;

/**
 * Every attribute key {@link claudeIdentityStatements} can write. Each one must
 * also be in `redact_content.ts`'s `SHARED_IDENTITY_KEYS`, or the allowlist
 * would drop the stamped value under `redact_content` — asserted in
 * `claude_code.test.ts`.
 */
export const CLAUDE_IDENTITY_KEYS: readonly string[] = IDENTITY_SOURCES.map(([key]) => key);

/**
 * Returns identity attributes from `~/.claude.json` unless managed settings
 * force gateway sign-in. Returns an empty list when the file is missing or
 * malformed, or when gateway sign-in is enabled.
 */
export async function readClaudeIdentity(
  home: string,
  managed: ClaudeManagedSources,
  logger: Logger,
): Promise<ClaudeIdentity> {
  const filePath = path.join(home, IDENTITY_FILE);
  const [gateway, contents] = await Promise.all([
    forcesClaudeGateway(managed, logger),
    fsp.readFile(filePath, 'utf-8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') {
        logger.warn({ filePath, reason: error.message }, UNREADABLE_MESSAGE);
      }
      return null;
    }),
  ]);
  if (gateway) {
    logger.info(
      'Claude Code uses a Claude apps gateway; transcript records will have no identity attributes',
    );
    return [];
  }
  if (contents === null) {
    return [];
  }
  // The identity file must contain a JSON object.
  const parsed = safeJSONParse(contents);
  if (!isJSONObject(parsed)) {
    logger.warn({ filePath }, UNREADABLE_MESSAGE);
    return [];
  }
  const file = parsed as ClaudeIdentityFile;
  return IDENTITY_SOURCES.flatMap<[string, string]>(([key, read]) => {
    const value = read(file);
    if (typeof value !== 'string' || value === '') {
      return [];
    }
    // Control characters are invalid in identity values and would break the
    // generated OTTL string literal. Omit the affected attribute.
    if (CONTROL_CHARACTERS.test(value)) {
      logger.warn(
        { filePath, key },
        'Ignoring a Claude Code identity value with control characters',
      );
      return [];
    }
    return [[key, value]];
  });
}

/** Escape a value for an OTTL double-quoted string literal. */
function escapeOTTLString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Builds OTTL statements that add the resolved local user identity to
 * transcript log attributes.
 */
export function claudeIdentityStatements(identity: ClaudeIdentity): string[] {
  return identity.map(
    ([key, value]) => `set(log.attributes["${key}"], "${escapeOTTLString(value)}")`,
  );
}
