import type { SessionStore as FastifySessionStore } from '@fastify/session';
import type { Session } from 'fastify';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import type { AppConfig } from '@noemata/app-config/config/app/app_config.ts';
import type { DBChannels } from '@noemata/client/types.ts';
import { DBSessionStoreAdapter } from './db_session_store.ts';
import { MemorySessionStoreAdapter } from './memory_session_store_adapter.ts';
import { parseClientSessionId } from './session_id.ts';
import type { SessionStoreAdapterContext } from './session_store_adapter.ts';

export interface SessionStoreOptions {
  channels: DBChannels;
  getTenantConfig(tenantId: string): Promise<SingleTenantAppConfig>;
  config: AppConfig;
}

type Callback = (err?: Error | null) => void;
type CallbackSession = (err: Error | null, session?: Session | null) => void;

/**
 * Session store implementation using the tables abstraction.
 * Implements the @fastify/session store interface.
 */
export class SessionStore implements FastifySessionStore {
  private channels: DBChannels;
  private config: AppConfig;
  private getTenantConfig: (tenantId: string) => Promise<SingleTenantAppConfig>;

  private storageAdapters: {
    memory: MemorySessionStoreAdapter;
    db: DBSessionStoreAdapter;
  };

  constructor(options: SessionStoreOptions) {
    this.channels = options.channels;
    this.config = options.config;
    this.getTenantConfig = options.getTenantConfig;
    this.storageAdapters = {
      memory: new MemorySessionStoreAdapter(),
      db: new DBSessionStoreAdapter(this.channels, this.config.encryption.server_key),
    };
  }

  get(sessionId: string, callback: CallbackSession): void {
    this.getAsync(sessionId)
      .then((session) => callback(null, session))
      .catch((err) => callback(err as Error));
  }

  set(sessionId: string, session: Session, callback: Callback): void {
    this.setAsync(sessionId, session)
      .then(() => callback(null))
      .catch((err) => callback(err as Error));
  }

  destroy(sessionId: string, callback: Callback): void {
    this.destroyAsync(sessionId)
      .then(() => callback(null))
      .catch((err) => callback(err as Error));
  }

  private async fromSessionId(sessionId: string) {
    const { tenantId } = parseClientSessionId(sessionId);
    const tenantConfig = await this.getTenantConfig(tenantId);

    const context: SessionStoreAdapterContext = {
      config: tenantConfig,
      tenantId,
    };

    const { type: storageMode } = fromExternalVariant(tenantConfig.api.session.storage);

    if (storageMode === 'client') {
      return {
        storageMode,
      };
    }

    return {
      storageMode,
      context,
      adapter: this.storageAdapters[storageMode],
    };
  }

  async getAsync(sessionId: string): Promise<Session | null> {
    const { context, adapter, storageMode } = await this.fromSessionId(sessionId);

    if (storageMode === 'client') {
      return null;
    }

    return adapter.get(context, sessionId);
  }

  async setAsync(sessionId: string, session: Session): Promise<void> {
    const { context, adapter, storageMode } = await this.fromSessionId(sessionId);

    if (storageMode === 'client') {
      return;
    }

    return adapter.set(context, sessionId, session);
  }

  async destroyAsync(sessionId: string): Promise<void> {
    const { context, adapter, storageMode } = await this.fromSessionId(sessionId);

    if (storageMode === 'client') {
      return;
    }

    return adapter.destroy(context, sessionId);
  }
}
