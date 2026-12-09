import { describe, expect, it, vi } from 'vitest';
import type { Auth } from './types.ts';
import { signOutOnUnauthorized } from './sign_out_on_unauthorized.ts';

function setup() {
  const listeners = new Set<() => void>();
  /** Reports one 401 response to the subscribed listeners. */
  const unauthorized = () => {
    for (const listener of listeners) {
      listener();
    }
  };
  const events: string[] = [];
  let page = '/@frames';
  const auth: Auth = {
    login: async () => {},
    logout: async () => {
      events.push('logout');
    },
    getContext: async () => {
      throw new Error('A sign-out does not read the auth context');
    },
  };
  const unsubscribe = signOutOnUnauthorized({
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    auth,
    onSignInPage: () => page === '/login',
    openSignIn: async () => {
      events.push('open sign-in');
      page = '/login';
    },
  });
  return { unauthorized, events, unsubscribe };
}

describe('signOutOnUnauthorized', () => {
  it('signs out once and opens the sign-in page when several requests answer 401', async () => {
    const { unauthorized, events } = setup();

    unauthorized();
    unauthorized();
    await vi.waitFor(() => expect(events).toEqual(['logout', 'open sign-in']));

    // A request still in flight when the sign-in page opened.
    unauthorized();
    expect(events).toEqual(['logout', 'open sign-in']);
  });

  it('stops after its unsubscribe', () => {
    const { unauthorized, events, unsubscribe } = setup();

    unsubscribe();
    unauthorized();
    expect(events).toEqual([]);
  });
});
