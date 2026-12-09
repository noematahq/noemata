import type { Session } from 'fastify';
import type { DBChannels } from '@noemata/client/types.ts';
import { defaultDatabaseOf } from '@noemata/client/default_database.ts';
import { DBStorageTableError } from '@noemata/client/storage/errors.ts';
import { getInstanceIdentityAuth } from '@noemata/deployment/auth/instance_identity.ts';
import { decryptSessionPayload, encryptSessionPayload } from './session_crypto.ts';
import type { SessionStoreAdapter, SessionStoreAdapterContext } from './session_store_adapter.ts';
import { sessionTable } from './session_table.ts';

/**
 * Stores sessions in the configured database as the database instance
 * identity. The sessions table is created by
 * `noemata config`; the server checks it at boot (`checkSessionStorageAtStartup`).
 */
export class DBSessionStoreAdapter implements SessionStoreAdapter {
  private readonly channels: DBChannels;
  private readonly key: string;

  constructor(channels: DBChannels, key: string) {
    this.channels = channels;
    this.key = key;
  }

  /** The sessions table, read and written as the instance identity, so a user needs no grant on it. */
  private async getStorageClient(config: SessionStoreAdapterContext['config']) {
    const channel = await this.channels.for(config.db);
    return channel
      .as({ auth: getInstanceIdentityAuth(config.db), database: defaultDatabaseOf(config.db) })
      .storage(config.deployment.name)
      .unique(sessionTable);
  }

  async get(context: SessionStoreAdapterContext, sessionId: string): Promise<Session | null> {
    const client = await this.getStorageClient(context.config);

    let document: { session: string; sid: string } | undefined;
    try {
      const result = await client.get({
        sid: sessionId,
      });
      document = result.document;
    } catch (error) {
      if (error instanceof DBStorageTableError && error.code === 'document_not_found') {
        return null;
      }
      throw error;
    }

    if (!document) {
      return null;
    }

    try {
      return JSON.parse(decryptSessionPayload(this.key, document.session));
    } catch (error) {
      throw new Error('Failed to parse JSON for stored session', { cause: error });
    }
  }

  async set(
    context: SessionStoreAdapterContext,
    sessionId: string,
    session: Session,
  ): Promise<void> {
    if (!session.user) {
      return;
    }
    const client = await this.getStorageClient(context.config);

    await client.insert({
      session: encryptSessionPayload(this.key, JSON.stringify(session)),
      sid: sessionId,
    });
  }

  async destroy(context: SessionStoreAdapterContext, sessionId: string): Promise<void> {
    const client = await this.getStorageClient(context.config);
    await client.delete({ sid: sessionId });
  }
}
