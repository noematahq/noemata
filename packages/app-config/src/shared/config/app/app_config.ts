import type { MultiTenantAppConfig } from './multi_tenant_config.ts';
import type { SingleTenantAppConfig } from './single_tenant_config.ts';

export type AppConfig = SingleTenantAppConfig | MultiTenantAppConfig;
