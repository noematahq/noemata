import type fastifySecureSession from '@fastify/secure-session';
import type { FastifySessionObject } from '@fastify/session';
import type { FastifyRequest } from 'fastify';
import type { SessionUser } from '@noemata/deployment/auth/request_identity.ts';
import type { ActiveSession } from './active_session.ts';
import type { SessionStore } from './session_store.ts';

/** What a session holds in a cookie or in the session store. Both fields are set at sign-in. */
interface SessionData {
  user?: SessionUser;
  /**
   * When the session ends, in milliseconds since the Unix epoch. The server
   * checks it on every request. A stored session has no other expiry on the
   * server.
   */
  expires_at?: number;
}

type AuthSession =
  (fastifySecureSession.Session & SessionData) | (FastifySessionObject & SessionData);

/** The {@link ActiveSession} of one request. */
export class RequestActiveSession implements ActiveSession {
  readonly #request: Pick<FastifyRequest, 'session' | 'statelessSession'>;
  readonly #stateless: boolean;
  readonly #store: SessionStore;
  readonly #lifetimeMs: number;

  /**
   * @param options.stateless Whether the session is held in a cookie (`api.session.storage` is `client`).
   * @param options.lifetimeMs `api.session.lifetime` in milliseconds.
   */
  constructor(
    request: Pick<FastifyRequest, 'session' | 'statelessSession'>,
    options: { stateless: boolean; store: SessionStore; lifetimeMs: number },
  ) {
    this.#request = request;
    this.#stateless = options.stateless;
    this.#store = options.store;
    this.#lifetimeMs = options.lifetimeMs;
  }

  /** The request's session, read on each access because signing in replaces a stored session. */
  #current(): AuthSession {
    return (
      this.#stateless ? this.#request.statelessSession! : this.#request.session
    ) as AuthSession;
  }

  get user(): SessionUser | null {
    const { user, expires_at: expiresAt } = this.#current();
    return user !== undefined && expiresAt !== undefined && Date.now() < expiresAt ? user : null;
  }

  async signIn(user: SessionUser): Promise<void> {
    const previous = this.#current();
    // Rotate stored session IDs before associating them with a user.
    if ('sessionId' in previous) {
      const previousId = previous.sessionId;
      await previous.regenerate();
      await this.#store.destroyAsync(previousId);
    }
    const session = this.#current();
    session.user = user;
    session.expires_at = Date.now() + this.#lifetimeMs;
    // A session in a cookie is written when the response is sent.
    if ('save' in session) {
      await session.save();
    }
  }

  async signOut(): Promise<void> {
    const session = this.#current();
    if ('destroy' in session) {
      await session.destroy();
    } else {
      session.delete();
    }
  }
}
