import type { AuthContextResponse } from '@noemata/specs/api/internal/auth/context.ts';
import type { APIClient } from '@noemata/specs/api/api_client.ts';
import { clearBrowserFileContents } from '../workspace/indexed_db_content_cache.ts';
import type { Auth } from './types.ts';

/**
 * The browser's session calls. `served` is the auth context the page was
 * served with (`BootstrapData.auth_context`), or `null` when the page has
 * none. `getContext` returns `served` until the user signs in or out. After
 * that, or when `served` is `null`, `getContext` requests the context from
 * the server.
 */
export function createAuth({
  client,
  served,
}: {
  client: APIClient;
  served: AuthContextResponse | null;
}): Auth {
  let current = served;
  return {
    async login(username: string, password: string) {
      current = null;
      await client.post('/internal/auth/login', { json: { basic: { username, password } } });
      clearBrowserFileContents();
    },
    async logout() {
      current = null;
      await client.post('/internal/auth/logout');
      clearBrowserFileContents();
    },
    async getContext() {
      if (current !== null) {
        return current;
      }
      const response = await client.get('/internal/auth/context');
      return response.data;
    },
  };
}
