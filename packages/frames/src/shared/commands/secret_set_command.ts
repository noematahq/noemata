import type { CommandContext } from '@noemata/commands/command.ts';
import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import { textContents } from '@noemata/cwd/file_system';
import type { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import type {
  SecretSetOptions,
  SecretSetResult,
} from '@noemata/frames-schema/commands/secret_set_spec.ts';
import { newSecretRevision } from '@noemata/frames-schema/secrets/secret_revision.ts';
import { MAX_SECRET_VALUE_BYTES } from '@noemata/frames-schema/secrets/secret_value_limit.ts';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import { SecretDocument } from '../secrets/secret_document.ts';
import { validateSecretFile } from '../secrets/validate_secret_file.ts';
import type { FrameStore } from '../store/frame_store.ts';
import { FrameValidationError } from '../store/frame_store_errors.ts';
import { editInPlace, readIndexed, writeEdit } from './entry_file_edits.ts';
import { secretPathArgument } from './secret_path_argument.ts';

/** The fields of a command context that the set command reads. */
export type SecretSetContext = Pick<CommandContext<SecretSetOptions>, 'args' | 'signal'>;

/**
 * Stores the value for the declaration at the requested path. A managed
 * declaration uses its selected revision when that revision has no record.
 * Otherwise, the command stores the value at a generated revision and updates
 * the declaration using the file hash recorded by the store. For an
 * environment declaration, the command stores the value in the server's
 * secret environment. The outcome never includes the value.
 */
export async function setSecretValue(
  store: FrameStore,
  directory: LayeredWorkingDirectory,
  credentials: CredentialClient,
  { args, signal }: SecretSetContext,
): Promise<SecretSetResult> {
  const path = secretPathArgument(args.path);
  const { value } = args;
  if (new TextEncoder().encode(value).byteLength > MAX_SECRET_VALUE_BYTES) {
    throw new CommandFailedError('The credential value exceeds 64 KiB.');
  }
  const base = await readIndexed(directory, path, store.getFrameTree().entries.get(path), signal);
  if (base === null) {
    throw new CommandFailedError(`"${path}" does not exist. Create it with \`secret create\`.`, {
      statusCode: 404,
    });
  }
  const { source } = declarationOf(path, textContents(base.contents));
  if ('env' in source) {
    await credentials.set({ path, source }, value, signal);
    return { path, source: 'env', revision: null, env: source.env.name, written: false };
  }
  const selected = source.managed.revision;
  const [status] = await credentials.statuses([{ path, source }], signal);
  const revision = status === 'missing' ? selected : newSecretRevision();
  await credentials.set({ path, source: { managed: { revision } } }, value, signal);
  if (revision === selected) {
    return { path, source: 'managed', revision, env: null, written: false };
  }
  try {
    await writeEdit(
      directory,
      path,
      editInPlace(base, ['source', 'managed', 'revision'], revision),
      signal,
    );
  } catch (error) {
    throw new CommandFailedError(
      `Stored "${path}" at revision ${revision}, but the declaration was not updated. Set source.managed.revision to ${revision}.`,
      { cause: error },
    );
  }
  return { path, source: 'managed', revision, env: null, written: true };
}

/** Returns the validated declaration. Errors name `path` and omit the file contents. */
function declarationOf(path: string, text: string) {
  const document = SecretDocument.fromText(text, { path });
  if (document.syntaxError() !== null) {
    throw new CommandFailedError(`"${path}" is not valid JSON.`);
  }
  try {
    validateSecretFile(document);
  } catch (error) {
    if (FrameValidationError.is(error)) {
      throw new CommandFailedError(`"${path}" is not a valid secret declaration.`, {
        cause: error,
      });
    }
    throw error;
  }
  return document.definition;
}
