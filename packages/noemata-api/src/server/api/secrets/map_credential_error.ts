import {
  EnvFileConflictError,
  UnrepresentableEnvValueError,
} from '@noemata/deployment/env/env_file_errors.ts';
import { LocalCredentialKeyError } from '@noemata/deployment/secrets/local_credential_key_error.ts';
import { SecretPathError } from '@noemata/frames-store/secret_path_error.ts';
import { CredentialEncryptionError } from '@noemata/secrets/server/credential_encryption_error.ts';
import {
  CredentialConflictError,
  CredentialWriteUnavailableError,
} from '@noemata/secrets/server/credential_store_errors.ts';
import { SecretEnvironmentShadowedError } from '@noemata/secrets/server/secret_environment.ts';
import { SecretResolutionError } from '@noemata/secrets/shared/secret_resolution_error.ts';
import { BadRequestError, ConflictError, ForbiddenError } from '@noemata/tinyschema/oats';

/**
 * Runs `work` and translates credential errors into the HTTP error classes of
 * the API framework: invalid input returns `400`, a credential kind the server
 * cannot access returns `403`, and a state that a retry or another change can
 * resolve returns `409`. The messages contain no credential values.
 */
export async function withCredentialErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (
      SecretPathError.is(error) ||
      CredentialEncryptionError.is(error) ||
      UnrepresentableEnvValueError.is(error) ||
      SecretResolutionError.is(error)
    ) {
      throw new BadRequestError(error.message, { cause: error });
    }
    if (CredentialWriteUnavailableError.is(error)) {
      throw new ForbiddenError(error.message, { cause: error });
    }
    if (
      CredentialConflictError.is(error) ||
      SecretEnvironmentShadowedError.is(error) ||
      EnvFileConflictError.is(error) ||
      LocalCredentialKeyError.is(error)
    ) {
      throw new ConflictError(error.message, { cause: error });
    }
    throw error;
  }
}
