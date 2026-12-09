import type { SessionUser } from '@noemata/deployment/auth/request_identity.ts';

/** The session of a request, in a cookie or in the session store (`api.session.storage`). */
export interface ActiveSession {
  /**
   * The signed-in user. `null` before sign-in, after sign-out, and once
   * `api.session.lifetime` has passed since sign-in.
   */
  readonly user: SessionUser | null;
  /** Starts the session of `user`. The session ends `api.session.lifetime` after this call. */
  signIn(user: SessionUser): Promise<void>;
  /**
   * Ends the session. The response clears a session cookie, and a stored
   * session is removed from the store.
   */
  signOut(): Promise<void>;
}
