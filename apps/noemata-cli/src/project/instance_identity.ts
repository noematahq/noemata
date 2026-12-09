import { randomBytes, randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { StaleContentError, withHash } from '@noemata/cwd/file_system';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import { parseInstanceIdentity } from '@noemata/workspace/instance_identity.ts';
import { NOEMATA_DIR } from '@noemata/cwd/file_store/consts';
import { MissingInstanceIdentityError } from './instance_identity_errors.ts';

export const INSTANCE_IDENTITY_FILE = `${NOEMATA_DIR}/instance.json`;

const adjectives = ['quiet', 'bright', 'calm', 'clear', 'swift', 'steady', 'gentle', 'silver'];
const nouns = ['cedar', 'birch', 'maple', 'willow', 'heron', 'otter', 'robin', 'falcon'];

/** Read an initialized installation without creating files during a dry run. */
export async function readInstanceIdentity(root: string): Promise<string> {
  const file = join(root, INSTANCE_IDENTITY_FILE);
  try {
    return await readIdentity(file);
  } catch (cause) {
    if (hasCode(cause, 'ENOENT')) {
      throw new MissingInstanceIdentityError(file, { cause });
    }
    throw cause;
  }
}

/** Persist one identity per installation with atomic create-if-absent publication. */
export async function ensureInstanceIdentity(root: string): Promise<string> {
  const file = join(root, INSTANCE_IDENTITY_FILE);
  try {
    return await readIdentity(file);
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) {
      throw error;
    }
  }
  const directory = new HostWorkingDirectory({ cwd: root, fileMode: 0o600 });
  const id = `${adjectives[randomInt(adjectives.length)]}-${nouns[randomInt(nouns.length)]}-${randomBytes(6).toString('hex')}`;
  // CLI initialization owns this file operation; process termination cancels the command.
  const lifetime = new AbortController();
  try {
    await directory.write(
      {
        ...withHash({
          path: INSTANCE_IDENTITY_FILE,
          contents: { string: `${JSON.stringify({ instance_id: id }, null, 2)}\n` },
        }),
        condition: { ifAbsent: {} },
      },
      lifetime.signal,
    );
  } catch (error) {
    if (!StaleContentError.is(error)) {
      throw error;
    }
  } finally {
    lifetime.abort();
  }
  return readIdentity(file);
}

async function readIdentity(file: string): Promise<string> {
  const contents = await readFile(file, 'utf8');
  return parseInstanceIdentity(contents, file);
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}
