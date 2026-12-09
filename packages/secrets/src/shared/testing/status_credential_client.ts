import type { CredentialClient } from '../credential_client.ts';

/**
 * A client for tests whose checks call `statuses`. It reports status access
 * to every kind of credential and refuses writes.
 */
export function statusCredentialClient(statuses: CredentialClient['statuses']): CredentialClient {
  return {
    statuses,
    capabilities: async () => ({
      managed: { local: 'status', shared: 'status' },
      env: 'status',
    }),
    set: async () => {
      throw new Error('This test client does not write credentials.');
    },
    delete: async () => {
      throw new Error('This test client does not write credentials.');
    },
  };
}
