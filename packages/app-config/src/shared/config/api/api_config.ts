import { ts } from '@noemata/tinyschema';
import { namespacesConfigSchema, type NamespacesConfig } from '../app/namespaces_config.ts';
import { authenticationConfigSchema, type AuthenticationConfig } from './authentication_config.ts';
import type { ServerConfig } from './server_config.ts';
import { serverConfigSchema } from './server_config.ts';
import { sessionConfigSchema, type SessionConfig } from './session_config.ts';

interface APIConfigBase {
  server: ServerConfig;
  namespaces: NamespacesConfig;
  session: SessionConfig;
}

export interface SingleTenantAPIConfig extends APIConfigBase {
  authentication: AuthenticationConfig;
}

export const singleTenantAPIConfigSchema = ts.exact<SingleTenantAPIConfig>()(
  ts.robject({
    server: serverConfigSchema,
    authentication: authenticationConfigSchema,
    namespaces: namespacesConfigSchema,
    session: sessionConfigSchema,
  }),
);

export interface MultiTenantAPIConfig extends APIConfigBase {
  authentication?: AuthenticationConfig;
}

export const multiTenantAPIConfigSchema = ts.exact<MultiTenantAPIConfig>()(
  ts.object(
    {
      server: serverConfigSchema,
      authentication: authenticationConfigSchema,
      namespaces: namespacesConfigSchema,
      session: sessionConfigSchema,
    },
    { required: ['server', 'session', 'namespaces'] },
  ),
);
