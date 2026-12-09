import path from 'node:path';
import { defaultTelemetryConfig } from '@noemata/telemetry';
import { ROOT_DIR } from '@noemata/workspace/constants.ts';
import type { SingleTenantAppConfig } from '../shared/config/app/single_tenant_config.ts';
import type { MultiTenantAppConfig } from '../shared/config/app/multi_tenant_config.ts';
import type { AppConfigBase } from '../shared/config/app/app_config_base.ts';
import type { ServerConfig } from '../shared/config/api/server_config.ts';
import { DEFAULT_DEPLOYMENT_NAME } from '../shared/config/app/deployment_config.ts';
import { DEFAULT_SESSION_LIFETIME } from '../shared/config/api/session_config.ts';

/**
 * The DEK a deployment falls back to when it configures none. Not a usable
 * secret — it is published in this source tree, so session cookies encrypted
 * under it (and the database credentials they carry) are readable and forgeable
 * by anyone. `assertUsableEncryptionKey` refuses to boot a production server on
 * it; `noemata init` generates a real key into the project's `.env`.
 */
export const PLACEHOLDER_ENCRYPTION_KEY = '00'.repeat(32);

export const defaultAppConfigBase: AppConfigBase = {
  instance_id: null,
  secrets: {},
  deployment: { name: DEFAULT_DEPLOYMENT_NAME },
  data: {
    dir: path.join(ROOT_DIR, '.data'),
  },
  telemetry: defaultTelemetryConfig,
  encryption: { server_key: PLACEHOLDER_ENCRYPTION_KEY, credential_key: null },
  fs: {
    local: {},
  },
  coordination: {
    local: {},
  },
  workflows: { enabled: false },
  workers: { server: {}, browser: {} },
  shared_memory: {},
  shutdown: {},
};

/**
 * The single-tenant defaults. They hold no `api.authentication`: that default
 * depends on the resolved listen address (`defaultAuthentication`).
 */
export type DefaultSingleTenantAppConfig = Omit<SingleTenantAppConfig, 'db' | 'api'> & {
  api: Omit<SingleTenantAppConfig['api'], 'authentication'>;
};

type DefaultMultiTenantAppConfig = Omit<MultiTenantAppConfig, 'db'>;

const defaultTenantConfig = {
  namespaces: {
    enabled: false,
  },
  session: {
    storage: {
      client: {},
    },
    lifetime: DEFAULT_SESSION_LIFETIME,
  },
};

// `tls` is left unset (plain HTTP). To serve HTTP/2, run `noemata config`:
// the CLI generates a certificate and writes `tls: { file: … }` into the
// managed `server.yml`. `tls: external` marks an upstream TLS proxy.
const defaultServerConfig: ServerConfig = {
  enabled: true,
  hostname: 'localhost',
  port: 'auto',
};

export const defaultAppSingleTenantConfig: DefaultSingleTenantAppConfig = {
  ...defaultAppConfigBase,
  ...defaultTenantConfig,
  api: {
    server: defaultServerConfig,
    ...defaultTenantConfig,
  },
  multi_tenancy: {
    enabled: false,
  },
  agents: {},
};

export const defaultAppMultiTenantConfig: DefaultMultiTenantAppConfig = {
  ...defaultAppConfigBase,
  api: {
    server: defaultServerConfig,
    ...defaultTenantConfig,
  },
  multi_tenancy: {
    enabled: true,
    defaults: defaultTenantConfig,
  },
};
