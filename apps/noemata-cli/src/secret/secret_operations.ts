import type { WorkingDirectory } from '@noemata/cwd/working_directory';
import type { CredentialStore } from '@noemata/secrets/server/credential_store.ts';
import type { CredentialReference } from '@noemata/secrets/shared/credential_client.ts';
import {
  newSecretRevision,
  SECRET_REVISION_PATTERN,
} from '@noemata/frames-schema/secrets/secret_revision.ts';
import { SecretCommandError } from './secret_command_error.ts';
import {
  readSecretDeclaration,
  writeSecretDeclaration,
  type SecretDeclaration,
} from './secret_declarations.ts';

export function secretRevision(value: string): string {
  if (!new RegExp(SECRET_REVISION_PATTERN).test(value)) {
    throw new SecretCommandError(
      'A revision must contain 1–128 letters, digits, periods, underscores, or hyphens and start with a letter or digit.',
    );
  }
  return value;
}

/**
 * Stores the value at the selected revision when that revision has no record;
 * otherwise stores it at a generated revision. Then updates the declaration.
 */
export async function setSecret(options: {
  files: WorkingDirectory;
  store: CredentialStore;
  path: string;
  previous: SecretDeclaration | null;
  value: string;
  signal: AbortSignal;
}): Promise<CredentialReference> {
  const { files, store, path, previous, value, signal } = options;
  const selected =
    previous !== null && 'managed' in previous.definition.source
      ? previous.definition.source.managed.revision
      : null;
  const revision =
    selected !== null && 'missing' in (await store.status({ path, revision: selected }, signal))
      ? selected
      : newSecretRevision();
  const reference = { path, revision };
  await store.create(reference, value, signal);
  try {
    await writeSecretDeclaration(files, path, previous, revision, signal);
  } catch {
    throw new SecretCommandError(
      `Credential stored at ${path}, revision ${revision}, but the declaration was not updated. Set source.managed.revision to ${revision} manually, or delete that revision with noemata secret delete ${path} --revision ${revision}.`,
    );
  }
  return reference;
}

/** Resolves an explicit revision or the one selected by the draft declaration. */
export async function selectedSecretRevision(
  files: WorkingDirectory,
  path: string,
  revision: string | null,
  signal: AbortSignal,
): Promise<string> {
  if (revision !== null) {
    return secretRevision(revision);
  }
  const declaration = await readSecretDeclaration(files, path, signal);
  if (declaration === null || !('managed' in declaration.definition.source)) {
    throw new SecretCommandError(
      'No managed revision is selected by this draft declaration. Use --revision to address a stored revision explicitly.',
    );
  }
  return declaration.definition.source.managed.revision;
}
