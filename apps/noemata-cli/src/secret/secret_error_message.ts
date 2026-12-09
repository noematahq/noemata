import { CredentialEncryptionError } from '@noemata/secrets/server/credential_encryption_error.ts';
import {
  CredentialConflictError,
  CredentialStorageError,
  CredentialUnavailableError,
  CredentialScopeError,
  CredentialWriteUnavailableError,
} from '@noemata/secrets/server/credential_store_errors.ts';
import { LocalCredentialKeyError } from '@noemata/deployment/secrets/local_credential_key_error.ts';
import { SharedCredentialSetupError } from '@noemata/deployment/secrets/shared_credential_setup_error.ts';
import { SecretCommandError } from './secret_command_error.ts';

/** Only expose diagnostics whose constructors exclude credential values and backend causes. */
export function secretErrorMessage(error: unknown): string {
  if (
    SecretCommandError.is(error) ||
    CredentialEncryptionError.is(error) ||
    CredentialConflictError.is(error) ||
    CredentialStorageError.is(error) ||
    CredentialUnavailableError.is(error) ||
    CredentialScopeError.is(error) ||
    CredentialWriteUnavailableError.is(error) ||
    LocalCredentialKeyError.is(error) ||
    SharedCredentialSetupError.is(error)
  ) {
    return error.message;
  }
  return 'Credential command failed. Check project configuration, declaration paths, key configuration, and database access. No credential contents were printed.';
}
