import type { AppConfig } from '@noemata/app-config/config/app/app_config.ts';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';

export async function resolveTenantConfig(
  config: AppConfig,
  _tenantId: string,
): Promise<SingleTenantAppConfig> {
  if (!config.multi_tenancy.enabled) {
    return config as SingleTenantAppConfig;
  }
  throw new Error('Multi-tenant configuration requires a tenant resolver.');
}
