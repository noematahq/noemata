import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import type { APIClient } from '@noemata/specs/api/api_client.ts';
import { MAX_CREDENTIAL_STATUS_DECLARATIONS } from '@noemata/specs/api/secrets/secret_specs.ts';
import { withScopedSignal } from '@noemata/std/abort.ts';

/**
 * Checks, sets, and deletes credentials through the server's
 * `/internal/secrets/*` routes. Statuses and capabilities describe the server.
 * Status declarations are sent in concurrent requests of at most
 * {@link MAX_CREDENTIAL_STATUS_DECLARATIONS} each. A failed request aborts the
 * other requests.
 */
export function httpCredentialClient(client: APIClient): CredentialClient {
  return {
    statuses: async (declarations, signal) => {
      const batches: (typeof declarations)[] = [];
      for (
        let start = 0;
        start < declarations.length;
        start += MAX_CREDENTIAL_STATUS_DECLARATIONS
      ) {
        batches.push(declarations.slice(start, start + MAX_CREDENTIAL_STATUS_DECLARATIONS));
      }
      const responses = await withScopedSignal(signal, (scope) =>
        Promise.all(
          batches.map((batch) =>
            client.post('/internal/secrets/status', {
              json: { declarations: [...batch] },
              signal: scope,
            }),
          ),
        ),
      );
      return responses.flatMap((response) => response.data.statuses);
    },
    capabilities: async (signal) =>
      (await client.get('/internal/secrets/capabilities', { signal })).data,
    set: async (declaration, value, signal) => {
      await client.post('/internal/secrets/set', { json: { declaration, value }, signal });
    },
    delete: async (declaration, signal) => {
      await client.post('/internal/secrets/delete', { json: { declaration }, signal });
    },
  };
}
