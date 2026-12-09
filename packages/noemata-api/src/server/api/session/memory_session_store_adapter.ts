import type { Session } from 'fastify';
import type { SessionStoreAdapter, SessionStoreAdapterContext } from './session_store_adapter.ts';

/**
 * Store sessions in memory. Not safe for production as memory can grow unbounded.
 */
export class MemorySessionStoreAdapter implements SessionStoreAdapter {
  private readonly store = new Map<string, Session>();

  constructor() {}
  async get(context: SessionStoreAdapterContext, sessionId: string): Promise<Session | null> {
    return this.store.get(sessionId) ?? null;
  }

  async set(
    context: SessionStoreAdapterContext,
    sessionId: string,
    session: Session,
  ): Promise<void> {
    this.store.set(sessionId, session);
  }

  async destroy(context: SessionStoreAdapterContext, sessionId: string): Promise<void> {
    this.store.delete(sessionId);
  }
}
