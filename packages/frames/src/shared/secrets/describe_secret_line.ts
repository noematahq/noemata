import { isLocalPath } from '@noemata/cwd/file_store/local_path';
import type { CredentialAvailability } from '@noemata/frames-schema/secrets/credential_availability.ts';
import type { CredentialDeclaration } from '@noemata/secrets/shared/credential_client.ts';

/** One line that describes a secret declaration and the availability of its credential. */
export function describeSecretLine(secret: {
  path: string;
  local: boolean;
  /** The selected managed revision, or `null` for an environment source. */
  revision: string | null;
  /** The environment variable, or `null` for a managed source. */
  env: string | null;
  status: CredentialAvailability;
}): string {
  const scope = secret.local ? 'local' : 'shared';
  const source =
    secret.env === null ? `revision ${secret.revision}` : `environment variable ${secret.env}`;
  return `${secret.path} (${scope}), ${source}: ${secret.status}.`;
}

/** {@link describeSecretLine} for a declaration's path and source. */
export function describeDeclarationLine(
  { path, source }: CredentialDeclaration,
  status: CredentialAvailability,
): string {
  return describeSecretLine({
    path,
    local: isLocalPath(path),
    revision: 'managed' in source ? source.managed.revision : null,
    env: 'env' in source ? source.env.name : null,
    status,
  });
}
