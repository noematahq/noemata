import { describe, expect, it, vi } from 'vitest';
import type { APIClient } from '@noemata/specs/api/api_client.ts';
import type { AuthContextResponse } from '@noemata/specs/api/internal/auth/context.ts';
import { createAuth } from './create_auth.ts';

const context = (username: string): AuthContextResponse => ({
  authenticated: true,
  methods: { basic: true },
  deployment: { clickhouse: { database: 'noemata', readonly: 1, cluster: 'default' } },
  file_cache: { scope: username },
  file_layers: [],
  user: { username },
});

function fakeClient(fetched: AuthContextResponse) {
  const get = vi.fn(async () => ({ data: fetched }));
  const post = vi.fn(async () => ({ data: {} }));
  return { client: { get, post } as unknown as APIClient, get };
}

describe('createAuth', () => {
  it('answers from the context the page was served with until the user signs in again', async () => {
    const { client, get } = fakeClient(context('bob'));
    const auth = createAuth({ client, served: context('alice') });
    expect([(await auth.getContext()).user, (await auth.getContext()).user]).toEqual([
      { username: 'alice' },
      { username: 'alice' },
    ]);
    expect(get).not.toHaveBeenCalled();

    await auth.login('bob', 'secret');
    expect((await auth.getContext()).user).toEqual({ username: 'bob' });
    expect(get).toHaveBeenCalledOnce();
  });

  it('asks the server when the page carries no context, and after signing out', async () => {
    const { client, get } = fakeClient(context('alice'));
    expect((await createAuth({ client, served: null }).getContext()).user).toEqual({
      username: 'alice',
    });
    const served = createAuth({ client, served: context('alice') });
    await served.logout();
    await served.getContext();
    expect(get).toHaveBeenCalledTimes(2);
  });
});
