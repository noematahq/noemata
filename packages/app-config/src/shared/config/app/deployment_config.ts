import { ts } from '@noemata/tinyschema';

/** Default name for a config without an explicit deployment name. */
export const DEFAULT_DEPLOYMENT_NAME = 'noemata';

/** Pattern for valid ClickHouse database names. */
export const DEPLOYMENT_NAME_PATTERN = '^[A-Za-z_][A-Za-z0-9_]*$';

/**
 * Identifies the deployment an instance reads and writes. `name` selects its
 * ClickHouse database. Each published revision records the name, and an
 * instance refuses a revision with a different name.
 */
export interface DeploymentConfig {
  name: string;
}

export const deploymentConfigSchema = ts.exact<DeploymentConfig>()(
  ts.robject({ name: ts.string({ pattern: DEPLOYMENT_NAME_PATTERN }) }),
);
