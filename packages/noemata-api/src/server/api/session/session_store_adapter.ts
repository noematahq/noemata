import type { Session } from 'fastify';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';

export interface SessionStoreAdapter {
  get(context: SessionStoreAdapterContext, sessionId: string): Promise<Session | null>;
  set(context: SessionStoreAdapterContext, sessionId: string, session: Session): Promise<void>;
  destroy(context: SessionStoreAdapterContext, sessionId: string): Promise<void>;
}

export interface SessionStoreAdapterContext {
  config: SingleTenantAppConfig;
  tenantId: string;
}
