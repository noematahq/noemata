import { describeDeclarationLine } from '@noemata/frames/shared/secrets/describe_secret_line.ts';
import type { CredentialAvailability } from '@noemata/frames-schema/secrets/credential_availability.ts';
import type {
  CredentialClient,
  CredentialDeclaration,
} from '@noemata/secrets/shared/credential_client.ts';
import { CredentialCheckError } from './credential_check_error.ts';

/** The availability of one declared credential on the host that checked it. */
export interface CredentialCheck {
  declaration: CredentialDeclaration;
  status: CredentialAvailability;
  /** One line that describes the declaration and its availability, as `secret status` prints it. */
  line: string;
}

/** The statuses that stop a command, chosen by each command. */
export type CredentialStops = readonly Exclude<CredentialAvailability, 'available'>[];

/**
 * Checks `declarations` with one call to `client`. Throws
 * {@link CredentialCheckError}, without the cause's details, when the
 * credential stores cannot be read.
 */
export async function checkCredentials(
  client: CredentialClient,
  declarations: readonly CredentialDeclaration[],
  signal: AbortSignal,
): Promise<CredentialCheck[]> {
  if (declarations.length === 0) {
    return [];
  }
  let statuses: CredentialAvailability[];
  try {
    statuses = await client.statuses(declarations, signal);
  } catch (cause) {
    signal.throwIfAborted();
    throw new CredentialCheckError({ cause });
  }
  return declarations.map((declaration, index) => ({
    declaration,
    status: statuses[index]!,
    line: describeDeclarationLine(declaration, statuses[index]!),
  }));
}

/**
 * Why `check` stops a command that stops on `stops`, as a remedy without a
 * trailing period, or `null` when it does not stop the command.
 */
export function credentialProblem(check: CredentialCheck, stops: CredentialStops): string | null {
  const { declaration, status } = check;
  if (status === 'available' || !stops.includes(status)) {
    return null;
  }
  const { source } = declaration;
  if ('env' in source) {
    return status === 'unavailable'
      ? 'environment-secret access is disabled on this host'
      : 'the permitted environment variable must be set and nonempty on this host';
  }
  return status === 'unavailable'
    ? 'this host has no credential store for the declaration scope'
    : `revision "${source.managed.revision}" is ${status}; import a credential with noemata secret set`;
}
