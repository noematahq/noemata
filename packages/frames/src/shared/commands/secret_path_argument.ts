import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import { normalizeSecretPath } from '@noemata/frames-store/secret_path.ts';
import { SecretPathError } from '@noemata/frames-store/secret_path_error.ts';

/** Returns the normalized path for a `.secret.json` file inside `@frames/`. */
export function secretPathArgument(path: string): string {
  try {
    return normalizeSecretPath(path);
  } catch (error) {
    if (SecretPathError.is(error)) {
      throw new CommandFailedError(error.message, { cause: error });
    }
    throw error;
  }
}
