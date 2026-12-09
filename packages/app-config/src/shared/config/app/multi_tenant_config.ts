import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import { dbConfigSchema, type DBConfig } from '../db/db_config.ts';
import { multiTenantAPIConfigSchema, type MultiTenantAPIConfig } from '../api/api_config.ts';
import type { MultiTenancyEnabledConfig } from './tenancy_config.ts';
import { multiTenancyConfigEnabledSchema } from './tenancy_config.ts';
import type { AppConfigBase } from './app_config_base.ts';
import { appConfigSchemaBase } from './app_config_base.ts';

/**
 * Application config for a multi-tenant deployment.
 *
 * Holds process-wide defaults (via `AppConfigBase`) and a per-tenant
 * `defaults` block. At request time, tenant-specific overrides are
 * merged on top of these defaults, producing a {@link SingleTenantAppConfig}
 * for the duration of the request.
 *
 * The `db` is optional at this level because individual tenants
 * may supply their own db config.
 */
export interface MultiTenantAppConfig extends AppConfigBase {
  multi_tenancy: MultiTenancyEnabledConfig;
  api: MultiTenantAPIConfig;
  db?: DBConfig;
}

// Uses `...appConfigSchemaBase` spread, which `ts.exact`'s Equal check
// can't resolve into the exact `MultiTenantAppConfig` shape. The
// `Schema<T>` annotation falls back to the structural invariance check.
export const multiTenantAppConfigSchema: Schema<MultiTenantAppConfig> = ts.object(
  {
    ...appConfigSchemaBase,
    multi_tenancy: multiTenancyConfigEnabledSchema,
    api: multiTenantAPIConfigSchema,
    db: dbConfigSchema,
  },
  {
    required: [
      'instance_id',
      'deployment',
      'data',
      'encryption',
      'secrets',
      'fs',
      'telemetry',
      'coordination',
      'workflows',
      'workers',
      'shared_memory',
      'shutdown',
      'multi_tenancy',
      'api',
    ],
  },
);
