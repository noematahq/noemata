import {
  resolveAuthentication,
  type AuthenticationConfig,
  type ResolvedAuthentication,
} from '@noemata/app-config/config/api/authentication_config.ts';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import type { BasicAuth } from '@noemata/specs/model/auth/auth.ts';
import { InvalidSecurityConfigError } from './security_config_errors.ts';
import { getInstanceIdentityAuth } from './instance_identity.ts';

/** The security settings of a deployment, with the defaults of the config applied. */
export interface DeploymentSecurity {
  /** The enabled methods of `api.authentication`, each with the account that runs its requests. */
  authentication: ResolvedAuthentication;
  /** The credentials of the database instance identity. */
  instanceIdentity: BasicAuth;
}

/**
 * Resolves the security settings of `config`. Throws
 * `InvalidSecurityConfigError` when the config omits the database instance
 * identity, or when `api.authentication` is not `none` or a method with a
 * `run_as`.
 */
export function resolveDeploymentSecurity(config: SingleTenantAppConfig): DeploymentSecurity {
  // The loader merges config files without validating them, so the required
  // instance identity can be absent here, and `api.authentication` can have
  // another shape than its type.
  const instanceIdentity: unknown = config.db.clickhouse.instance_identity;
  if (instanceIdentity === undefined) {
    throw new InvalidSecurityConfigError(
      'The server config has no `db.clickhouse.instance_identity`. Set it to the database account the server connects with, for example with `NOEMATA_INSTANCE_IDENTITY_USERNAME` and `NOEMATA_INSTANCE_IDENTITY_PASSWORD`.',
    );
  }
  assertAuthenticationConfig(config.api.authentication);
  return {
    authentication: resolveAuthentication(config.api.authentication),
    instanceIdentity: getInstanceIdentityAuth(config.db),
  };
}

const AUTHENTICATION_SHAPE =
  '`api.authentication` is `none`, a method such as `{ sign_in: { run_as: user } }` or `{ basic: { run_as: instance } }`, or a list of methods.';

/** Throws `InvalidSecurityConfigError` unless `authentication` has the shape of an {@link AuthenticationConfig}. */
function assertAuthenticationConfig(
  authentication: unknown,
): asserts authentication is AuthenticationConfig {
  if (authentication === 'none') {
    return;
  }
  for (const method of [authentication].flat()) {
    const [name, options] =
      typeof method === 'object' && method !== null ? (Object.entries(method)[0] ?? []) : [];
    if (name !== 'sign_in' && name !== 'basic') {
      throw new InvalidSecurityConfigError(
        `\`api.authentication\` has the unsupported value ${JSON.stringify(method)}. ${AUTHENTICATION_SHAPE}`,
      );
    }
    const { run_as: runAs, verify } = (options ?? {}) as { run_as?: unknown; verify?: unknown };
    if (runAs !== 'user' && runAs !== 'instance') {
      throw new InvalidSecurityConfigError(
        `\`api.authentication.${name}.run_as\` is required: \`user\` runs a request's statements with the request's credentials, and \`instance\` runs them as the instance identity.`,
      );
    }
    if (
      name === 'sign_in' &&
      verify !== undefined &&
      verify !== 'sign_in' &&
      verify !== 'every_request'
    ) {
      throw new InvalidSecurityConfigError(
        '`api.authentication.sign_in.verify` is `every_request` or `sign_in`.',
      );
    }
  }
}
