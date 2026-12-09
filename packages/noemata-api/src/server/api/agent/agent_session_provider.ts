import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  AGENT_PROVIDERS,
  type AgentProviderId,
} from '@noemata/specs/model/agent/agent_provider.ts';
import { ConflictError } from '@noemata/tinyschema/oats';
import { isMissingFileError } from './agent_session_files.ts';

/** Sessions imported from Claude Code have no Noemata provider file until their first prompt. */
export async function readSessionProvider(sessionDir: string): Promise<AgentProviderId> {
  try {
    const value = await readFile(join(sessionDir, 'provider'), 'utf8');
    const provider = AGENT_PROVIDERS.find(({ id }) => id === value);
    if (!provider) {
      throw new ConflictError('The conversation has an unknown agent provider');
    }
    return provider.id;
  } catch (error) {
    if (isMissingFileError(error)) {
      return 'claude_code';
    }
    throw error;
  }
}

/** Claims a conversation's provider without allowing concurrent prompts to replace it. */
export async function bindSessionProvider(
  sessionDir: string,
  provider: AgentProviderId,
): Promise<void> {
  await mkdir(sessionDir, { recursive: true });
  const entries = await readdir(sessionDir);
  if (
    !entries.includes('provider') &&
    entries.some((entry) => !entry.startsWith('.provider-')) &&
    provider !== 'claude_code'
  ) {
    throw new ConflictError('A conversation cannot change its agent provider');
  }
  const temporary = join(sessionDir, `.provider-${randomUUID()}`);
  await writeFile(temporary, provider, { mode: 0o600 });
  try {
    try {
      await link(temporary, join(sessionDir, 'provider'));
    } catch (error) {
      if (!(
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'EEXIST'
      )) {
        throw error;
      }
      if ((await readSessionProvider(sessionDir)) !== provider) {
        throw new ConflictError('A conversation cannot change its agent provider');
      }
    }
  } finally {
    await unlink(temporary);
  }
}
