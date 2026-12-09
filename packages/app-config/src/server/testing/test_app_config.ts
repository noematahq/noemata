import type { SingleTenantAppConfig } from '../../shared/config/app/single_tenant_config.ts';
import { defaultAppSingleTenantConfig } from '../defaults.ts';

/**
 * Single-tenant test config with sign-in as the instance identity. Production
 * defaults leave `api.authentication` unset for resolution from the listener.
 */
export const testAppSingleTenantConfig: Omit<SingleTenantAppConfig, 'db'> = {
  ...defaultAppSingleTenantConfig,
  api: { ...defaultAppSingleTenantConfig.api, authentication: { sign_in: { run_as: 'instance' } } },
};
