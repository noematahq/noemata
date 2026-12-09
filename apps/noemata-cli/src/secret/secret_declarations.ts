import type { WorkingDirectory } from '@noemata/cwd/working_directory';
import { FileNotFoundError, textContents, withHash } from '@noemata/cwd/file_system';
import { SecretDocument } from '@noemata/frames/shared/secrets/secret_document.ts';
import { validateSecretFile } from '@noemata/frames/shared/secrets/validate_secret_file.ts';
import { normalizeSecretPath } from '@noemata/frames-store/secret_path.ts';
import type { SecretDefinition } from '@noemata/frames-schema/secrets/secret_definition.ts';
import { SecretCommandError } from './secret_command_error.ts';

export interface SecretDeclaration {
  definition: SecretDefinition;
  hash: string;
}

/** Accepts explicit workspace paths only; credential identities must match runtime references. */
export function secretCommandPath(input: string): string {
  try {
    const path = normalizeSecretPath(input);
    if (!path.startsWith('@frames/')) {
      throw new SecretCommandError('Expected a secret declaration inside @frames/.');
    }
    return path;
  } catch {
    throw new SecretCommandError(
      'Use a workspace path such as @frames/.local/slack.secret.json or @frames/slack.secret.json.',
    );
  }
}

/** Reads and validates metadata without including malformed contents in diagnostics. */
export async function readSecretDeclaration(
  files: WorkingDirectory,
  path: string,
  signal: AbortSignal,
): Promise<SecretDeclaration | null> {
  let file;
  try {
    file = await files.read({ path }, signal);
  } catch (error) {
    if (FileNotFoundError.is(error)) {
      return null;
    }
    throw error;
  }
  try {
    const document = SecretDocument.fromText(textContents(file.contents), { path });
    if (document.syntaxError() !== null) {
      throw new SecretCommandError('Invalid declaration.');
    }
    validateSecretFile(document);
    return { definition: document.definition, hash: file.hash };
  } catch {
    throw new SecretCommandError(
      `Invalid secret declaration at ${path}. Fix its schema before continuing; contents were not printed.`,
    );
  }
}

/** Updates only the declaration; the credential must already exist at the selected revision. */
export async function writeSecretDeclaration(
  files: WorkingDirectory,
  path: string,
  previous: SecretDeclaration | null,
  revision: string,
  signal: AbortSignal,
): Promise<void> {
  await files.write(
    {
      ...withHash({
        path,
        contents: {
          string: `${JSON.stringify(
            {
              ...previous?.definition,
              source: { managed: { revision } },
            },
            null,
            2,
          )}\n`,
        },
      }),
      condition: previous === null ? { ifAbsent: {} } : { ifMatch: previous.hash },
    },
    signal,
  );
}
