import { ts } from '@noemata/tinyschema';
import type { NamespacesConfig } from './namespaces_config.ts';
import { namespacesConfigSchema } from './namespaces_config.ts';

interface MultiTenancyConfig {
  enabled: boolean;
}

interface AppTenantConfig {
  namespaces: NamespacesConfig;
}

const appTenantConfigSchema = ts.exact<AppTenantConfig>()(
  ts.robject({
    namespaces: namespacesConfigSchema,
  }),
);

export interface MultiTenancyEnabledConfig extends MultiTenancyConfig {
  enabled: true;
  defaults: AppTenantConfig;
}

export const multiTenancyConfigEnabledSchema = ts.exact<MultiTenancyEnabledConfig>()(
  ts.robject({
    enabled: ts.boolean(true),
    defaults: appTenantConfigSchema,
  }),
);

export interface MultiTenancyDisabledConfig extends MultiTenancyConfig {
  enabled: false;
}

export const multiTenancyConfigDisabledSchema = ts.exact<MultiTenancyDisabledConfig>()(
  ts.robject({
    enabled: ts.boolean(false),
  }),
);
