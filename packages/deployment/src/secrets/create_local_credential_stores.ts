import { randomBytes } from 'node:crypto';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import {
  FileNotFoundError,
  StaleContentError,
  textContents,
  withHash,
} from '@noemata/cwd/file_system';
import { AtomicCredentialStore } from '@noemata/secrets/server/atomic_credential_store.ts';
import { credentialStoragePrefix } from '@noemata/secrets/server/credential_storage_path.ts';
import { createCredentialCipher } from '@noemata/secrets/server/create_credential_cipher.ts';
import { createLocalAreaStorage } from '../storage/local_area_storage.ts';
import { LocalCredentialKeyError } from './local_credential_key_error.ts';

/** Opens project-local credentials, provisioning a private key only for a new store. */
export async function createLocalCredentialStores(
  options: { projectDir: string; deployment: string },
  signal: AbortSignal,
): Promise<{ local: AtomicCredentialStore; shared: AtomicCredentialStore }> {
  signal.throwIfAborted();
  const prefixes = (['local', 'shared'] as const).map((scope) =>
    credentialStoragePrefix(options.deployment, scope),
  );
  const { coordinator } = createLocalAreaStorage({ ...options, areas: [] });
  const files = new HostWorkingDirectory({ cwd: options.projectDir, fileMode: 0o600 });
  const path = `.data/credentials/${options.deployment}.key`;
  let key = await readKey(files, path, signal);
  if (key === null) {
    const records = await Promise.all(
      prefixes.map((prefix) => coordinator.listValues(prefix, signal)),
    );
    if (records.some((values) => values.size !== 0)) {
      // Another initializer may have published the key and its first record since our read.
      key = await readKey(files, path, signal);
      if (key === null) {
        throw new LocalCredentialKeyError();
      }
    } else {
      signal.throwIfAborted();
      try {
        await files.write(
          {
            ...withHash({ path, contents: { string: `${randomBytes(32).toString('hex')}\n` } }),
            condition: { ifAbsent: {} },
          },
          signal,
        );
      } catch (error) {
        if (!StaleContentError.is(error)) {
          throw error;
        }
      }
      key = textContents((await files.read({ path }, signal)).contents).trim();
    }
  }
  signal.throwIfAborted();
  const cipher = createCredentialCipher(key);
  return {
    local: new AtomicCredentialStore(options.deployment, 'local', coordinator, cipher),
    shared: new AtomicCredentialStore(options.deployment, 'shared', coordinator, cipher),
  };
}

async function readKey(
  files: HostWorkingDirectory,
  path: string,
  signal: AbortSignal,
): Promise<string | null> {
  try {
    return textContents((await files.read({ path }, signal)).contents).trim();
  } catch (error) {
    if (FileNotFoundError.is(error)) {
      return null;
    }
    throw error;
  }
}
