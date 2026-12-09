import type { SecretDefinition } from '@noemata/frames-schema/secrets/secret_definition.ts';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import {
  checkCredentials,
  credentialProblem,
  type CredentialStops,
} from '../secret/credential_check.ts';
import { CredentialCheckError } from '../secret/credential_check_error.ts';
import { CredentialAvailabilityError } from './credential_availability_error.ts';

export type CheckCredentialAvailability = (
  path: string,
  definition: SecretDefinition,
  signal: AbortSignal,
) => Promise<void>;

/** A test run reads every value it previews, so a credential this host cannot read also fails. */
const TEST_STOPS: CredentialStops = ['missing', 'deleted', 'unavailable'];

/**
 * Checks that `credentials` can resolve a declaration, without reading managed
 * values or the credential key, and throws {@link CredentialAvailabilityError}
 * when it cannot.
 */
export function createCredentialAvailabilityChecker(
  credentials: CredentialClient,
): CheckCredentialAvailability {
  return async (path, definition, signal) => {
    signal.throwIfAborted();
    let checks;
    try {
      checks = await checkCredentials(credentials, [{ path, source: definition.source }], signal);
    } catch (cause) {
      if (CredentialCheckError.is(cause)) {
        throw new CredentialAvailabilityError(
          path,
          'the credential store could not be checked; verify storage access',
          { cause },
        );
      }
      throw cause;
    }
    const problem = credentialProblem(checks[0]!, TEST_STOPS);
    if (problem !== null) {
      throw new CredentialAvailabilityError(path, problem);
    }
  };
}
