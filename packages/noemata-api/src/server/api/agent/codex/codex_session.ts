import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isMissingFileError, isAgentUUID } from '../agent_session_files.ts';
import { CodexError } from './codex_errors.ts';

/** Returns the native thread ID assigned by Codex, or null before thread/start succeeds. */
export async function readCodexThread(sessionDir: string): Promise<string | null> {
  try {
    return await readFile(join(sessionDir, 'codex-thread'), 'utf8');
  } catch (error) {
    if (isMissingFileError(error)) {
      return null;
    }
    throw error;
  }
}

export async function saveCodexThread(sessionDir: string, id: string): Promise<void> {
  if (!isAgentUUID(id)) {
    throw new CodexError('Codex returned an invalid thread ID');
  }
  const filename = join(sessionDir, 'codex-thread');
  await writeFile(`${filename}.tmp`, id, { mode: 0o600 });
  await rename(`${filename}.tmp`, filename);
}
