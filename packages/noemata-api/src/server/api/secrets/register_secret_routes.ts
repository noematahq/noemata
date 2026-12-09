import {
  GetCredentialCapabilitiesSpec,
  PostCredentialStatusSpec,
  PostDeleteCredentialSpec,
  PostSetCredentialSpec,
} from '@noemata/specs/api/secrets/secret_specs.ts';
import type { AuthenticatedAPI } from '../auth/auth_context.ts';
import { createServerCredentialClient } from '../server_credential_client.ts';
import { withCredentialErrors } from './map_credential_error.ts';

/**
 * Registers the routes through which the browser checks, sets, and deletes
 * credentials: `POST /internal/secrets/status`, `GET
 * /internal/secrets/capabilities`, `POST /internal/secrets/set`, and `POST
 * /internal/secrets/delete`. No route returns a credential value.
 */
export function registerSecretRoutes(api: AuthenticatedAPI) {
  api.post(
    '/internal/secrets/status',
    { spec: PostCredentialStatusSpec },
    async (request, response) => {
      const { context } = request;
      const statuses = await withCredentialErrors(() =>
        createServerCredentialClient(context).statuses(
          request.params.body.declarations,
          context.signal,
        ),
      );
      return response.reply(200).json({ statuses });
    },
  );
  api.get(
    '/internal/secrets/capabilities',
    { spec: GetCredentialCapabilitiesSpec },
    async (request, response) => {
      const { context } = request;
      const capabilities = await createServerCredentialClient(context).capabilities(context.signal);
      return response.reply(200).json(capabilities);
    },
  );
  api.post('/internal/secrets/set', { spec: PostSetCredentialSpec }, async (request, response) => {
    const { context } = request;
    const { declaration, value } = request.params.body;
    await withCredentialErrors(() =>
      createServerCredentialClient(context).set(declaration, value, context.signal),
    );
    return response.reply(200).json({});
  });
  api.post(
    '/internal/secrets/delete',
    { spec: PostDeleteCredentialSpec },
    async (request, response) => {
      const { context } = request;
      await withCredentialErrors(() =>
        createServerCredentialClient(context).delete(
          request.params.body.declaration,
          context.signal,
        ),
      );
      return response.reply(200).json({});
    },
  );
}
