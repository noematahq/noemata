import type { FastifyRequest } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionUser } from '@noemata/deployment/auth/request_identity.ts';
import { RequestActiveSession } from './request_active_session.ts';
import type { SessionStore } from './session_store.ts';

const LIFETIME_MS = 60_000;
const USER: SessionUser = { username: 'alice', password: null };

type SessionRequest = Pick<FastifyRequest, 'session' | 'statelessSession'>;

/** A session store that records the session IDs it is asked to destroy. */
function recordingStore(): { store: SessionStore; destroyed: string[] } {
  const destroyed: string[] = [];
  const store = {
    destroyAsync: async (sessionId: string) => {
      destroyed.push(sessionId);
    },
  } as unknown as SessionStore;
  return { store, destroyed };
}

describe('RequestActiveSession', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('holds the user of a cookie session until the lifetime has passed, and deletes the session on sign-out', async () => {
    const deleted = vi.fn();
    const request = { statelessSession: { delete: deleted } } as unknown as SessionRequest;
    const session = new RequestActiveSession(request, {
      stateless: true,
      store: recordingStore().store,
      lifetimeMs: LIFETIME_MS,
    });
    const before = session.user;
    await session.signIn(USER);
    const signedIn = session.user;
    vi.setSystemTime(LIFETIME_MS);
    const expired = session.user;
    await session.signOut();
    expect({ before, signedIn, expired, deleted: deleted.mock.calls.length }).toEqual({
      before: null,
      signedIn: USER,
      expired: null,
      deleted: 1,
    });
  });

  it('replaces a stored session at sign-in, removes the previous one, and destroys the session on sign-out', async () => {
    const { store, destroyed } = recordingStore();
    const calls: string[] = [];
    const stored = (sessionId: string) => ({
      sessionId,
      regenerate: async () => {
        calls.push(`regenerate ${sessionId}`);
        request.session = stored('next') as unknown as SessionRequest['session'];
      },
      save: async () => {
        calls.push(`save ${sessionId}`);
      },
      destroy: async () => {
        calls.push(`destroy ${sessionId}`);
      },
    });
    const request = { session: stored('previous') } as unknown as SessionRequest;
    const session = new RequestActiveSession(request, {
      stateless: false,
      store,
      lifetimeMs: LIFETIME_MS,
    });
    await session.signIn(USER);
    const signedIn = session.user;
    await session.signOut();
    expect({ signedIn, destroyed, calls }).toEqual({
      signedIn: USER,
      destroyed: ['previous'],
      calls: ['regenerate previous', 'save next', 'destroy next'],
    });
  });
});
