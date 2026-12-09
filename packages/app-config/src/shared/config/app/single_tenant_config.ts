import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { SingleTenantAPIConfig } from '../api/api_config.ts';
import { singleTenantAPIConfigSchema } from '../api/api_config.ts';
import { dbConfigSchema, type DBConfig } from '../db/db_config.ts';
import type { MultiTenancyDisabledConfig } from './tenancy_config.ts';
import { multiTenancyConfigDisabledSchema } from './tenancy_config.ts';
import { agentsConfigSchema, type AgentsConfig } from './agents_config.ts';
import { appConfigSchemaBase, type AppConfigBase } from './app_config_base.ts';

/**
 * Fully resolved application config for a single-tenant deployment.
 *
 * Every config eventually resolves to this shape. Multi-tenant deployments
 * produce per-tenant instances of this type by merging tenant-specific
 * overrides on top of the multi-tenant defaults.
 */
export interface SingleTenantAppConfig extends Omit<AppConfigBase, 'multi_tenancy'> {
  multi_tenancy: MultiTenancyDisabledConfig;
  api: SingleTenantAPIConfig;
  db: DBConfig;
  /** In-browser agent configuration. Always present; defaults to `{}`. */
  agents: AgentsConfig;
}

// Uses `...appConfigSchemaBase` spread, which `ts.exact`'s Equal check
// can't resolve into the exact `SingleTenantAppConfig` shape. The
// `Schema<T>` annotation falls back to the structural invariance check.
export const singleTenantAppConfigSchema: Schema<SingleTenantAppConfig> = ts.robject({
  ...appConfigSchemaBase,
  multi_tenancy: multiTenancyConfigDisabledSchema,
  api: singleTenantAPIConfigSchema,
  db: dbConfigSchema,
  agents: agentsConfigSchema,
});
