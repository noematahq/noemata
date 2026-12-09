import { format } from 'node:util';
import type { Logger } from '@noemata/telemetry/logger';

import { resolveServerTelemetryConfig } from '@noemata/telemetry/server/config/resolve_server_telemetry_config.ts';
import { ts, mergeSchemaValues, type Schema } from '@noemata/tinyschema';
import { checkClickHouseQueryConfig } from '@noemata/specs/model/db/clickhouse_query_settings.ts';
import { defaultAuthentication } from '../../shared/config/api/authentication_config.ts';
import type { AppConfig } from '../../shared/config/app/app_config.ts';
import { parseEnvVars } from './parse_env_vars.ts';
import { redactConfig } from './redact_config.ts';
import { parseInstanceIdentityEnv } from './instance_identity_env.ts';

/** Loads the single-tenant and multi-tenant application schemas. */
export async function loadAppConfigSchema(): Promise<Schema> {
  const [{ singleTenantAppConfigSchema }, { multiTenantAppConfigSchema }] = await Promise.all([
    import('../../shared/config/app/single_tenant_config.ts'),
    import('../../shared/config/app/multi_tenant_config.ts'),
  ]);
  return ts.oneOf([singleTenantAppConfigSchema, multiTenantAppConfigSchema]);
}

/** Resolves parsed layers in order, then instance-identity variables and schema-addressed environment overrides. */
export async function resolveAppConfig({
  layers,
  env,
  logger,
}: {
  layers: Record<string, unknown>[];
  env: Record<string, string | undefined>;
  logger: Logger;
}): Promise<AppConfig> {
  const [
    { defaultAppConfigBase, defaultAppMultiTenantConfig, defaultAppSingleTenantConfig },
    appConfigSchema,
  ] = await Promise.all([import('../defaults.ts'), loadAppConfigSchema()]);

  // Parse environment variables. Resolved against the schema so `snake_case`
  // keys (`db.clickhouse.default_database`) are addressable.
  const envConfig = parseEnvVars({ schema: appConfigSchema, logger, env });

  const mergedPartialConfig = mergeSchemaValues(
    [defaultAppConfigBase, ...layers, parseInstanceIdentityEnv(env), envConfig],
    appConfigSchema,
  ) as Partial<AppConfig>;

  const isMultiTenant =
    (mergedPartialConfig.multi_tenancy as { enabled?: boolean } | undefined)?.enabled === true;

  const mergedConfig = mergeSchemaValues(
    [
      isMultiTenant ? defaultAppMultiTenantConfig : defaultAppSingleTenantConfig,
      mergedPartialConfig,
    ],
    appConfigSchema,
  ) as AppConfig;

  // No layer set a login, so the default follows the resolved listen address.
  if (
    !mergedConfig.multi_tenancy.enabled &&
    mergedPartialConfig.api?.authentication === undefined
  ) {
    mergedConfig.api.authentication = defaultAuthentication(mergedConfig.api.server);
  }

  // The merged config is not schema-validated, so a level of 0 or a `readonly`
  // query setting from a file or environment variable stops startup here.
  if (mergedConfig.db !== undefined) {
    checkClickHouseQueryConfig(mergedConfig.db.clickhouse);
  }

  // Resolve the same telemetry settings used during process startup.
  mergedConfig.telemetry = resolveServerTelemetryConfig({ fileConfigs: layers, env: envConfig });

  logger.debug(() => `Merged config:\n${format(redactConfig(mergedConfig))}`);

  return mergedConfig;
}
